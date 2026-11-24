import { forgotPasswordBodySchema } from "@gemtrade/contracts";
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

type ForgotInput = z.input<typeof forgotPasswordBodySchema>;

export function ForgotPasswordPage() {
  const auth = useAuthApi();
  const [isSent, setIsSent] = useState(false);
  const { message, run } = useSubmitError();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotInput, unknown, z.output<typeof forgotPasswordBodySchema>>({
    resolver: zodResolver(forgotPasswordBodySchema, { error: vietnameseIssueMessage }),
  });

  const onSubmit = handleSubmit((values) =>
    run(async () => {
      await auth.forgotPassword(values.email);
      setIsSent(true);
    }),
  );

  return (
    <AuthCard title="Quên mật khẩu">
      {isSent ? (
        <p className="text-sm">Nếu email tồn tại trong hệ thống, chúng tôi đã gửi liên kết đặt lại mật khẩu (có hiệu lực 1 giờ).</p>
      ) : (
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          <TextField label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
          <FormMessage message={message} />
          <Button type="submit" disabled={isSubmitting} className="w-full">
            Gửi liên kết
          </Button>
        </form>
      )}
      <Link to="/login" className="text-sm underline">
        Quay lại đăng nhập
      </Link>
    </AuthCard>
  );
}
