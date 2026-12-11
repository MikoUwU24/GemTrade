import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NoteEditor } from "./NoteEditor";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const LONG_REASON_LENGTH = 1234;

afterEach(cleanup);

describe("NoteEditor", () => {
  it("counts characters in vi-VN and sends a null tag when it is blank", () => {
    const onSave = vi.fn();
    render(<NoteEditor orderId={ORDER_ID} note={undefined} saving={false} error={null} onSave={onSave} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Lý do vào lệnh/), { target: { value: "x".repeat(LONG_REASON_LENGTH) } });
    expect(screen.getByText("1.234/2.000")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lưu" }));
    expect(onSave).toHaveBeenCalledWith({ reason: "x".repeat(LONG_REASON_LENGTH), exitPlan: "", tag: null });
  });
});
