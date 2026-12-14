import { useCallback, useState } from "react";
import { messageForError } from "../../auth/error-messages";
import { Button } from "../../components/ui/button";
import { SourceAttribution } from "../../international/SourceAttribution";
import { useOpenInternationalAccount } from "../use-trading";

export interface OpenInternationalCardProperties {
  readonly onOpened?: () => void;
}

export function OpenInternationalCard({ onOpened }: OpenInternationalCardProperties) {
  const openMutation = useOpenInternationalAccount();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleOpen = useCallback(() => {
    setErrorMessage(null);
    openMutation.mutate(undefined, {
      onSuccess: () => onOpened?.(),
      onError: (error) => setErrorMessage(messageForError(error)),
    });
  }, [onOpened, openMutation]);

  return (
    <section className="panel flex max-w-xl flex-col gap-3 p-5">
      <h2 className="text-base font-semibold">Tài khoản quốc tế</h2>
      <ul className="flex list-disc flex-col gap-1.5 pl-4 text-xs text-muted-foreground">
        <li>
          Dữ liệu thị trường Mỹ có độ trễ khoảng 15 phút (Realtime cho một số mã trọng điểm).
        </li>
        <li>
          Tài khoản quốc tế tách biệt với tài khoản cơ sở và phái sinh — không thể chuyển tiền hoặc chứng khoán qua lại.
        </li>
      </ul>
      <SourceAttribution />
      {errorMessage && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      )}
      <div>
        <Button type="button" disabled={openMutation.isPending} onClick={handleOpen}>
          Mở tài khoản quốc tế
        </Button>
      </div>
    </section>
  );
}
