import { Link, useRouter } from "@tanstack/react-router";
import { useMutation } from "@tanstack/react-query";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../auth/auth-api";
import { useMe, useRefreshIdentity } from "../auth/use-me";
import { InstallAppButton } from "../pwa/InstallAppButton";

const LOGOUT_ERROR_MESSAGE = "Không thể đăng xuất, thử lại.";

export function UserMenu() {
  const { me, isLoading } = useMe();
  const auth = useAuthApi();
  const router = useRouter();
  const refreshIdentity = useRefreshIdentity();
  const logout = useMutation({
    mutationFn: auth.logout,
    onSuccess: async () => {
      // Leave first: refreshing makes /auth/me answer 401, which would bounce a protected page to /login.
      router.history.push("/");
      await refreshIdentity();
    },
  });

  const { mutate: signOut } = logout;
  const handleSignOut = useCallback(() => signOut(), [signOut]);

  if (isLoading) return null;
  if (me === null)
    return (
      <nav className="flex items-center gap-3 text-sm">
        <InstallAppButton />
        <Link to="/login" className="hover:underline">
          Đăng nhập
        </Link>
        <Link to="/register" className="hover:underline">
          Đăng ký
        </Link>
      </nav>
    );
  return (
    <nav className="flex items-center gap-3 text-sm">
      {logout.isError && (
        <span role="alert" className="text-destructive">
          {LOGOUT_ERROR_MESSAGE}
        </span>
      )}
      <InstallAppButton />
      <Link to="/account" className="hover:underline">
        {me.nickname}
      </Link>
      <Button variant="outline" size="sm" disabled={logout.isPending} onClick={handleSignOut}>
        Đăng xuất
      </Button>
    </nav>
  );
}
