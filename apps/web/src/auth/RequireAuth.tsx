import { Button } from "@/components/ui/button";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";
import { useMe } from "./use-me";

interface RequireAuthProperties {
  readonly children: ReactNode;
}

export function RequireAuth({ children }: RequireAuthProperties) {
  const { me, isLoading, hasFailed, retry } = useMe();
  const navigate = useNavigate();
  const next = useRouterState({ select: (state) => state.location.href });
  const isSignedOut = !isLoading && !hasFailed && me === null;
  // The location changes to /login while this component is still mounted; without the guard `next` would nest forever.
  const hasRedirected = useRef(false);

  useEffect(() => {
    if (!isSignedOut || hasRedirected.current) return;
    hasRedirected.current = true;
    // fire-and-forget: navigation errors surface in the router
    void navigate({ to: "/login", search: { next }, replace: true });
  }, [isSignedOut, navigate, next]);

  if (hasFailed) {
    return (
      <div role="alert" className="flex items-center gap-3 p-4 text-sm">
        <span>Không tải được thông tin tài khoản.</span>
        <Button variant="outline" size="sm" onClick={retry}>
          Thử lại
        </Button>
      </div>
    );
  }
  if (isLoading || isSignedOut) return <p className="p-4 text-sm text-muted-foreground">Đang tải...</p>;
  return children;
}
