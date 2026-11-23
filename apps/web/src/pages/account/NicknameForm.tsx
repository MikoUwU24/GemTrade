import { updateMeBodySchema, type Me } from "@gemtrade/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { FormMessage } from "@/components/FormMessage";
import { TextField } from "@/components/TextField";
import { Button } from "@/components/ui/button";
import { useAuthApi } from "../../auth/auth-api";
import { vietnameseIssueMessage } from "../../auth/form-messages";
import { ME_QUERY_KEY } from "../../auth/use-me";
import { useSubmitError } from "../../auth/use-submit-error";

type NicknameInput = z.input<typeof updateMeBodySchema>;

interface NicknameFormProperties {
  readonly nickname: string;
}

export function NicknameForm({ nickname }: NicknameFormProperties) {
  const auth = useAuthApi();
  const queryClient = useQueryClient();
  const [isSaved, setIsSaved] = useState(false);
  const { message, run } = useSubmitError();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<NicknameInput, unknown, z.output<typeof updateMeBodySchema>>({
    resolver: zodResolver(updateMeBodySchema, { error: vietnameseIssueMessage }),
    defaultValues: { nickname },
  });

  const onSubmit = handleSubmit((values) =>
    run(async () => {
      setIsSaved(false);
      const updated = await auth.updateNickname(values.nickname);
      queryClient.setQueryData<Me>(ME_QUERY_KEY, updated);
      setIsSaved(true);
    }),
  );

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-3">
      <h2 className="text-lg font-medium">Biệt danh</h2>
      <TextField label="Biệt danh" error={errors.nickname?.message} {...register("nickname")} />
      <FormMessage message={message} />
      {isSaved && <p className="text-sm">Đã lưu biệt danh.</p>}
      <Button type="submit" disabled={isSubmitting}>
        Lưu
      </Button>
    </form>
  );
}
