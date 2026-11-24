import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AuthCard } from "@/components/AuthCard";
import { useAuthApi } from "../../auth/auth-api";
import { messageForError } from "../../auth/error-messages";
import { ME_QUERY_KEY } from "../../auth/use-me";

interface VerifyEmailPageProperties {
  readonly token?: string;
}

// A query (not an effect) so StrictMode's double mount shares one request; a second POST would burn the single-use token.
function useVerifyEmail(token: string | undefined) {
  const auth = useAuthApi();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["verify-email", token],
    enabled: token !== undefined,
    retry: false,
    staleTime: Infinity,
    queryFn: async () => {
      await auth.verifyEmail(token ?? "");
      await queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
      return true;
    },
  });
}

export function VerifyEmailPage({ token }: VerifyEmailPageProperties) {
  const { isSuccess, isError, error } = useVerifyEmail(token);

  let status = <p className="text-sm">Đang xác thực email...</p>;
  if (token === undefined) status = <p role="alert" className="text-sm text-destructive">Liên kết không hợp lệ</p>;
  else if (isSuccess) status = <p className="text-sm">Email đã được xác thực. Cảm ơn bạn!</p>;
  else if (isError)
    status = (
      <p role="alert" className="text-sm text-destructive">
        {messageForError(error)}
      </p>
    );

  return (
    <AuthCard title="Xác thực email">
      {status}
      <Link to="/" className="text-sm underline">
        Về trang chủ
      </Link>
    </AuthCard>
  );
}
