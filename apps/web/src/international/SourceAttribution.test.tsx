import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SourceAttribution } from "./SourceAttribution";

afterEach(cleanup);

describe("SourceAttribution", () => {
  it("renders exact attribution text", () => {
    render(<SourceAttribution />);
    expect(screen.getByText("Dữ liệu: Alpaca (IEX/SIP), Yahoo Finance")).toBeTruthy();
  });

  it("credits each distinct source once for the markets on screen", () => {
    render(<SourceAttribution markets={["xetra", "lse", "tse"]} />);
    expect(screen.getAllByText("Dữ liệu: Yahoo Finance")).toHaveLength(1);
    expect(screen.queryByText(/Alpaca/u)).toBeNull();
  });
});
