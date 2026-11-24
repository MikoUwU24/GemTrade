import { loginBodySchema } from "@gemtrade/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link, useRouter } from "@tanstack/react-router";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { AuthCard } from "@/components/AuthCard";
import { FormMessage } from "@/components/FormMessage";
import { TextField } from "@/components/TextField";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../../auth/auth-api";
import { vietnameseIssueMessage } from "../../auth/form-messages";
import { safeNextPath } from "../../auth/safe-next";
import { useSubmitError } from "../../auth/use-submit-error";
import { useRefreshIdentity } from "../../auth/use-me";

type LoginInput = z.input<typeof loginBodySchema>;

interface LoginPageProperties {
  readonly next?: string;
}

export function LoginPage({ next }: LoginPageProperties) {
  const auth = useAuthApi();
  const router = useRouter();
  const refreshIdentity = useRefreshIdentity();
  const { message, run } = useSubmitError();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput, unknown, z.output<typeof loginBodySchema>>({
    resolver: zodResolver(loginBodySchema, { error: vietnameseIssueMessage }),
  });

  const onSubmit = handleSubmit((values) =>
    run(async () => {
      await auth.login(values);
      await refreshIdentity();
      router.history.push(safeNextPath(next));
    }),
  );

  return (
    <AuthCard title="Đăng nhập">
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <TextField label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
        <TextField
          label="Mật khẩu"
          type="password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...register("password")}
        />
        <FormMessage message={message} />
        <Button type="submit" disabled={isSubmitting} className="w-full">
          Đăng nhập
        </Button>
      </form>
      <p className="space-x-3 text-sm">
        <Link to="/register" className="underline">
          Tạo tài khoản
        </Link>
        <Link to="/forgot-password" className="underline">
          Quên mật khẩu?
        </Link>
      </p>
    </AuthCard>
  );
}
