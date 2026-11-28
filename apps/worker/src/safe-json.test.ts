import { z } from "zod";
import { describe, expect, it } from "vitest";

import { parseJsonMessage } from "./safe-json.js";

const schema = z.object({ orderId: z.string() });

describe("parseJsonMessage (review I5)", () => {
  it("returns the parsed value for valid JSON matching the schema", () => {
    expect(parseJsonMessage(schema, '{"orderId":"a"}')).toEqual({ orderId: "a" });
  });

  it.each([["not json"], ['{"orderId":1}'], [""]])("returns null for %j", (raw) => {
    expect(parseJsonMessage(schema, raw)).toBeNull();
  });
});
