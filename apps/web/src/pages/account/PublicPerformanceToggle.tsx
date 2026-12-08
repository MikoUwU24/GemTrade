import { userSettingsSchema, type UserSettings } from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, type ChangeEvent } from "react";
import { useApi } from "../../api/context";
import { messageForError } from "../../auth/error-messages";

const USER_SETTINGS_QUERY_KEY = ["user-settings"] as const;
const USER_SETTINGS_PATH = "/me/settings";

function PublicPerformanceControl({
  checked,
  disabled,
  emailVerified,
  error,
  savedNotice,
  onToggle,
}: {
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly emailVerified: boolean;
  readonly error: Error | null;
  readonly savedNotice: string | null;
  readonly onToggle: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="space-y-2 rounded-md border p-3">
      <label className="flex items-center gap-2.5 text-sm">
        <input
          type="checkbox"
          role="switch"
          aria-label="Công khai hiệu suất"
          checked={checked}
          disabled={disabled}
          onChange={onToggle}
          className="h-4 w-4 accent-primary disabled:cursor-not-allowed"
        />
        <span className="font-medium">Công khai hiệu suất</span>
      </label>
      <p className="text-xs text-muted-foreground">
        Cho phép hiển thị biệt danh và TWR của tài khoản cá nhân trên bảng xếp hạng công khai.
      </p>
      {!emailVerified && (
        <p className="text-xs text-muted-foreground">
          Hãy xác thực email để thay đổi tùy chọn này.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(error)}
        </p>
      )}
      {savedNotice && <p className="text-sm text-muted-foreground">{savedNotice}</p>}
    </div>
  );
}

function usePublicPerformanceSetting() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const settingsQuery = useQuery<UserSettings>({
    queryKey: USER_SETTINGS_QUERY_KEY,
    queryFn: async () => userSettingsSchema.parse(await api.send("GET", USER_SETTINGS_PATH)),
  });

  const updateMutation = useMutation<UserSettings, Error, boolean>({
    mutationFn: async (publicPerformance) =>
      userSettingsSchema.parse(
        await api.send("PUT", USER_SETTINGS_PATH, { body: { publicPerformance } }),
      ),
    onSuccess: (updated) => {
      queryClient.setQueryData(USER_SETTINGS_QUERY_KEY, updated);
      setSavedNotice(
        updated.publicPerformance
          ? "Đã bật công khai hiệu suất trên bảng xếp hạng."
          : "Đã tắt công khai hiệu suất.",
      );
    },
  });

  const handleToggle = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      setSavedNotice(null);
      updateMutation.mutate(event.target.checked);
    },
    [updateMutation],
  );

  return { settingsQuery, updateMutation, savedNotice, handleToggle };
}

export function PublicPerformanceToggle({ emailVerified }: { readonly emailVerified: boolean }) {
  const { settingsQuery, updateMutation, savedNotice, handleToggle } = usePublicPerformanceSetting();

  return (
    <section aria-label="Bảng xếp hạng cá nhân" className="space-y-3">
      <h2 className="text-lg font-medium">Bảng xếp hạng cá nhân</h2>
      {settingsQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải cài đặt…</p>}
      {settingsQuery.isError && (
        <p role="alert" className="text-sm text-destructive">{messageForError(settingsQuery.error)}</p>
      )}
      {settingsQuery.data && (
        <PublicPerformanceControl
          checked={settingsQuery.data.publicPerformance}
          disabled={!emailVerified || updateMutation.isPending}
          emailVerified={emailVerified}
          error={updateMutation.error}
          savedNotice={savedNotice}
          onToggle={handleToggle}
        />
      )}
    </section>
  );
}
