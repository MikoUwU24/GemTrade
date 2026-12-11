import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RepriceDialog } from "./RepriceDialog";

it("requires an explicit confirmation before repricing", () => {
  const confirm = vi.fn();
  const cancel = vi.fn();
  render(<RepriceDialog oldPrice={44_500} newPrice={44_600} priceScale={2} onConfirm={confirm} onCancel={cancel} />);
  expect(screen.getByText("Đổi giá 445,00 thành 446,00?")).toBeTruthy();
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Không" }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Xác nhận" }));
  expect(confirm).toHaveBeenCalledOnce();
});
