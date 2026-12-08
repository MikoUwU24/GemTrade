import { useEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMe } from "./auth/use-me";
import { HomePage } from "./pages/home/HomePage";

function IndexSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Đang tải"
      className="grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_400px]"
    >
      <div className="panel min-w-0 space-y-3 p-3">
        <div className="h-8 w-64 animate-pulse rounded bg-muted" />
        <div className="h-[420px] w-full animate-pulse rounded bg-muted" />
      </div>
      <div className="panel min-w-0 space-y-3 p-3">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-[360px] w-full animate-pulse rounded bg-muted" />
      </div>
    </main>
  );
}

export function IndexRoute() {
  const { me, isLoading } = useMe();
  const navigate = useNavigate();
  const hasRedirected = useRef(false);

  useEffect(() => {
    if (isLoading || me === null || hasRedirected.current) return;
    hasRedirected.current = true;
    void navigate({ to: "/dashboard", replace: true });
  }, [isLoading, me, navigate]);

  if (isLoading || me !== null) return <IndexSkeleton />;
  return <HomePage />;
}
