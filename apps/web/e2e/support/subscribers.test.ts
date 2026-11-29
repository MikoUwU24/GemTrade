import { describe, expect, it } from "vitest";

import { foreignSubscribers } from "./subscribers";

const OWN_DATABASE = 13;

function clientLine(fields: string): string {
  return `id=7 addr=127.0.0.1:50000 laddr=127.0.0.1:6379 fd=9 name= age=3 idle=0 flags=P ${fields} multi=-1 cmd=subscribe`;
}

describe("foreignSubscribers", () => {
  it("ignores subscribers that selected the suite's own db", () => {
    const reply = `+OK\r\n$300\r\n${clientLine("db=13 sub=1 psub=0 ssub=0")}\n${clientLine("db=13 sub=2 psub=0 ssub=0")}\n\r\n+OK\r\n`;
    expect(foreignSubscribers(reply, OWN_DATABASE)).toEqual([]);
  });

  it("flags a dev api/worker subscribed from another db: pub/sub is shared by every db", () => {
    const foreign = clientLine("db=0 sub=1 psub=0 ssub=0").replace("50000", "50001");
    const reply = `${clientLine("db=13 sub=1 psub=0 ssub=0")}\n${foreign}\n`;
    expect(foreignSubscribers(reply, OWN_DATABASE)).toEqual(["addr=127.0.0.1:50001 db=0 name="]);
  });

  it("flags pattern subscribers too", () => {
    const reply = `${clientLine("db=15 sub=0 psub=1 ssub=0")}\n`;
    expect(foreignSubscribers(reply, OWN_DATABASE)).toHaveLength(1);
  });

  it("ignores plain command connections on any db", () => {
    const reply = `${clientLine("db=0 sub=0 psub=0 ssub=0").replace("cmd=subscribe", "cmd=client|list")}\n`;
    expect(foreignSubscribers(reply, OWN_DATABASE)).toEqual([]);
  });
});
