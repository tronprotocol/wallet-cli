#!/usr/bin/env node
// Writes the version of this SDK package into a plugin's package.json as walletCli.plugin.sdkVersion.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const { version: sdkVersion } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
const path = resolve(process.argv[2] ?? "package.json");
const pkg = JSON.parse(readFileSync(path, "utf8"));
const plugin = pkg.walletCli?.plugin;
if (typeof plugin !== "object" || plugin === null || Array.isArray(plugin)) {
  console.error(`${path} has no walletCli.plugin object to stamp`);
  process.exit(1);
}
plugin.sdkVersion = sdkVersion;
writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`${path}: plugin SDK ${sdkVersion}`);
