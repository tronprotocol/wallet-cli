#!/usr/bin/env node
// Writes ^<major>.<minor>.0 of this SDK package into a plugin's package.json as
// walletCli.plugin.sdkVersion: the plugin works with this SDK minor and every later one of its major.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const [major, minor] = version.split(".");
const sdkVersion = `^${major}.${minor}.0`;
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
