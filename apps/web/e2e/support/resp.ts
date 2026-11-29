const CRLF = "\r\n";
const CRLF_BYTES = 2;
const NULL_LENGTH = -1;

interface ParsedReply {
  readonly error: string | null;
  readonly next: number;
}

function readLine(buffer: Buffer, offset: number): { readonly line: string; readonly next: number } {
  const end = buffer.indexOf(CRLF, offset, "latin1");
  if (end === -1) throw new Error(`truncated RESP reply at byte ${offset}`);
  return { line: buffer.toString("utf8", offset, end), next: end + CRLF_BYTES };
}

function parseArray(buffer: Buffer, input: { readonly count: number; readonly offset: number }): ParsedReply {
  let cursor = input.offset;
  let firstError: string | null = null;
  for (let index = 0; index < input.count; index += 1) {
    const element = parseReply(buffer, cursor);
    firstError ??= element.error;
    cursor = element.next;
  }
  return { error: firstError, next: cursor };
}

function parseBulk(buffer: Buffer, input: { readonly length: number; readonly offset: number }): ParsedReply {
  if (input.length === NULL_LENGTH) return { error: null, next: input.offset };
  const end = input.offset + input.length + CRLF_BYTES;
  if (end > buffer.length) throw new Error(`truncated RESP reply at byte ${input.offset}`);
  return { error: null, next: end };
}

function parseReply(buffer: Buffer, offset: number): ParsedReply {
  const type = String.fromCodePoint(buffer[offset] ?? 0);
  const { line, next } = readLine(buffer, offset + 1);
  switch (type) {
    case "-": {
      return { error: line, next };
    }
    case "+":
    case ":": {
      return { error: null, next };
    }
    case "$": {
      return parseBulk(buffer, { length: Number(line), offset: next });
    }
    case "*": {
      const count = Number(line);
      return count === NULL_LENGTH ? { error: null, next } : parseArray(buffer, { count, offset: next });
    }
    default: {
      throw new Error(`unknown RESP reply type ${JSON.stringify(type)} at byte ${offset}`);
    }
  }
}

/** The first error reply in a pipelined RESP2 response, judged by reply type, not by content. */
export function firstRespError(buffer: Buffer): string | null {
  let cursor = 0;
  while (cursor < buffer.length) {
    const reply = parseReply(buffer, cursor);
    if (reply.error !== null) return reply.error;
    cursor = reply.next;
  }
  return null;
}
