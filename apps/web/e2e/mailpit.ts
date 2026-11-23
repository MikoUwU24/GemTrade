const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://127.0.0.1:8025";
const POLL_INTERVAL_MS = 250;
const POLL_TIMEOUT_MS = 15_000;
const VERIFY_LINK_PATTERN = /https?:\/\/\S+\/verify-email\?token=[\w-]+/;

interface MessageSummary {
  readonly ID: string;
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`${MAILPIT_URL}${path}`);
  if (!response.ok) throw new Error(`Mailpit ${path} answered ${response.status}; is it up (pnpm db:up)?`);
  return (await response.json()) as T;
}

async function newestMessageTo(email: string): Promise<MessageSummary | undefined> {
  const found = await getJson<{ messages: MessageSummary[] }>(`/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  return found.messages[0];
}

/** Polls Mailpit for the newest mail addressed to `email` and returns the verification link inside it. */
export async function waitForVerificationLink(email: string): Promise<string> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const summary = await newestMessageTo(email);
    if (summary) {
      const message = await getJson<{ Text: string }>(`/api/v1/message/${summary.ID}`);
      const link = VERIFY_LINK_PATTERN.exec(message.Text)?.[0];
      if (link) return link;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`No verification email for ${email} reached Mailpit within ${POLL_TIMEOUT_MS} ms.`);
}
