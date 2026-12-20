import { Link, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** Sends a guest to sign in and back to the page they were reading. */
export function SignInLink({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  const next = useRouterState({ select: (state) => state.location.href });
  return (
    <Link to="/login" search={{ next }} className={className}>
      {children}
    </Link>
  );
}
