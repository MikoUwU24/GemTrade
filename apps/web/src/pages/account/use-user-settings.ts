import { userSettingsSchema, type UserSettings } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

export const USER_SETTINGS_QUERY_KEY = ["user-settings"] as const;
export const USER_SETTINGS_PATH = "/me/settings";

export function useUserSettings(enabled = true) {
  const api = useApi();
  return useQuery<UserSettings>({
    queryKey: USER_SETTINGS_QUERY_KEY,
    queryFn: async () => userSettingsSchema.parse(await api.send("GET", USER_SETTINGS_PATH)),
    enabled,
  });
}
