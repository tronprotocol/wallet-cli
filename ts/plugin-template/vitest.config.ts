import { defaultServerConditions } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Only tests resolve @tron-walletcli/plugin-sdk/testing; the production build refuses it.
  ssr: { resolve: { conditions: ["wallet-cli-testing", ...defaultServerConditions] } },
  test: { setupFiles: ["test/setup.ts"] },
});
