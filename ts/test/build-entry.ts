import { execFileSync } from "node:child_process";
import { ensurePluginSdk } from "./plugins/qaprobe.js";

// Build once so golden tests cannot use stale output.
export default function setup(): void {
  // Before the workers start: two workers that build plugin-sdk/dist at once remove each other's output.
  ensurePluginSdk();
  // Package verification supplies its own installed artifact.
  if (process.env.WALLET_CLI_TEST_ENTRY) return;
  execFileSync("npx", ["tsup"], { cwd: process.cwd(), stdio: "inherit", timeout: 120_000 });
}
