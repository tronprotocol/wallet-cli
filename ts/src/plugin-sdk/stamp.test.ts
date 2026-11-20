import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const STAMP = join(import.meta.dirname, "../../plugin-sdk/bin/stamp.mjs");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Runs a copy of the stamp tool inside an SDK package of the given version.
function stamp(sdkVersion: string): string {
  const dir = mkdtempSync(join(tmpdir(), "wallet-cli-stamp-"));
  dirs.push(dir);
  mkdirSync(join(dir, "sdk/bin"), { recursive: true });
  copyFileSync(STAMP, join(dir, "sdk/bin/stamp.mjs"));
  writeFileSync(join(dir, "sdk/package.json"), JSON.stringify({ version: sdkVersion }));
  const manifest = join(dir, "package.json");
  writeFileSync(manifest, JSON.stringify({ walletCli: { plugin: { name: "demo" } } }));
  execFileSync(process.execPath, [join(dir, "sdk/bin/stamp.mjs"), manifest], { stdio: "ignore" });
  return JSON.parse(readFileSync(manifest, "utf8")).walletCli.plugin.sdkVersion;
}

describe("the plugin SDK stamp tool", () => {
  it.each([
    ["1.1.0", "^1.1.0"],
    ["1.1.4", "^1.1.0"],
    ["2.3.4", "^2.3.0"],
  ])("writes the range of SDK %s as %s", (sdkVersion, range) => {
    expect(stamp(sdkVersion)).toBe(range);
  });
});
