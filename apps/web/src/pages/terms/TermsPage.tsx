import { Link } from "@tanstack/react-router";

export const TERMS_DISCLAIMER =
  "GemTrade là công cụ học tập/giả lập, không phải khuyến nghị đầu tư và không giao dịch tiền thật.";

export function TermsPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <div className="panel space-y-5 p-6">
        <header className="space-y-2 border-b pb-4">
          <h1 className="text-2xl font-semibold">Điều khoản sử dụng</h1>
          <p className="rounded-md border border-warn/40 bg-warn/10 p-3 text-sm font-medium">{TERMS_DISCLAIMER}</p>
        </header>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">1. Mục đích học tập và giao dịch giả lập</h2>
          <p className="text-muted-foreground">
            Mọi số dư tiền ảo, lệnh đặt, khớp lệnh, danh mục, bảng xếp hạng mùa giải và kết quả kiểm thử chiến lược
            (backtest) trên GemTrade chỉ phục vụ mục đích học tập và thực hành. Hệ thống không nhận nạp/rút tiền thật và
            không kết nối đặt lệnh tới sở giao dịch chứng khoán.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">2. Không phải khuyến nghị đầu tư</h2>
          <p className="text-muted-foreground">
            Dữ liệu giá, biểu đồ kỹ thuật, chỉ báo, bộ lọc cổ phiếu và cảnh báo giá trên nền tảng chỉ mang tính tham khảo
            kỹ thuật và giáo dục, không cấu thành lời khuyên hay khuyến nghị mua/bán bất kỳ mã chứng khoán hoặc hợp đồng
            phái sinh nào.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">3. Tài khoản và dữ liệu</h2>
          <p className="text-muted-foreground">
            Khi đăng ký tài khoản, bạn xác nhận đã đọc và đồng ý với các điều khoản này. Dữ liệu thị trường hiển thị có
            thể có độ trễ hoặc được giả lập cho môi trường thực hành; người dùng tự chịu trách nhiệm đối với mọi quyết
            định đầu tư thực tế bên ngoài hệ thống.
          </p>
        </section>

        <footer className="border-t pt-4 text-sm">
          <Link to="/register" className="underline hover:text-foreground">
            Quay lại trang đăng ký
          </Link>
        </footer>
      </div>
    </main>
  );
}
