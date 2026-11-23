import { defineConfig, globalIgnores } from "eslint/config";
import react from "@gemtrade/eslint-config/react";

// src/components/ui is vendored shadcn output; it is regenerated, not hand-edited.
export default defineConfig([
  globalIgnores(["dist", "src/components/ui"]),
  ...react,
  { settings: { react: { version: "19" } } },
]);
