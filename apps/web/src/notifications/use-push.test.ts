import { describe, expect, it } from "vitest";
import { urlBase64ToUint8Array } from "./use-push";

const BYTE_FF = 0xff;
const BYTE_FB = 0xfb;
const BYTE_EF = 0xef;
const BYTE_48 = 0x48;
const BYTE_69 = 0x69;
const BYTE_21 = 0x21;

describe("urlBase64ToUint8Array", () => {
  it("decodes base64url strings with URL-safe characters (- and _) and missing padding", () => {
    // 0xff, 0xfb, 0xef -> standard base64 "//vv" -> base64url "__vv"
    const decoded = urlBase64ToUint8Array("__vv");
    expect(Array.from(decoded)).toEqual([BYTE_FF, BYTE_FB, BYTE_EF]);
  });

  it("decodes unpadded base64url ASCII payloads accurately", () => {
    // "Hi!" -> bytes [0x48, 0x69, 0x21] -> base64 "SGkh"
    const decoded = urlBase64ToUint8Array("SGkh");
    expect(Array.from(decoded)).toEqual([BYTE_48, BYTE_69, BYTE_21]);

    // "Hi" -> bytes [0x48, 0x69] -> base64 "SGk=" -> base64url "SGk"
    const unpadded = urlBase64ToUint8Array("SGk");
    expect(Array.from(unpadded)).toEqual([BYTE_48, BYTE_69]);
  });
});
