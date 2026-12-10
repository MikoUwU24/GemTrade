import { Link } from "@tanstack/react-router";

/** F-22: the last block of the guest home page. */
export function SignUpInvite() {
  return (
    <section aria-labelledby="home-invite" className="rounded-md bg-foreground p-5 text-background">
      <h2 id="home-invite" className="text-lg font-semibold">
        Luyện giao dịch với tiền ảo
      </h2>
      <p className="mt-1 mb-4 text-sm opacity-80">
        Đăng ký miễn phí để đặt lệnh trên dữ liệu thật, theo dõi watchlist và nhận tin về mã bạn quan tâm.
      </p>
      <Link to="/register" className="inline-block rounded-md bg-background px-4 py-2 text-sm font-semibold text-foreground">
        Tạo tài khoản
      </Link>
    </section>
  );
}
