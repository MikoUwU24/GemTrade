import { useMutation } from "@tanstack/react-query";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../auth/auth-api";
import { messageForError } from "../auth/error-messages";
import { useMe } from "../auth/use-me";

const SENT_MESSAGE = "Đã gửi, hãy kiểm tra hộp thư.";
const NOT_SENT_MESSAGE = "Không gửi được email, thử lại sau 1 phút.";

export function VerifyEmailBanner() {
  const { me } = useMe();
  const auth = useAuthApi();
  const resend = useMutation({ mutationFn: auth.resendVerification });

  const { mutate: resendEmail } = resend;
  const handleResend = useCallback(() => resendEmail(), [resendEmail]);

  if (me === null || me.emailVerified) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b bg-muted p-2 text-sm">
      <span>Hãy xác thực email để dùng danh sách theo dõi.</span>
      <Button variant="outline" size="sm" disabled={resend.isPending} onClick={handleResend}>
        Gửi lại email
      </Button>
      {resend.isSuccess && (
        <span>{resend.data.verificationEmail === "sent" ? SENT_MESSAGE : NOT_SENT_MESSAGE}</span>
      )}
      {resend.isError && <span className="text-destructive">{messageForError(resend.error)}</span>}
    </div>
  );
}
