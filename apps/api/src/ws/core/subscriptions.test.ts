import { MAX_CHANNELS_PER_CONNECTION } from "@gemtrade/contracts";
import { describe, expect, it } from "vitest";

import { ClientSubscriptions } from "./subscriptions.js";

const OVER_CAP_COUNT = 201;
const USER_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_USER_ID = "22222222-2222-2222-2222-222222222222";

describe("ClientSubscriptions", () => {
  it("accepts up to 200 valid channels and rejects the 201st with too_many_channels", () => {
    const subs = new ClientSubscriptions({ userId: USER_ID });
    const channels = Array.from({ length: OVER_CAP_COUNT }, (_, index) => `q:SYM${index}`);
    const result = subs.add(channels);
    expect(result.added).toHaveLength(MAX_CHANNELS_PER_CONNECTION);
    expect(result.rejected).toEqual([{ channel: "q:SYM200", code: "too_many_channels" }]);
    expect(subs.size).toBe(MAX_CHANNELS_PER_CONNECTION);
    expect(subs.has("q:SYM0")).toBe(true);
    expect(subs.has("q:SYM200")).toBe(false);
  });

  it("rejects malformed channels such as lowercase q:fpt with bad_channel", () => {
    const subs = new ClientSubscriptions({ userId: null });
    const result = subs.add(["q:fpt", "q:FPT", "bar:FPT:5m"]);
    expect(result.added).toEqual(["q:FPT"]);
    expect(result.rejected).toEqual([
      { channel: "q:fpt", code: "bad_channel" },
      { channel: "bar:FPT:5m", code: "bad_channel" },
    ]);
  });

  it("allows user:<id> only when logged in as that user and removes channels cleanly", () => {
    const guest = new ClientSubscriptions({ userId: null });
    expect(guest.add([`user:${USER_ID}`]).rejected).toEqual([
      { channel: `user:${USER_ID}`, code: "bad_channel" },
    ]);

    const user = new ClientSubscriptions({ userId: USER_ID });
    expect(user.add([`user:${OTHER_USER_ID}`, `user:${USER_ID}`])).toEqual({
      added: [`user:${USER_ID}`],
      rejected: [{ channel: `user:${OTHER_USER_ID}`, code: "bad_channel" }],
    });
    expect(user.remove([`user:${USER_ID}`, "q:MISSING"])).toEqual([`user:${USER_ID}`]);
    expect(user.size).toBe(0);
  });
});
