import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  notificationSettingsSchema,
  type NotificationCategory,
  type NotificationChannel,
  type NotificationSettings as NotificationSettingsData,
  type NotificationSettingsUpdate,
} from "@gemtrade/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApi } from "../../api/context";
import { messageForError } from "../../auth/error-messages";

const SETTINGS_QUERY_KEY = ["notification-settings"] as const;
const SETTINGS_PATH = "/notification-settings";

const CATEGORY_LABELS: Readonly<Record<NotificationCategory, string>> = {
  alerts: "Cảnh báo",
  orders: "Khớp lệnh",
  margin: "Ký quỹ",
  expiry: "Đáo hạn",
  system: "Hệ thống",
};

const CHANNEL_LABELS: Readonly<Record<NotificationChannel, string>> = {
  email: "Email",
  telegram: "Telegram",
  push: "Web Push",
};

function isChannelAvailable(
  channels: NotificationSettingsData["channels"],
  channel: NotificationChannel,
): boolean {
  if (channel === "email") return channels.email.verified;
  if (channel === "telegram") return channels.telegram.connected;
  return channels.push.connected;
}

interface ChannelHeaderProperties {
  readonly channel: NotificationChannel;
  readonly channels: NotificationSettingsData["channels"];
}

function ChannelHeader({ channel, channels }: ChannelHeaderProperties) {
  const available = isChannelAvailable(channels, channel);
  return (
    <th scope="col" className={`px-3 py-2 text-center font-medium ${available ? "" : "opacity-50"}`}>
      <div className="flex flex-col items-center gap-1">
        <span>{CHANNEL_LABELS[channel]}</span>
        {!available && channel === "email" && (
          <span className="text-xs font-normal text-muted-foreground">Xác thực email để nhận</span>
        )}
        {!available && channel !== "email" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled
            title="Sắp hỗ trợ kết nối kênh này"
            className="h-6 px-2 text-xs"
          >
            Kết nối
          </Button>
        )}
      </div>
    </th>
  );
}

interface PreferenceCellProperties {
  readonly category: NotificationCategory;
  readonly channel: NotificationChannel;
  readonly available: boolean;
  readonly checked: boolean;
  readonly onToggle: (category: NotificationCategory, channel: NotificationChannel) => void;
}

function PreferenceCell({ category, channel, available, checked, onToggle }: PreferenceCellProperties) {
  const handleChange = useCallback(() => onToggle(category, channel), [category, channel, onToggle]);
  return (
    <td className={`px-3 py-2 text-center ${available ? "" : "opacity-50"}`}>
      <input
        type="checkbox"
        role="switch"
        aria-label={`${CATEGORY_LABELS[category]} - ${CHANNEL_LABELS[channel]}`}
        checked={checked}
        disabled={!available}
        onChange={handleChange}
        className="h-4 w-4 accent-primary disabled:cursor-not-allowed"
      />
    </td>
  );
}

interface PreferencesTableProperties {
  readonly channels: NotificationSettingsData["channels"];
  readonly preferences: NotificationSettingsUpdate["preferences"];
  readonly onToggle: (category: NotificationCategory, channel: NotificationChannel) => void;
}

function PreferencesTable({ channels, preferences, onToggle }: PreferencesTableProperties) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              Nhóm thông báo
            </th>
            {NOTIFICATION_CHANNELS.map((channel) => (
              <ChannelHeader key={channel} channel={channel} channels={channels} />
            ))}
          </tr>
        </thead>
        <tbody>
          {NOTIFICATION_CATEGORIES.map((category) => (
            <tr key={category} className="border-b last:border-b-0">
              <th scope="row" className="px-3 py-2 text-left font-normal">
                {CATEGORY_LABELS[category]}
              </th>
              {NOTIFICATION_CHANNELS.map((channel) => (
                <PreferenceCell
                  key={channel}
                  category={category}
                  channel={channel}
                  available={isChannelAvailable(channels, channel)}
                  checked={Boolean(preferences[category]?.[channel])}
                  onToggle={onToggle}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface QuietHoursSectionProperties {
  readonly quiet: NotificationSettingsUpdate["quiet"];
  readonly onChange: (next: NotificationSettingsUpdate["quiet"]) => void;
}

function QuietHoursSection({ quiet, onChange }: QuietHoursSectionProperties) {
  const handleEnabled = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ ...quiet, enabled: event.target.checked }),
    [onChange, quiet],
  );
  const handleStart = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ ...quiet, start: event.target.value }),
    [onChange, quiet],
  );
  const handleEnd = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => onChange({ ...quiet, end: event.target.value }),
    [onChange, quiet],
  );

  return (
    <fieldset className="space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">Giờ yên lặng (giờ Việt Nam)</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          role="switch"
          aria-label="Bật giờ yên lặng"
          checked={quiet.enabled}
          onChange={handleEnabled}
          className="h-4 w-4 accent-primary"
        />
        <span>Tạm hoãn thông báo ngoài giờ</span>
      </label>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="quiet-start">Giờ bắt đầu</Label>
          <Input id="quiet-start" type="time" value={quiet.start} disabled={!quiet.enabled} onChange={handleStart} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="quiet-end">Giờ kết thúc</Label>
          <Input id="quiet-end" type="time" value={quiet.end} disabled={!quiet.enabled} onChange={handleEnd} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Cảnh báo ký quỹ luôn được gửi kể cả trong giờ yên lặng.</p>
    </fieldset>
  );
}

function togglePreference(
  base: NotificationSettingsUpdate,
  category: NotificationCategory,
  channel: NotificationChannel,
): NotificationSettingsUpdate {
  const row = base.preferences[category];
  return {
    ...base,
    preferences: { ...base.preferences, [category]: { ...row, [channel]: !row?.[channel] } },
  };
}

function useNotificationSettingsState() {
  const api = useApi();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<NotificationSettingsUpdate | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const settingsQuery = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: async () => notificationSettingsSchema.parse(await api.send("GET", SETTINGS_PATH)),
  });

  const serverSnapshot = useMemo<NotificationSettingsUpdate | null>(
    () => (settingsQuery.data ? { quiet: settingsQuery.data.quiet, preferences: settingsQuery.data.preferences } : null),
    [settingsQuery.data],
  );
  const current = draft ?? serverSnapshot;

  const saveMutation = useMutation({
    mutationFn: async (body: NotificationSettingsUpdate) =>
      notificationSettingsSchema.parse(await api.send("PUT", SETTINGS_PATH, { body })),
    onSuccess: (updated) => {
      queryClient.setQueryData(SETTINGS_QUERY_KEY, updated);
      setDraft(null);
      setSavedNotice(true);
    },
  });

  const handleToggle = useCallback(
    (category: NotificationCategory, channel: NotificationChannel) => {
      setSavedNotice(false);
      setDraft((previous) => {
        const base = previous ?? serverSnapshot;
        return base ? togglePreference(base, category, channel) : null;
      });
    },
    [serverSnapshot],
  );

  const handleQuietChange = useCallback(
    (quiet: NotificationSettingsUpdate["quiet"]) => {
      setSavedNotice(false);
      setDraft((previous) => {
        const base = previous ?? serverSnapshot;
        return base ? { ...base, quiet } : null;
      });
    },
    [serverSnapshot],
  );

  return { settingsQuery, saveMutation, current, savedNotice, setSavedNotice, handleToggle, handleQuietChange };
}

export function NotificationSettings() {
  const { settingsQuery, saveMutation, current, savedNotice, setSavedNotice, handleToggle, handleQuietChange } =
    useNotificationSettingsState();

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      if (!current) return;
      setSavedNotice(false);
      saveMutation.mutate(current);
    },
    [current, saveMutation, setSavedNotice],
  );

  return (
    <section aria-label="Cài đặt thông báo" className="space-y-4">
      <h2 className="text-lg font-medium">Cài đặt thông báo</h2>
      {settingsQuery.isLoading && <p className="text-sm text-muted-foreground">Đang tải cài đặt thông báo...</p>}
      {settingsQuery.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(settingsQuery.error)}
        </p>
      )}
      {settingsQuery.data && current && (
        <form onSubmit={handleSubmit} className="space-y-4">
          <PreferencesTable
            channels={settingsQuery.data.channels}
            preferences={current.preferences}
            onToggle={handleToggle}
          />
          <QuietHoursSection quiet={current.quiet} onChange={handleQuietChange} />
          {saveMutation.isError && (
            <p role="alert" className="text-sm text-destructive">
              {messageForError(saveMutation.error)}
            </p>
          )}
          {savedNotice && <p className="text-sm">Đã lưu cài đặt thông báo.</p>}
          <Button type="submit" disabled={saveMutation.isPending}>
            Lưu cài đặt thông báo
          </Button>
        </form>
      )}
    </section>
  );
}
