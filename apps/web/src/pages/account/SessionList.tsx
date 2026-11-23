import type { SessionInfo } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { FormMessage } from "@/components/FormMessage";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../../auth/auth-api";
import { messageForError } from "../../auth/error-messages";
import { ME_QUERY_KEY } from "../../auth/use-me";

const SESSIONS_QUERY_KEY = ["sessions"] as const;

const formatSessionTime = (iso: string): string => new Date(iso).toLocaleString("vi-VN");

interface SessionRowProperties {
  readonly session: SessionInfo;
  readonly isBusy: boolean;
  readonly onRevoke: (id: string) => void;
}

function SessionRow({ session, isBusy, onRevoke }: SessionRowProperties) {
  const handleRevoke = useCallback(() => onRevoke(session.id), [onRevoke, session.id]);
  return (
    <li className="flex items-center justify-between gap-3 p-3 text-sm">
      <div>
        <p>
          {session.userAgent ?? "Thiết bị không xác định"}
          {session.current && <strong> (thiết bị này)</strong>}
        </p>
        <p className="text-muted-foreground">Hoạt động gần nhất: {formatSessionTime(session.lastSeenAt)}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={isBusy}
        onClick={handleRevoke}
        aria-label={`Đăng xuất ${session.userAgent ?? "thiết bị"}`}
      >
        Đăng xuất
      </Button>
    </li>
  );
}

export function SessionList() {
  const auth = useAuthApi();
  const queryClient = useQueryClient();
  const sessions = useQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: auth.listSessions });
  const revoke = useMutation({
    mutationFn: auth.revokeSession,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: SESSIONS_QUERY_KEY });
      // Revoking the current session signs this browser out; /auth/me then answers 401.
      await queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
    },
  });

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-medium">Thiết bị đăng nhập</h2>
      <FormMessage message={revoke.isError ? messageForError(revoke.error) : null} />
      <ul className="divide-y rounded-md border">
        {sessions.data?.map((session) => (
          <SessionRow key={session.id} session={session} isBusy={revoke.isPending} onRevoke={revoke.mutate} />
        ))}
      </ul>
    </section>
  );
}
