export interface TourStep {
  readonly anchor: string;
  /** Page the anchor lives on; omitted when it is in the header (every page). */
  readonly path?: string;
  readonly title: string;
  readonly text: string;
}

/**
 * Spec §6.3: five steps anchored by `data-tour` attributes on the pages they describe. Search comes first because
 * its anchor is in the header, so the tour opens where the user signed in instead of navigating away.
 */
export const TOUR_STEPS: readonly TourStep[] = [
  { anchor: "search", title: "Tìm mã", text: "Gõ mã hoặc tên công ty. Ở bất kỳ đâu, gõ một chữ cái để mở ô tìm kiếm; nhấn ? để xem mọi phím tắt." },
  { anchor: "board", path: "/board", title: "Bảng giá", text: "Giá trần, sàn, tham chiếu, khớp lệnh và khối ngoại của mọi mã, cập nhật theo thời gian thực. Bấm một dòng để xem nhanh." },
  { anchor: "chart", path: "/symbol/FPT", title: "Biểu đồ", text: "Đổi khung thời gian bằng phím 1–7, thêm chỉ báo và so sánh với mã khác. Bên dưới là khớp lệnh, khối ngoại và số liệu cơ bản." },
  { anchor: "ticket", path: "/trade", title: "Phiếu lệnh", text: "Đặt lệnh giả lập bằng tiền ảo với luật thật: lô, bước giá, biên độ, T+2. Trên trang mã, phím B/S mở phiếu lệnh." },
  { anchor: "portfolio", path: "/trade", title: "Danh mục", text: "Cổ phiếu đang nắm, giá vốn, lãi/lỗ và số lượng chờ về T+2." },
];
