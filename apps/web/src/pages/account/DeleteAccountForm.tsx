import { deleteAccountBodySchema } from "@gemtrade/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { FormMessage } from "@/components/FormMessage";
import { TextField } from "@/components/TextField";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../../auth/auth-api";
import { vietnameseIssueMessage } from "../../auth/form-messages";
import { useRefreshIdentity } from "../../auth/use-me";
import { useSubmitError } from "../../auth/use-submit-error";

type DeleteInput = z.input<typeof deleteAccountBodySchema>;

export function DeleteAccountForm() {
  const auth = useAuthApi();
  const router = useRouter();
  const refreshIdentity = useRefreshIdentity();
  const { message, run } = useSubmitError();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<DeleteInput, unknown, z.output<typeof deleteAccountBodySchema>>({
    resolver: zodResolver(deleteAccountBodySchema, { error: vietnameseIssueMessage }),
  });

  const onSubmit = handleSubmit((values) =>
    run(async () => {
      await auth.deleteAccount(values.password);
      // Leave first: refreshing makes /auth/me answer 401, which would bounce a protected page to /login.
      router.history.push("/");
      await refreshIdentity();
    }),
  );

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3">
      <h2 className="text-lg font-medium text-destructive">Xóa tài khoản</h2>
      <p className="text-sm text-muted-foreground">
        Tài khoản sẽ bị xóa và mọi thiết bị bị đăng xuất. Dữ liệu được giữ 7 ngày rồi xóa hẳn. Nhập lại mật khẩu để xác nhận.
      </p>
      <TextField
        label="Mật khẩu hiện tại"
        type="password"
        autoComplete="current-password"
        error={errors.password?.message}
        {...register("password")}
      />
      <FormMessage message={message} />
      <Button type="submit" variant="destructive" disabled={isSubmitting}>
        Xóa tài khoản
      </Button>
    </form>
  );
}
