import { Link } from "@tanstack/react-router";
import { TERMS_DISCLAIMER } from "../pages/terms/TermsPage";

export function AppFooter() {
  return (
    <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-panel px-4 py-3 text-xs text-muted-foreground">
      <span>{TERMS_DISCLAIMER}</span>
      <Link to="/terms" className="underline hover:text-foreground">
        Điều khoản sử dụng
      </Link>
    </footer>
  );
}
