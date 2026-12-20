import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { useMe } from "../auth/use-me";
import { NotificationBell } from "../notifications/NotificationBell";
import { SymbolSearch } from "../search/SymbolSearch";
import { ThemeToggle } from "../theme/ThemeToggle";
import { MarketMenu } from "./MarketMenu";
import { UserMenu } from "./UserMenu";

const NAV_CLASS =
  "border-b-2 border-transparent px-1 py-3 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground data-[status=active]:border-primary data-[status=active]:font-semibold data-[status=active]:text-foreground";

const NAV_LINKS = [
  { to: "/dashboard", label: "Dashboard" },
  { to: "/market", label: "Toàn cảnh" },
  { to: "/board", label: "Bảng giá" },
  { to: "/news", label: "Tin tức" },
  { to: "/blog", label: "Blog" },
  { to: "/screener", label: "Bộ lọc" },
  { to: "/trade", label: "Giao dịch" },
  { to: "/journal", label: "Nhật ký" },
  { to: "/calendar", label: "Lịch sự kiện" },
  { to: "/alerts", label: "Cảnh báo" },
  { to: "/backtest", label: "Backtest" },
  { to: "/seasons", label: "Thi đấu" },
  { to: "/leaderboard", label: "Xếp hạng" },
  { to: "/learn", label: "Tìm hiểu" },
] as const;

export function AppHeader() {
  const { me } = useMe();
  return (
    <header className="flex flex-wrap items-center gap-x-5 border-b bg-panel px-4">
      <span className="ticker text-base">GemTrade</span>
      <nav aria-label="Trang chính" className="flex gap-4">
        {NAV_LINKS.map((link) => (
          <Fragment key={link.to}>
            <Link to={link.to} className={NAV_CLASS}>
              {link.label}
            </Link>
            {link.to === "/market" && <MarketMenu />}
          </Fragment>
        ))}
        {me?.role === "admin" && (
          <Link to="/admin/seasons" className={NAV_CLASS}>
            Quản trị mùa giải
          </Link>
        )}
      </nav>
      <div data-tour="search" className="order-last w-full pb-2 sm:order-none sm:w-72 sm:pb-0">
        <SymbolSearch />
      </div>
      <div className="ml-auto flex items-center gap-3 py-1.5">
        <NotificationBell />
        <ThemeToggle />
        <UserMenu />
      </div>
    </header>
  );
}
