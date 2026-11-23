import { defineConfig } from "eslint/config";
import base from "@gemtrade/eslint-config/base";

export default defineConfig([...base, { ignores: ["generated/**"] }]);
