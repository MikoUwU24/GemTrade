import type { BlogReportedList } from "@gemtrade/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiProvider } from "../../../api/context";
import { createFakeClient, route } from "../../../auth/test-utils";
import { ReportsPanel } from "./ReportsPanel";

const POST_ID = "00000000-0000-4000-8000-000000000001";
const AUTHOR = { publicId: "00000000-0000-4000-8000-0000000000aa", displayName: "Lan", blocked: false };
const BLOCK_PATH = `/admin/blog/authors/${AUTHOR.publicId}/block`;
const REPORTED: BlogReportedList = {
  items: [
    {
      target: "post",
      id: POST_ID,
      postSlug: "bai-0a1b2c3d",
      postTitle: "Mua FPT ngay",
      excerpt: "Tóm tắt",
      moderation: "auto_hidden",
      moderationReason: null,
      author: AUTHOR,
      openReports: 5,
      reports: [{ reason: "trading_advice", note: "hô hào mua", createdAt: "2030-03-08T03:00:00.000Z" }],
    },
  ],
  blockedAuthors: [],
};

function renderPanel(list: BlogReportedList) {
  const fake = createFakeClient([
    route("GET", "/admin/blog/reports", () => list),
    route("POST", "/admin/blog/moderation", () => undefined),
    route("PUT", BLOCK_PATH, () => undefined),
    route("DELETE", BLOCK_PATH, () => undefined),
  ]);
  render(
    <ApiProvider client={fake.client}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReportsPanel />
      </QueryClientProvider>
    </ApiProvider>,
  );
  return fake;
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

afterEach(cleanup);

describe("ReportsPanel (BR-211, BR-212)", () => {
  it("needs a reason to remove or block, and sends it", async () => {
    const { send } = renderPanel(REPORTED);
    expect(await screen.findByText("Khuyến nghị mua bán: hô hào mua")).toBeTruthy();
    expect(button("Gỡ").disabled).toBe(true);
    expect(button("Chặn người viết").disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Lý do xử lý Mua FPT ngay"), { target: { value: " Khuyến nghị " } });
    fireEvent.click(button("Gỡ"));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith("POST", "/admin/blog/moderation", { body: { target: "post", id: POST_ID, action: "remove", reason: "Khuyến nghị" } }),
    );
    await waitFor(() => expect(button("Chặn người viết").disabled).toBe(false));
    fireEvent.click(button("Chặn người viết"));
    await waitFor(() => expect(send).toHaveBeenCalledWith("PUT", BLOCK_PATH, { body: { reason: "Khuyến nghị" } }));
  });

  it("restores without a reason", async () => {
    const { send } = renderPanel(REPORTED);
    fireEvent.click(await screen.findByRole("button", { name: "Khôi phục" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("POST", "/admin/blog/moderation", { body: { target: "post", id: POST_ID, action: "restore" } }));
  });

  it("unblocks a writer who has nothing left in the queue", async () => {
    const { send } = renderPanel({ items: [], blockedAuthors: [{ publicId: AUTHOR.publicId, displayName: "Lan", reason: "Spam" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Bỏ chặn Lan" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("DELETE", BLOCK_PATH));
  });
});
