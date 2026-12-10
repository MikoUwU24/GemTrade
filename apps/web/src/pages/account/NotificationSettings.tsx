import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CHANNELS,
  notificationSettingsSchema,
  telegramLinkResponseSchema,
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
import { PushError, useWebPush } from "../../notifications/use-push";

const SETTINGS_QUERY_KEY = ["notification-settings"] as const;
const SETTINGS_PATH = "/notification-settings";
const TELEGRAM_LINK_PATH = "/notification-channels/telegram/link";
const TELEGRAM_CHANNEL_PATH = "/notification-channels/telegram";

const CATEGORY_LABELS: Readonly<Record<NotificationCategory, string>> = {
  alerts: "Cảnh báo",
  orders: "Khớp lệnh",
  margin: "Ký quỹ",
  expiry: "Đáo hạn",
  system: "Hệ thống",
  calendar: "Lịch sự kiện",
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

interface ChannelHeaderActions {
  readonly onConnect: () => void;
  readonly onDisconnect: () => void;
  readonly busy: boolean;
  readonly canConnect?: boolean;
}

interface ChannelHeaderProperties {
  readonly channel: NotificationChannel;
  readonly channels: NotificationSettingsData["channels"];
  readonly telegram: ChannelHeaderActions;
  readonly push: ChannelHeaderActions;
}

function ConnectableChannelControl({
  channelState,
  actions,
}: {
  readonly channelState: { readonly connected: boolean; readonly available?: boolean };
  readonly actions: ChannelHeaderActions;
}) {
  if (channelState.connected) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={actions.busy}
        onClick={actions.onDisconnect}
        className="h-6 px-2 text-xs"
      >
        Ngắt kết nối
      </Button>
    );
  }
  if (channelState.available === false || actions.canConnect === false) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={actions.busy}
      onClick={actions.onConnect}
      className="h-6 px-2 text-xs"
    >
      Kết nối
    </Button>
  );
}

function ChannelHeader({ channel, channels, telegram, push }: ChannelHeaderProperties) {
  const available = isChannelAvailable(channels, channel);
  return (
    <th scope="col" className={`px-3 py-2 text-center font-medium ${available ? "" : "opacity-50"}`}>
      <div className="flex flex-col items-center gap-1">
        <span>{CHANNEL_LABELS[channel]}</span>
        {!available && channel === "email" && (
          <span className="text-xs font-normal text-muted-foreground">Xác thực email để nhận</span>
        )}
        {channel === "telegram" && (
          <ConnectableChannelControl channelState={channels.telegram} actions={telegram} />
        )}
        {channel === "push" && (
          <ConnectableChannelControl channelState={channels.push} actions={push} />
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
  readonly telegram: ChannelHeaderActions;
  readonly push: ChannelHeaderActions;
}

function PreferencesTable({ channels, preferences, onToggle, telegram, push }: PreferencesTableProperties) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="border-b bg-muted/40">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              Nhóm thông báo
            </th>
            {NOTIFICATION_CHANNELS.map((channel) => (
              <ChannelHeader
                key={channel}
                channel={channel}
                channels={channels}
                telegram={telegram}
                push={push}
              />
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

function applyPreferenceToggle(
  base: NotificationSettingsUpdate | null,
  category: NotificationCategory,
  channel: NotificationChannel,
): NotificationSettingsUpdate | null {
  return base === null ? null : togglePreference(base, category, channel);
}

function applyQuietUpdate(
  base: NotificationSettingsUpdate | null,
  quiet: NotificationSettingsUpdate["quiet"],
): NotificationSettingsUpdate | null {
  return base === null ? null : { ...base, quiet };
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
      setDraft((previous) => applyPreferenceToggle(previous ?? serverSnapshot, category, channel));
    },
    [serverSnapshot],
  );

  const handleQuietChange = useCallback(
    (quiet: NotificationSettingsUpdate["quiet"]) => {
      setSavedNotice(false);
      setDraft((previous) => applyQuietUpdate(previous ?? serverSnapshot, quiet));
    },
    [serverSnapshot],
  );

  const clearDraft = useCallback(() => {
    setDraft(null);
    setSavedNotice(false);
  }, []);

  return { settingsQuery, saveMutation, current, savedNotice, setSavedNotice, clearDraft, handleToggle, handleQuietChange };
}

function TelegramLinkBanner({ url }: { readonly url: string }) {
  return (
    <div className="rounded-md border bg-muted/30 p-3 text-sm">
      <p>Mở liên kết dưới đây trong vòng 10 phút để hoàn tất kết nối Telegram:</p>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1 inline-block break-all font-medium text-primary underline"
      >
        {url}
      </a>
    </div>
  );
}

function useTelegramChannel(onChanged: () => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [linkUrl, setLinkUrl] = useState<string | null>(null);

  const linkMutation = useMutation({
    mutationFn: async () => telegramLinkResponseSchema.parse(await api.send("POST", TELEGRAM_LINK_PATH)),
    onSuccess: (data) => {
      setLinkUrl(data.url);
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: async () => {
      await api.send("DELETE", TELEGRAM_CHANNEL_PATH);
    },
    onSuccess: () => {
      setLinkUrl(null);
      onChanged();
      // fire-and-forget: refresh settings cache after unlinking Telegram
      void queryClient.invalidateQueries({ queryKey: SETTINGS_QUERY_KEY });
    },
  });

  const onConnect = useCallback(() => {
    linkMutation.mutate();
  }, [linkMutation]);

  const onDisconnect = useCallback(() => {
    unlinkMutation.mutate();
  }, [unlinkMutation]);

  const error = linkMutation.error ?? unlinkMutation.error;
  const actions: ChannelHeaderActions = useMemo(
    () => ({
      onConnect,
      onDisconnect,
      busy: linkMutation.isPending || unlinkMutation.isPending,
    }),
    [onConnect, onDisconnect, linkMutation.isPending, unlinkMutation.isPending],
  );

  return { linkUrl, error, actions };
}

function usePushHeaderActions(onChanged: () => void) {
  const { supported, connecting, error, connectPush, disconnectPush } = useWebPush(onChanged);

  const onConnect = useCallback(() => {
    // fire-and-forget: errors are captured in useWebPush state
    void connectPush();
  }, [connectPush]);

  const onDisconnect = useCallback(() => {
    // fire-and-forget: errors are captured in useWebPush state
    void disconnectPush();
  }, [disconnectPush]);

  const actions: ChannelHeaderActions = useMemo(
    () => ({
      onConnect,
      onDisconnect,
      busy: connecting,
      canConnect: supported,
    }),
    [onConnect, onDisconnect, connecting, supported],
  );

  return { error, actions };
}

function ChannelFeedback({
  linkUrl,
  telegramConnected,
  telegramError,
  pushError,
}: {
  readonly linkUrl: string | null;
  readonly telegramConnected: boolean;
  readonly telegramError: unknown;
  readonly pushError: unknown;
}) {
  return (
    <>
      {linkUrl !== null && !telegramConnected && <TelegramLinkBanner url={linkUrl} />}
      {telegramError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(telegramError)}
        </p>
      )}
      {pushError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {pushError instanceof PushError ? pushError.message : messageForError(pushError)}
        </p>
      )}
    </>
  );
}

interface SettingsFormProperties {
  readonly data: NotificationSettingsData;
  readonly current: NotificationSettingsUpdate;
  readonly onSubmit: (event: FormEvent) => void;
  readonly onToggle: (category: NotificationCategory, channel: NotificationChannel) => void;
  readonly onQuietChange: (quiet: NotificationSettingsUpdate["quiet"]) => void;
  readonly telegram: ReturnType<typeof useTelegramChannel>;
  readonly push: ReturnType<typeof usePushHeaderActions>;
  readonly saving: boolean;
  readonly saveError: unknown;
  readonly savedNotice: boolean;
}

function NotificationSettingsForm({
  data,
  current,
  onSubmit,
  onToggle,
  onQuietChange,
  telegram,
  push,
  saving,
  saveError,
  savedNotice,
}: SettingsFormProperties) {
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <PreferencesTable
        channels={data.channels}
        preferences={current.preferences}
        onToggle={onToggle}
        telegram={telegram.actions}
        push={push.actions}
      />
      <ChannelFeedback
        linkUrl={telegram.linkUrl}
        telegramConnected={data.channels.telegram.connected}
        telegramError={telegram.error}
        pushError={push.error}
      />
      <QuietHoursSection quiet={current.quiet} onChange={onQuietChange} />
      {saveError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(saveError)}
        </p>
      )}
      {savedNotice && <p className="text-sm">Đã lưu cài đặt thông báo.</p>}
      <Button type="submit" disabled={saving}>
        Lưu cài đặt thông báo
      </Button>
    </form>
  );
}

export function NotificationSettings() {
  const state = useNotificationSettingsState();
  const telegram = useTelegramChannel(state.clearDraft);
  const push = usePushHeaderActions(state.clearDraft);

  const handleSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      if (!state.current) return;
      state.setSavedNotice(false);
      state.saveMutation.mutate(state.current);
    },
    [state],
  );

  return (
    <section aria-label="Cài đặt thông báo" className="space-y-4">
      <h2 className="text-lg font-medium">Cài đặt thông báo</h2>
      {state.settingsQuery.isLoading && (
        <p className="text-sm text-muted-foreground">Đang tải cài đặt thông báo...</p>
      )}
      {state.settingsQuery.isError && (
        <p role="alert" className="text-sm text-destructive">
          {messageForError(state.settingsQuery.error)}
        </p>
      )}
      {state.settingsQuery.data && state.current && (
        <NotificationSettingsForm
          data={state.settingsQuery.data}
          current={state.current}
          onSubmit={handleSubmit}
          onToggle={state.handleToggle}
          onQuietChange={state.handleQuietChange}
          telegram={telegram}
          push={push}
          saving={state.saveMutation.isPending}
          saveError={state.saveMutation.error}
          savedNotice={state.savedNotice}
        />
      )}
    </section>
  );
}
