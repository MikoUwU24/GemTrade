import { Link } from "@tanstack/react-router";
import { useMe } from "../auth/use-me";
import { NotificationBell } from "../notifications/NotificationBell";
import { SymbolSearch } from "../search/SymbolSearch";
import { ThemeToggle } from "../theme/ThemeToggle";
import { UserMenu } from "./UserMenu";

const NAV_CLASS =
  "border-b-2 border-transparent px-1 py-3 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground data-[status=active]:border-primary data-[status=active]:font-semibold data-[status=active]:text-foreground";

export function AppHeader() {
  const { me } = useMe();
  return (
    <header className="flex flex-wrap items-center gap-x-5 border-b bg-panel px-4">
      <span className="ticker text-base">GemTrade</span>
      <nav aria-label="Trang chính" className="flex gap-4">
        <Link to="/dashboard" className={NAV_CLASS}>
          Dashboard
        </Link>
        <Link to="/market" className={NAV_CLASS}>
          Toàn cảnh
        </Link>
        <Link to="/board" className={NAV_CLASS}>
          Bảng giá
        </Link>
        <Link to="/screener" className={NAV_CLASS}>
          Bộ lọc
        </Link>
        <Link to="/trade" className={NAV_CLASS}>
          Giao dịch
        </Link>
        <Link to="/alerts" className={NAV_CLASS}>
          Cảnh báo
        </Link>
        <Link to="/backtest" className={NAV_CLASS}>
          Backtest
        </Link>
        <Link to="/seasons" className={NAV_CLASS}>
          Thi đấu
        </Link>
        <Link to="/leaderboard" className={NAV_CLASS}>
          Xếp hạng
        </Link>
        {me?.role === "admin" && (
          <Link to="/admin/seasons" className={NAV_CLASS}>
            Quản trị mùa giải
          </Link>
        )}
      </nav>
      <SymbolSearch className="order-last w-full pb-2 sm:order-none sm:w-72 sm:pb-0" />
      <div className="ml-auto flex items-center gap-3 py-1.5">
        <NotificationBell />
        <ThemeToggle />
        <UserMenu />
      </div>
    </header>
  );
}
