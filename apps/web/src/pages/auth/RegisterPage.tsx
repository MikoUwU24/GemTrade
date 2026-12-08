import { registerBodySchema } from "@gemtrade/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { Controller, useForm, type Control, type ControllerRenderProps } from "react-hook-form";
import type { z } from "zod";
import { AuthCard } from "@/components/AuthCard";
import { FormMessage } from "@/components/FormMessage";
import { TextField } from "@/components/TextField";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useAuthApi } from "../../auth/auth-api";
import { vietnameseIssueMessage } from "../../auth/form-messages";
import { useSubmitError } from "../../auth/use-submit-error";

type RegisterInput = z.input<typeof registerBodySchema>;
type RegisterOutput = z.output<typeof registerBodySchema>;

function CheckEmailNotice({ emailFailed }: { readonly emailFailed: boolean }) {
  return (
    <AuthCard title="Kiểm tra email của bạn">
      <p className="text-sm">
        {emailFailed
          ? "Tài khoản đã được tạo nhưng chưa gửi được email xác thực. Hãy đăng nhập và bấm \"Gửi lại email\"."
          : "Chúng tôi đã gửi liên kết xác thực. Hãy mở email để kích hoạt tài khoản."}
      </p>
      <Link to="/login" className="text-sm underline">
        Đăng nhập
      </Link>
    </AuthCard>
  );
}

interface TermsCheckboxProperties {
  readonly control: Control<RegisterInput, unknown, RegisterOutput>;
  readonly error?: string;
}

interface TermsBoxProperties {
  readonly field: ControllerRenderProps<RegisterInput, "acceptTerms">;
  readonly isInvalid: boolean;
}

function TermsBox({ field, isInvalid }: TermsBoxProperties) {
  const { onChange } = field;
  const handleChange = useCallback((checked: boolean | "indeterminate") => onChange(checked === true), [onChange]);
  return (
    <Checkbox id="accept-terms" checked={field.value} onCheckedChange={handleChange} aria-invalid={isInvalid ? true : undefined} />
  );
}

function TermsCheckbox({ control, error }: TermsCheckboxProperties) {
  const renderCheckbox = useCallback(
    ({ field }: { field: ControllerRenderProps<RegisterInput, "acceptTerms"> }) => (
      <TermsBox field={field} isInvalid={error !== undefined} />
    ),
    [error],
  );
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Controller control={control} name="acceptTerms" render={renderCheckbox} />
        <Label htmlFor="accept-terms">Tôi đồng ý với điều khoản sử dụng</Label>
        <Link to="/terms" className="text-xs text-muted-foreground underline hover:text-foreground">
          Xem điều khoản
        </Link>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

export function RegisterPage() {
  const auth = useAuthApi();
  const [emailFailed, setEmailFailed] = useState<boolean | null>(null);
  const { message, run } = useSubmitError();
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterInput, unknown, RegisterOutput>({
    resolver: zodResolver(registerBodySchema, { error: vietnameseIssueMessage }),
    defaultValues: { acceptTerms: false as unknown as true },
  });

  const onSubmit = handleSubmit((values) =>
    run(async () => {
      const result = await auth.register(values);
      setEmailFailed(result.verificationEmail === "failed");
    }),
  );

  if (emailFailed !== null) return <CheckEmailNotice emailFailed={emailFailed} />;

  return (
    <AuthCard title="Tạo tài khoản">
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <TextField label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
        <TextField label="Biệt danh" autoComplete="nickname" error={errors.nickname?.message} {...register("nickname")} />
        <TextField
          label="Mật khẩu"
          type="password"
          autoComplete="new-password"
          error={errors.password?.message}
          {...register("password")}
        />
        <TermsCheckbox control={control} error={errors.acceptTerms?.message} />
        <FormMessage message={message} />
        <Button type="submit" disabled={isSubmitting} className="w-full">
          Đăng ký
        </Button>
      </form>
      <Link to="/login" className="text-sm underline">
        Đã có tài khoản? Đăng nhập
      </Link>
    </AuthCard>
  );
}
