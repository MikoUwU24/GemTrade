import type { BlogCategory, BlogReportReason } from "@gemtrade/contracts";

export const CATEGORY_LABELS: Readonly<Record<BlogCategory, string>> = {
  guide: "Hướng dẫn sử dụng",
  knowledge: "Kiến thức đầu tư",
  market_view: "Nhận định thị trường",
  product: "Cập nhật sản phẩm",
};

export const REPORT_REASON_LABELS: Readonly<Record<BlogReportReason, string>> = {
  spam: "Spam hoặc quảng cáo",
  trading_advice: "Khuyến nghị mua bán",
  abuse: "Xúc phạm, quấy rối",
  other: "Lý do khác",
};
