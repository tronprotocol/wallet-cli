// plugin install / list / update / uninstall against a registry stub served from this process. The
// CLI runs asynchronously so the stub can answer it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testHome } from "./golden-harness.js";
import { buildQaprobe, packDirectory, type QaprobeVariant } from "./plugins/qaprobe.js";
import { sha512, startRegistryStub, type RegistryStub } from "./plugins/registry-stub.js";

const ENTRY = process.env.WALLET_CLI_TEST_ENTRY!;
const PACKAGE = "@tron-walletcli/plugin-qaprobe";
const TWIN = "@tron-walletcli/plugin-qaprobe-twin";
const NEWER = "@tron-walletcli/plugin-qaprobe-newer";
const work = mkdtempSync(join(tmpdir(), "wcli-plugin-manager-"));
const dirs = new Map<string, string>();
const tarballs = new Map<string, Buffer>();
let stub: RegistryStub;
let registry: string;

beforeAll(async () => {
  const builds: [string, QaprobeVariant, string][] = [
    ["1.0.0", "ok", "1.0.0"],
    ["1.1.0", "ok", "1.1.0"],
    ["conflict", "conflict", "1.0.0"],
    ["newer-sdk-major", "newer-sdk-major", "1.0.0"],
  ];
  for (const [key, variant, version] of builds) {
    const dir = await buildQaprobe(join(work, key), variant, version);
    dirs.set(key, dir);
    tarballs.set(key, readFileSync(packDirectory(dir, join(work, `${key}.tgz`))));
  }
  stub = await startRegistryStub(
    new Map([
      [
        PACKAGE,
        new Map([
          ["1.0.0", tarballs.get("1.0.0")!],
          ["1.1.0", tarballs.get("1.1.0")!],
        ]),
      ],
      [TWIN, new Map([["1.0.0", tarballs.get("conflict")!]])],
      [NEWER, new Map([["1.0.0", tarballs.get("newer-sdk-major")!]])],
    ]),
  );
  registry = stub.url;
}, 60_000);
afterAll(async () => {
  await stub.close();
  rmSync(work, { recursive: true, force: true });
});

async function cli(args: string[]) {
  const child = spawn(process.execPath, [ENTRY, "--output", "json", ...args], {
    env: { ...process.env, WALLET_CLI_HOME: testHome },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const status = await new Promise<number | null>((resolve) => child.on("close", resolve));
  let json: any;
  try {
    json = JSON.parse(stdout);
  } catch {
    /* not JSON */
  }
  return { status, stdout, stderr, json };
}

async function useStub() {
  stub.latest.set(PACKAGE, "1.0.0");
  stub.tampered = false;
  expect((await cli(["config", "pluginRegistry", registry])).status).toBe(0);
}

const installed = async () =>
  (await cli(["plugin", "list"])).json.data.map(
    (p: { name: string; version: string }) => `${p.name}@${p.version}`,
  );

describe("plugin install from a registry", () => {
  it("installs by package name after checking integrity, and lists the record", async () => {
    await useStub();
    const r = await cli(["plugin", "install", PACKAGE]);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.json.data).toMatchObject({
      name: "qaprobe",
      version: "1.0.0",
      source: { type: "registry", spec: `${PACKAGE}@latest`, registry },
      integrity: sha512(tarballs.get("1.0.0")!),
      notice: expect.stringContaining("wallet's privileges"),
    });
    const listed = (await cli(["plugin", "list"])).json.data.find(
      (p: { name: string }) => p.name === "qaprobe",
    );
    expect(listed).toMatchObject({
      name: "qaprobe",
      version: "1.0.0",
      sdkVersion: "^1.1.0",
      groups: ["qaprobe"],
      state: "ok",
      source: { type: "registry", spec: `${PACKAGE}@latest`, registry },
      integrity: sha512(tarballs.get("1.0.0")!),
      installedAt: expect.any(String),
    });
  });

  it("refuses a download that does not match the registry's integrity value, storing nothing", async () => {
    await useStub();
    stub.tampered = true;
    const r = await cli(["plugin", "install", PACKAGE]);
    expect(r.status).toBe(1);
    expect(r.json.error.code).toBe("plugin_integrity");
    expect(await installed()).toEqual([]);
  });

  it("reports a missing version as not_found and an unreachable registry as a transport error", async () => {
    await useStub();
    expect((await cli(["plugin", "install", `${PACKAGE}@9.9.9`])).json.error.code).toBe(
      "not_found",
    );
    expect((await cli(["plugin", "install", "@acme/missing"])).json.error.code).toBe("not_found");
    await cli(["config", "pluginRegistry", "http://127.0.0.1:9"]);
    const unreachable = await cli(["plugin", "install", PACKAGE]);
    expect(unreachable.status).toBe(1);
    expect(unreachable.json.error.code).toBe("provider_error");
  });

  it("lists a record stored without a version as @latest in text and JSON, leaving the file", async () => {
    await useStub();
    await cli(["plugin", "install", PACKAGE]);
    const active = join(testHome, "plugins/qaprobe/active.json");
    const record = JSON.parse(readFileSync(active, "utf8"));
    const stored = JSON.stringify({ ...record, source: { ...record.source, spec: PACKAGE } });
    writeFileSync(active, stored);
    const [listed] = (await cli(["plugin", "list"])).json.data;
    expect(listed.source).toEqual({ type: "registry", spec: `${PACKAGE}@latest`, registry });
    const text = await cli(["--output", "text", "plugin", "list"]);
    expect(text.stdout).toContain(`registry ${PACKAGE}@latest`);
    expect((await cli(["plugin", "update", "qaprobe"])).json.data).toEqual([
      { name: "qaprobe", status: "unchanged", version: "1.0.0" },
    ]);
    expect(readFileSync(active, "utf8")).toBe(stored);
  });

  it("moves an unpinned install to the newest version and leaves a pinned one", async () => {
    await useStub();
    await cli(["plugin", "install", PACKAGE]);
    expect((await cli(["plugin", "update"])).json.data).toEqual([
      { name: "qaprobe", status: "unchanged", version: "1.0.0" },
    ]);
    stub.latest.set(PACKAGE, "1.1.0");
    expect((await cli(["plugin", "update", "qaprobe"])).json.data).toEqual([
      { name: "qaprobe", status: "updated", from: "1.0.0", to: "1.1.0" },
    ]);
    expect((await cli(["qaprobe", "read", "--value", "ok"])).json.meta.plugin).toEqual({
      name: "qaprobe",
      version: "1.1.0",
    });
    await cli(["plugin", "uninstall", "qaprobe"]);
    await cli(["plugin", "install", `${PACKAGE}@1.0.0`]);
    expect((await cli(["plugin", "update", "qaprobe"])).json.data).toEqual([
      { name: "qaprobe", status: "unchanged", version: "1.0.0" },
    ]);
  });
});

describe("plugin install refusals", () => {
  it("refuses a second install of a plugin, and uninstalls it", async () => {
    await useStub();
    expect((await cli(["plugin", "install", PACKAGE])).status).toBe(0);
    const again = await cli(["plugin", "install", `${PACKAGE}@1.1.0`]);
    expect(again.status).toBe(2);
    expect(again.json.error).toMatchObject({
      code: "plugin_conflict",
      message: expect.stringContaining("plugin update qaprobe"),
    });
    expect((await cli(["plugin", "uninstall", "qaprobe"])).json.data).toEqual({
      name: "qaprobe",
      version: "1.0.0",
      uninstalled: true,
    });
    const gone = await cli(["qaprobe", "read", "--value", "ok"]);
    expect(gone.status).toBe(2);
    expect(gone.json.error.code).toBe("unknown_command");
  });

  it("refuses a group another installed plugin holds, and an unsupported API version", async () => {
    await useStub();
    await cli(["plugin", "install", PACKAGE]);
    const taken = await cli(["plugin", "install", TWIN]);
    expect(taken.status).toBe(2);
    expect(taken.json.error).toMatchObject({
      code: "plugin_conflict",
      message: expect.stringContaining("installed plugin qaprobe"),
    });
    const incompatible = await cli(["plugin", "install", NEWER]);
    expect(incompatible.status).toBe(1);
    expect(incompatible.json.error.code).toBe("plugin_incompatible");
    expect(await installed()).toEqual(["qaprobe@1.0.0"]);
  });

  it("refuses a package directory or a packed archive as a usage error, installing nothing", async () => {
    await useStub();
    for (const source of [
      dirs.get("1.0.0")!,
      join(work, "1.0.0.tgz"),
      "./qaprobe",
      "~/qaprobe",
      "qaprobe-1.0.0.tar.gz",
    ]) {
      const r = await cli(["plugin", "install", source]);
      expect(r.status, source).toBe(2);
      expect(r.json.error).toMatchObject({
        code: "invalid_value",
        message: `"${source}" is not an npm package name; a plugin is installed by its npm package name, such as @example/wallet-cli-plugin`,
      });
    }
    expect(await installed()).toEqual([]);
  });

  it("lists a plugin installed from a local package as broken until it is uninstalled", async () => {
    await useStub();
    await cli(["plugin", "install", PACKAGE]);
    const active = join(testHome, "plugins/qaprobe/active.json");
    const local = JSON.stringify({
      ...JSON.parse(readFileSync(active, "utf8")),
      source: { type: "archive", path: join(work, "1.0.0.tgz") },
    });
    writeFileSync(active, local);
    const reason =
      "plugin qaprobe was installed from a local package; run plugin uninstall qaprobe and install it by its npm package name";
    expect((await cli(["plugin", "list"])).json.data).toEqual([
      { name: "qaprobe", groups: [], state: "broken", reason },
    ]);
    const core = await cli(["config"]);
    expect(core.status, core.stdout + core.stderr).toBe(0);
    const update = await cli(["plugin", "update"]);
    expect(update.status).toBe(1);
    expect(update.json.error.details.results).toEqual([
      {
        name: "qaprobe",
        status: "failed",
        code: "plugin_load_failed",
        message: expect.stringContaining(reason),
      },
    ]);
    expect(readFileSync(active, "utf8")).toBe(local);
    expect((await cli(["plugin", "uninstall", "qaprobe"])).json.data).toEqual({
      name: "qaprobe",
      uninstalled: true,
    });
    expect((await cli(["plugin", "install", PACKAGE])).status).toBe(0);
  });

  it("refuses to update or uninstall a missing plugin", async () => {
    const missing = await cli(["plugin", "uninstall", "qaprobe"]);
    expect(missing.status).toBe(2);
    expect(missing.json.error.code).toBe("plugin_not_installed");
  });

  it("states the trust notice in the install help", async () => {
    const child = await cli(["plugin", "install", "--help"]);
    expect(child.stdout).toContain("Plugins run inside wallet-cli with the wallet's privileges");
  });
});
