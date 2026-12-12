import { describe, expect, it } from "vitest";

import { detectImageMime } from "./images.js";

const PNG = Buffer.from("89504e470d0a1a0a0000", "hex");
const JPEG = Buffer.from("ffd8ffe00000", "hex");
const PNG_HALF = 4;
const WEBP = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ");

describe("detectImageMime (BR-157)", () => {
  it.each([
    [PNG, "image/png"],
    [JPEG, "image/jpeg"],
    [WEBP, "image/webp"],
  ])("detects %#", (bytes, mime) => {
    expect(detectImageMime(bytes)).toBe(mime);
  });

  it("rejects GIF, text, RIFF that is not WebP and a truncated PNG", () => {
    expect(detectImageMime(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(detectImageMime(new TextEncoder().encode("hello"))).toBeNull();
    expect(detectImageMime(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt "))).toBeNull();
    expect(detectImageMime(PNG.subarray(0, PNG_HALF))).toBeNull();
    expect(detectImageMime(new Uint8Array())).toBeNull();
  });
});
