import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DegradedBanner } from "./DegradedBanner";

afterEach(cleanup);

describe("DegradedBanner", () => {
  it("renders a role=alert banner when marketStatus is degraded", () => {
    render(<DegradedBanner marketStatus="degraded" />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("renders nothing when marketStatus is open or closed", () => {
    const { container, rerender } = render(<DegradedBanner marketStatus="open" />);
    expect(container.textContent).toBe("");
    rerender(<DegradedBanner marketStatus="closed" />);
    expect(container.textContent).toBe("");
  });
});
