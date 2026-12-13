import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SourceAttribution } from "./SourceAttribution";

afterEach(cleanup);

describe("SourceAttribution", () => {
  it("renders exact attribution text", () => {
    render(<SourceAttribution />);
    expect(screen.getByText("Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance")).toBeTruthy();
  });
});
