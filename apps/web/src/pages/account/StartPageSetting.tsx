import { userSettingsSchema, type StartPage, type UserSettings } from "@gemtrade/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, type ChangeEvent } from "react";
import { useApi } from "../../api/context";
import { messageForError } from "../../auth/error-messages";
import { USER_SETTINGS_PATH, USER_SETTINGS_QUERY_KEY, useUserSettings } from "./use-user-settings";

const OPTIONS: readonly { readonly value: StartPage; readonly label: string }[] = [
  { value: "dashboard", label: "Dashboard" },
  { value: "home", label: "Trang chủ (toàn cảnh và tin tức)" },
];

/** BR-118: the page `/` opens for a signed-in user. */
export function StartPageSetting({ emailVerified }: { readonly emailVerified: boolean }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const settings = useUserSettings();
  const update = useMutation<UserSettings, Error, StartPage>({
    mutationFn: async (startPage) =>
      userSettingsSchema.parse(
        await api.send("PUT", USER_SETTINGS_PATH, {
          body: { publicPerformance: settings.data?.publicPerformance ?? false, startPage },
        }),
      ),
    onSuccess: (updated) => queryClient.setQueryData(USER_SETTINGS_QUERY_KEY, updated),
  });
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => update.mutate(event.target.value === "home" ? "home" : "dashboard"),
    [update],
  );
  if (settings.data === undefined) return null;
  return (
    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-lg font-medium">Trang mở đầu</legend>
      {OPTIONS.map((option) => (
        <label key={option.value} className="flex items-center gap-2.5 text-sm">
          <input
            type="radio"
            name="start-page"
            value={option.value}
            checked={settings.data.startPage === option.value}
            disabled={!emailVerified || update.isPending}
            onChange={handleChange}
            className="h-4 w-4 accent-primary"
          />
          {option.label}
        </label>
      ))}
      {update.error && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(update.error)}
        </p>
      )}
    </fieldset>
  );
}
