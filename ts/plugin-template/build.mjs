import { execFileSync } from "node:child_process";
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
execFileSync("npx", ["wallet-cli-plugin-stamp", "package.json"], { stdio: "inherit" });
