import {
  savedScreenListSchema,
  savedScreenSchema,
  screenerFieldInfoSchema,
  screenQuerySchema,
  screenResultSchema,
  type SavedScreen,
  type SavedScreenWrite,
  type ScreenerFieldInfo,
  type ScreenerPreset,
  type ScreenQuery,
  type ScreenResult,
} from "@gemtrade/contracts";
import { z } from "zod";
import type { ApiClient, DownloadResult } from "../../api/client";

const fieldsResponseSchema = z.object({
  fields: z.array(screenerFieldInfoSchema),
});

const presetSchema = z.strictObject({
  id: z.enum(["value", "growth", "momentum"]),
  name: z.string(),
  query: screenQuerySchema,
});

const presetsResponseSchema = z.object({
  presets: z.array(presetSchema),
});

export interface ScreenerApi {
  getFields(): Promise<readonly ScreenerFieldInfo[]>;
  getPresets(): Promise<readonly ScreenerPreset[]>;
  runScreen(query: ScreenQuery): Promise<ScreenResult>;
  exportCsv(query: ScreenQuery): Promise<DownloadResult>;
  listSavedScreens(): Promise<readonly SavedScreen[]>;
  createSavedScreen(write: SavedScreenWrite): Promise<SavedScreen>;
  updateSavedScreen(id: string, write: SavedScreenWrite): Promise<SavedScreen>;
  deleteSavedScreen(id: string): Promise<void>;
}

const SAVED_PATH = "/screener/saved";
const EXPORT_PATH = "/screener/export.csv";

export function createScreenerApi(client: ApiClient): ScreenerApi {
  return {
    getFields: async () => fieldsResponseSchema.parse(await client.send("GET", "/screener/fields")).fields,
    getPresets: async () => presetsResponseSchema.parse(await client.send("GET", "/screener/presets")).presets,
    runScreen: async (query) => screenResultSchema.parse(await client.send("POST", "/screener/run", { body: query })),
    exportCsv: async (query) => {
      if (!client.sendBlob) throw new Error("CSV export requires ApiClient.sendBlob");
      return client.sendBlob("POST", EXPORT_PATH, { body: query });
    },
    listSavedScreens: async () => savedScreenListSchema.parse(await client.send("GET", SAVED_PATH)).screens,
    createSavedScreen: async (write) =>
      savedScreenSchema.parse(await client.send("POST", SAVED_PATH, { body: write })),
    updateSavedScreen: async (id, write) =>
      savedScreenSchema.parse(await client.send("PUT", `${SAVED_PATH}/${encodeURIComponent(id)}`, { body: write })),
    deleteSavedScreen: async (id) => {
      await client.send("DELETE", `${SAVED_PATH}/${encodeURIComponent(id)}`);
    },
  };
}
