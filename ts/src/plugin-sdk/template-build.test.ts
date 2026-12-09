import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const TS = join(import.meta.dirname, "../..");
const dir = mkdtempSync(join(tmpdir(), "wallet-cli-template-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function write(path: string, text: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
}

describe("the plugin template build", () => {
  it("bundles a CommonJS dependency that requires a Node built-in, and keeps SDK imports external", () => {
    copyFileSync(join(TS, "plugin-template/build.mjs"), join(dir, "build.mjs"));
    write("package.json", JSON.stringify({ type: "module", walletCli: { plugin: {} } }));
    mkdirSync(join(dir, "node_modules"));
    symlinkSync(join(TS, "node_modules/esbuild"), join(dir, "node_modules/esbuild"), "dir");
    const sdk = "node_modules/@tron-walletcli/plugin-sdk";
    write(
      `${sdk}/package.json`,
      JSON.stringify({ version: "1.0.0", exports: { "./cli": "./cli.mjs" } }),
    );
    write(`${sdk}/cli.mjs`, "export const name = 'host cli';\n");
    write(`${sdk}/bin/stamp.mjs`, readFileSync(join(TS, "plugin-sdk/bin/stamp.mjs"), "utf8"));
    write("node_modules/cjs-dep/package.json", JSON.stringify({ main: "index.js" }));
    write("node_modules/cjs-dep/index.js", 'module.exports = typeof require("fs").readFileSync;\n');
    write(
      "index.ts",
      'import kind from "cjs-dep";\nimport { name } from "@tron-walletcli/plugin-sdk/cli";\n' +
        "export const loaded = `${kind} ${name}`;\n",
    );

    execFileSync(process.execPath, ["build.mjs"], { cwd: dir, stdio: "pipe" });

    const bundle = join(dir, "dist/index.mjs");
    expect(readFileSync(bundle, "utf8")).toContain('from "@tron-walletcli/plugin-sdk/cli"');
    // A separate Node process: the test runner's own loader would supply `require`.
    const loaded = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `console.log((await import(${JSON.stringify(pathToFileURL(bundle).href)})).loaded)`,
      ],
      { encoding: "utf8" },
    );
    expect(loaded.trim()).toBe("function host cli");
  });
});
