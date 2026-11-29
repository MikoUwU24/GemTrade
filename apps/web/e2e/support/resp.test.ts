import { describe, expect, it } from "vitest";

import { firstRespError } from "./resp";

describe("firstRespError", () => {
  it("accepts a bulk-string value that starts with '-' (HGET of a negative change)", () => {
    expect(firstRespError(Buffer.from("+OK\r\n$2\r\n-5\r\n+OK\r\n"))).toBeNull();
  });

  it("accepts a bulk string whose payload contains a CRLF followed by '-'", () => {
    expect(firstRespError(Buffer.from("$10\r\nab\r\n-ERR x\r\n"))).toBeNull();
  });

  it("reports an error reply after other replies", () => {
    expect(firstRespError(Buffer.from(":1\r\n$-1\r\n-WRONGTYPE bad key\r\n+OK\r\n"))).toBe("WRONGTYPE bad key");
  });

  it("reports an error nested in an array reply (EXEC)", () => {
    expect(firstRespError(Buffer.from("*2\r\n+OK\r\n-ERR inner\r\n"))).toBe("ERR inner");
  });

  it("counts bulk lengths in bytes, not UTF-16 characters", () => {
    const payload = "Cổ tức";
    const reply = `$${Buffer.byteLength(payload)}\r\n${payload}\r\n-ERR after\r\n`;
    expect(firstRespError(Buffer.from(reply))).toBe("ERR after");
  });

  it("throws on a truncated reply instead of guessing", () => {
    expect(() => firstRespError(Buffer.from("$5\r\nab"))).toThrow("truncated RESP reply");
  });
});
