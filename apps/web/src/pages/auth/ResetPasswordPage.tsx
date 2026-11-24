import { resetPasswordBodySchema } from "@gemtrade/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { AuthCard } from "@/components/AuthCard";
import { FormMessage } from "@/components/FormMessage";
import { TextField } from "@/components/TextField";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../../auth/auth-api";
import { vietnameseIssueMessage } from "../../auth/form-messages";
import { useSubmitError } from "../../auth/use-submit-error";

type ResetInput = z.input<typeof resetPasswordBodySchema>;

interface ResetPasswordPageProperties {
  readonly token?: string;
}

function ResetDone() {
  return (
    <AuthCard title="Đặt lại mật khẩu">
      <p className="text-sm">Mật khẩu đã được đổi.</p>
      <Link to="/login" className="text-sm underline">
        Đăng nhập
      </Link>
    </AuthCard>
  );
}

export function ResetPasswordPage({ token }: ResetPasswordPageProperties) {
  const auth = useAuthApi();
  const [isDone, setIsDone] = useState(false);
  const { message, run } = useSubmitError();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ResetInput, unknown, z.output<typeof resetPasswordBodySchema>>({
    resolver: zodResolver(resetPasswordBodySchema, { error: vietnameseIssueMessage }),
    defaultValues: { token: token ?? "" },
  });

  const onSubmit = handleSubmit((values) =>
    run(async () => {
      await auth.resetPassword(values);
      setIsDone(true);
    }),
  );

  if (isDone) return <ResetDone />;

  return (
    <AuthCard title="Đặt lại mật khẩu">
      {token === undefined ? (
        <p role="alert" className="text-sm text-destructive">
          Liên kết không hợp lệ
        </p>
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <input type="hidden" {...register("token")} />
          <TextField
            label="Mật khẩu mới"
            type="password"
            autoComplete="new-password"
            error={errors.password?.message}
            {...register("password")}
          />
          <FormMessage message={message} />
          <Button type="submit" disabled={isSubmitting} className="w-full">
            Đổi mật khẩu
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
