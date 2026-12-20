import { Link } from "@tanstack/react-router";

export function NotFoundPage() {
  return (
    <main className="flex flex-col items-center gap-3 p-10 text-center">
      <h1 className="text-xl font-semibold">Không tìm thấy trang</h1>
      <Link to="/" className="text-sm font-semibold text-primary hover:underline">
        Về trang chủ
      </Link>
    </main>
  );
}
