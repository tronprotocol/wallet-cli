import { execFileSync } from "node:child_process";
import { execPath } from "node:process";
import { build } from "esbuild";

// The testing entry inlines a second copy of the wallet-cli core; a plugin bundle must not include it.
const noTestingEntry = {
  name: "no-plugin-sdk-testing",
  setup(build) {
    build.onResolve({ filter: /^@tron-walletcli\/plugin-sdk\/testing(\/.*)?$/ }, (args) => ({
      errors: [
        {
          text: `${args.importer} imports @tron-walletcli/plugin-sdk/testing, which is for tests only`,
        },
      ],
    }));
  },
};

await build({
  entryPoints: ["index.ts"],
  outfile: "dist/index.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  // wallet-cli answers these imports with its own objects at run time.
  external: ["domain", "application", "cli", "http"].map((e) => `@tron-walletcli/plugin-sdk/${e}`),
  plugins: [noTestingEntry],
});
// The installed SDK's stamp, never one npx would fetch from the registry.
const stamp = "node_modules/@tron-walletcli/plugin-sdk/bin/stamp.mjs";
execFileSync(execPath, [stamp, "package.json"], { stdio: "inherit" });
