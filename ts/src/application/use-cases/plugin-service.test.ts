import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeSync,
  fsyncSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilePluginStore, type StoreFileOps } from "../../adapters/outbound/plugins/store.js";
import { AtomicFileStore } from "../../adapters/outbound/persistence/fs/index.js";
import type { PluginPackage, PluginSource } from "../ports/plugin-source.js";
import type { InstalledPlugin } from "../ports/plugin-store.js";
import type { ExecutionDeadline } from "../contracts/deadline.js";
import { formatRegistrySpec, PLUGIN_SDK_VERSION } from "../../domain/plugins/index.js";
import { PLUGIN_TRUST_NOTICE, PluginService } from "./plugin-service.js";
import { TransportError } from "../../domain/errors/index.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wcli-plugin-service-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const R = "https://r";

const DEADLINE: ExecutionDeadline = {
  signal: new AbortController().signal,
  remainingMs: () => Infinity,
  expired: () => false,
  assertActive: () => {},
};

interface Spec {
  name?: string;
  version?: string;
  groups?: string[];
  sdkVersion?: string;
  entry?: string | null;
  summary?: string;
  families?: string[];
  credentials?: { key: string; summary: string }[];
}

// The fake registry replaces the source with the spec it was asked for.
function pkg(spec: Spec = {}): PluginPackage {
  const entry =
    spec.entry === undefined
      ? `export default ${JSON.stringify(spec.version ?? "1.0.0")};`
      : spec.entry;
  return {
    packageJson: {
      name: "pkg",
      version: spec.version ?? "1.0.0",
      walletCli: {
        plugin: {
          name: spec.name ?? "demo",
          sdkVersion: spec.sdkVersion ?? PLUGIN_SDK_VERSION,
          entry: "dist/index.mjs",
          groups: (spec.groups ?? ["demo"]).map((name) => ({
            name,
            summary: spec.summary ?? "S",
            families: spec.families ?? [],
          })),
          ...(spec.credentials === undefined ? {} : { credentials: spec.credentials }),
        },
      },
    },
    file: (path) => (path === "dist/index.mjs" && entry !== null ? Buffer.from(entry) : undefined),
    integrity: "sha512-test",
    source: { type: "registry", spec: "", registry: "" },
  };
}

// The store's real file calls; a call for which `fail` returns true throws instead.
function storeOps(fail: (op: string) => boolean): StoreFileOps {
  const guard = (op: string) => {
    if (fail(op)) throw new Error(`injected ${op} failure`);
  };
  return {
    open: (path, flags) => openSync(path, flags),
    fsync: (path) => {
      guard("fsync");
      const fd = openSync(path, "r");
      fsyncSync(fd);
      closeSync(fd);
    },
    rename: (from, to) => {
      guard("rename");
      renameSync(from, to);
    },
    unlink: (path) => {
      guard("unlink");
      unlinkSync(path);
    },
  };
}

// Fails the first fsync after the named call, once `armed` is set.
function failAfter(call: string) {
  const state = { armed: false, passed: false };
  const fail = (op: string) => {
    if (!state.armed) return false;
    if (op === call) state.passed = true;
    else if (state.passed && op === "fsync") {
      state.armed = false;
      return true;
    }
    return false;
  };
  return { state, ops: storeOps(fail) };
}

function setup(
  packages: Record<string, () => PluginPackage | Promise<PluginPackage>>,
  options: { ops?: StoreFileOps; storedCredentials?: string[] } = {},
) {
  const source: PluginSource = {
    fromRegistry: vi.fn(async (registry, spec) => ({
      ...(await packages[spec.name]!()),
      source: { type: "registry" as const, spec: formatRegistrySpec(spec), registry },
    })),
  };
  const store = new FilePluginStore(home, new AtomicFileStore(), options.ops);
  const service = new PluginService(
    store,
    source,
    {
      reservedWords: new Set(["tx", "plugin", "tron"]),
      loadState: () => undefined,
      storedCredentials: options.storedCredentials ?? [],
    },
    () => Date.UTC(2026, 10, 17),
  );
  return { service, source, store };
}

describe("PluginService.install", () => {
  it("stores the package and returns the trust notice", async () => {
    const { service } = setup({ p: () => pkg() });
    const result = await service.install("p", R, DEADLINE);
    expect(result).toMatchObject({
      name: "demo",
      version: "1.0.0",
      groups: ["demo"],
      notice: PLUGIN_TRUST_NOTICE,
    });
    expect(service.list().map((e) => [e.name, e.state])).toEqual([["demo", "ok"]]);
  });

  it.each([
    [
      "an installed name",
      { name: "demo", groups: ["other"] },
      "plugin_conflict",
      "plugin update demo",
    ],
    ["a reserved group", { name: "x", groups: ["tx"] }, "plugin_conflict", '"tx"'],
    [
      "a range above this wallet-cli's SDK",
      { name: "x", groups: ["y"], sdkVersion: "^1.2.0" },
      "plugin_incompatible",
      "plugin SDK ^1.2.0",
    ],
    [
      "a range of another SDK major",
      { name: "x", groups: ["y"], sdkVersion: "^2.0.0" },
      "plugin_incompatible",
      "plugin SDK ^2.0.0",
    ],
    ["a missing entry", { name: "x", groups: ["y"], entry: null }, "plugin_invalid", "entry file"],
  ])("refuses %s", async (_label, spec, code, text) => {
    const { service } = setup({ p: () => pkg(), q: () => pkg(spec as Spec) });
    await service.install("p", R, DEADLINE);
    await expect(service.install("q", R, DEADLINE)).rejects.toMatchObject({
      code,
      message: expect.stringContaining(text),
    });
    expect(service.list().map((e) => e.name)).toEqual(["demo"]);
  });

  it.each(["./my-plugin", "~/my-plugin", "/abs/my-plugin", "my-plugin-1.0.0.tgz", "x.tar.gz"])(
    "refuses the local source %s before it fetches anything",
    async (text) => {
      const { service, source } = setup({});
      await expect(service.install(text, R, DEADLINE)).rejects.toMatchObject({
        code: "invalid_value",
        message: expect.stringContaining("installed by its npm package name"),
      });
      expect(source.fromRegistry).not.toHaveBeenCalled();
      expect(service.list()).toEqual([]);
    },
  );

  it.each([
    ["p", "p@latest"],
    ["p@latest", "p@latest"],
    ["p@beta", "p@beta"],
    ["p@1.0.0", "p@1.0.0"],
  ])("records %s as %s and lists it so", async (text, recorded) => {
    const { service } = setup({ p: () => pkg() });
    const result = await service.install(text, R, DEADLINE);
    expect(result.source).toEqual({ type: "registry", spec: recorded, registry: R });
    expect(service.list()[0]?.source).toEqual({ type: "registry", spec: recorded, registry: R });
  });

  it("lets only one of two concurrent installs claim a group", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { service } = setup({
      first: async () => {
        await gate;
        return pkg({ name: "first", groups: ["shared"] });
      },
      second: async () => {
        await gate;
        return pkg({ name: "second", groups: ["shared"] });
      },
    });
    const first = service.install("first", R, DEADLINE);
    const second = service.install("second", R, DEADLINE);
    release();
    const results = await Promise.allSettled([first, second]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({
      code: "plugin_conflict",
      message: expect.stringContaining("installed plugin first"),
    });
  });
});

describe("PluginService registry rule", () => {
  it.each(["http://10.0.0.5:4873", "http://registry.example.com", "not a url"])(
    "refuses to install from %s before fetching anything",
    async (registry) => {
      const { service, source } = setup({ p: () => pkg() });
      await expect(service.install("p", registry, DEADLINE)).rejects.toMatchObject({
        code: "invalid_value",
        message: expect.stringMatching(
          /^pluginRegistry is .*wallet-cli config pluginRegistry <url>$/,
        ),
      });
      expect(source.fromRegistry).not.toHaveBeenCalled();
    },
  );

  it("refuses to update from a recorded registry that breaks the rule", async () => {
    const { service, source } = setup({ p: () => pkg() });
    vi.mocked(source.fromRegistry).mockImplementationOnce(async (_registry, spec) => ({
      ...pkg(),
      source: {
        type: "registry",
        spec: formatRegistrySpec(spec),
        registry: "http://10.0.0.5:4873",
      },
    }));
    await service.install("p", R, DEADLINE);
    vi.mocked(source.fromRegistry).mockClear();

    await expect(service.update("demo", DEADLINE)).rejects.toMatchObject({
      code: "invalid_value",
      details: { results: [{ name: "demo", status: "failed", code: "invalid_value" }] },
    });
    expect(source.fromRegistry).not.toHaveBeenCalled();
  });

  it("keeps a plugin pinned to an exact version unchanged whatever its recorded registry", async () => {
    const { service, source } = setup({ p: () => pkg() });
    vi.mocked(source.fromRegistry).mockImplementationOnce(async (_registry, spec) => ({
      ...pkg(),
      source: {
        type: "registry",
        spec: formatRegistrySpec(spec),
        registry: "http://10.0.0.5:4873",
      },
    }));
    await service.install("p@1.0.0", R, DEADLINE);
    vi.mocked(source.fromRegistry).mockClear();

    expect(await service.update("demo", DEADLINE)).toEqual([
      { name: "demo", status: "unchanged", version: "1.0.0" },
    ]);
    expect(source.fromRegistry).not.toHaveBeenCalled();
  });
});

describe("PluginService.update and uninstall", () => {
  it("updates from the recorded source and reports unchanged when nothing changed", async () => {
    let version = "1.0.0";
    const { service } = setup({ p: () => pkg({ version }) });
    await service.install("p", R, DEADLINE);
    expect(await service.update("demo", DEADLINE)).toEqual([
      { name: "demo", status: "unchanged", version: "1.0.0" },
    ]);
    version = "1.1.0";
    expect(await service.update(undefined, DEADLINE)).toEqual([
      { name: "demo", status: "updated", from: "1.0.0", to: "1.1.0" },
    ]);
  });

  it.each<[string, Spec, (p: InstalledPlugin) => unknown, unknown]>([
    ["a group summary", { summary: "New help" }, (p) => p.groups[0]!.summary, "New help"],
    ["the families", { families: ["tron"] }, (p) => p.groups[0]!.families, ["tron"]],
    [
      "the credentials",
      { credentials: [{ key: "demoKey", summary: "Demo key" }] },
      (p) => p.credentials,
      [{ key: "demoKey", summary: "Demo key" }],
    ],
    ["the SDK range", { sdkVersion: "^1.0.0" }, (p) => p.sdkVersion, "^1.0.0"],
    [
      "the SDK range to a padded one",
      { sdkVersion: " >=1.0.0   <2 " },
      (p) => p.sdkVersion,
      " >=1.0.0   <2 ",
    ],
  ])(
    "publishes a change of %s with the same entry and version",
    async (_label, change, read, expected) => {
      let spec: Spec = {};
      const { service, store } = setup({ p: () => pkg(spec) });
      await service.install("p", R, DEADLINE);
      spec = change;
      expect(await service.update("demo", DEADLINE)).toEqual([
        { name: "demo", status: "updated", from: "1.0.0", to: "1.0.0" },
      ]);
      const [stored] = store.list();
      expect(stored?.state === "installed" && read(stored.plugin)).toEqual(expected);
      expect(await service.update("demo", DEADLINE)).toEqual([
        { name: "demo", status: "unchanged", version: "1.0.0" },
      ]);
    },
  );

  it("moves a plugin installed without a version, as the latest dist-tag", async () => {
    let version = "1.0.0";
    const { service, source } = setup({ p: () => pkg({ version }) });
    await service.install("p", R, DEADLINE);
    version = "1.1.0";
    expect(await service.update("demo", DEADLINE)).toEqual([
      { name: "demo", status: "updated", from: "1.0.0", to: "1.1.0" },
    ]);
    expect(vi.mocked(source.fromRegistry).mock.calls.map(([, spec]) => spec)).toEqual([
      { name: "p", version: "latest" },
      { name: "p", version: "latest" },
    ]);
    expect(service.list()[0]?.source?.spec).toBe("p@latest");
  });

  it("reads a record whose spec has no version as name@latest, without rewriting it", async () => {
    let version = "1.0.0";
    const { service, source } = setup({ p: () => pkg({ version }) });
    await service.install("p", R, DEADLINE);
    const path = join(home, "plugins/demo/active.json");
    const active = JSON.parse(readFileSync(path, "utf8"));
    const stored = JSON.stringify({ ...active, source: { ...active.source, spec: "p" } });
    writeFileSync(path, stored);
    const versions = () => readdirSync(join(home, "plugins/demo/versions"));
    const before = versions();
    expect(service.list()[0]).toMatchObject({ state: "ok", source: { spec: "p@latest" } });
    expect(await service.update("demo", DEADLINE)).toEqual([
      { name: "demo", status: "unchanged", version: "1.0.0" },
    ]);
    expect(readFileSync(path, "utf8")).toBe(stored);
    expect(versions()).toEqual(before);
    version = "1.1.0";
    expect(await service.update("demo", DEADLINE)).toEqual([
      { name: "demo", status: "updated", from: "1.0.0", to: "1.1.0" },
    ]);
    expect(vi.mocked(source.fromRegistry).mock.calls.map(([, spec]) => spec)).toEqual([
      { name: "p", version: "latest" },
      { name: "p", version: "latest" },
      { name: "p", version: "latest" },
    ]);
    expect(JSON.parse(readFileSync(path, "utf8")).source.spec).toBe("p@latest");
  });

  it.each(["@example/plugin-demo", "demo.tgz", "@acme/demo.tar.gz"])(
    "does not fetch the registry package %s pinned to an exact version",
    async (name) => {
      const { service, source } = setup({ [name]: () => pkg() });
      await service.install(`${name}@1.0.0`, R, DEADLINE);
      expect(await service.update("demo", DEADLINE)).toEqual([
        { name: "demo", status: "unchanged", version: "1.0.0" },
      ]);
      expect(source.fromRegistry).toHaveBeenCalledTimes(1);
    },
  );

  it("tries every plugin and fails with the first failure and every result", async () => {
    let broken = false;
    const { service } = setup({
      a: () => pkg({ name: "alpha", groups: ["alpha"] }),
      b: () =>
        broken
          ? pkg({ name: "beta", groups: ["beta"], entry: null })
          : pkg({ name: "beta", groups: ["beta"] }),
    });
    await service.install("a", R, DEADLINE);
    await service.install("b", R, DEADLINE);
    broken = true;
    await expect(service.update(undefined, DEADLINE)).rejects.toMatchObject({
      code: "plugin_invalid",
      details: {
        results: [
          { name: "alpha", status: "unchanged", version: "1.0.0" },
          { name: "beta", status: "failed", code: "plugin_invalid", message: expect.any(String) },
        ],
      },
    });
  });

  it.each([undefined, "alpha"])(
    "keeps the first failure's details beside the results when updating %s",
    async (name) => {
      let failing = false;
      const { service } = setup({
        a: () => {
          if (failing)
            throw new TransportError("provider_rate_limited", "the registry is rate limiting", {
              httpStatus: 429,
              retryAfterSeconds: 9,
            });
          return pkg({ name: "alpha", groups: ["alpha"] });
        },
        b: () =>
          failing
            ? pkg({ name: "beta", groups: ["beta"], entry: null })
            : pkg({ name: "beta", groups: ["beta"] }),
      });
      await service.install("a", R, DEADLINE);
      await service.install("b", R, DEADLINE);
      failing = true;
      const failure = await service.update(name, DEADLINE).catch((e: unknown) => e);
      expect(failure).toMatchObject({
        code: "provider_rate_limited",
        details: { httpStatus: 429, retryAfterSeconds: 9 },
      });
      const { results } = (failure as { details: { results: { name: string }[] } }).details;
      expect(results.map((r) => r.name)).toEqual(name ? ["alpha"] : ["alpha", "beta"]);
    },
  );

  it.each(["../x", "Demo", "@example/plugin-demo", "a".repeat(65)])(
    "refuses %s as a name to update or uninstall",
    async (name) => {
      const { service } = setup({});
      expect(() => service.uninstall(name)).toThrow(
        expect.objectContaining({ code: "invalid_value" }),
      );
      await expect(service.update(name, DEADLINE)).rejects.toMatchObject({
        code: "invalid_value",
      });
    },
  );

  it("refuses a name that is not installed", async () => {
    const { service } = setup({});
    expect(() => service.uninstall("demo")).toThrow(
      expect.objectContaining({ code: "plugin_not_installed" }),
    );
    await expect(service.update("demo", DEADLINE)).rejects.toMatchObject({
      code: "plugin_not_installed",
    });
  });

  it("updates nothing when nothing is installed, and uninstalls an installed plugin", async () => {
    const { service } = setup({ p: () => pkg() });
    expect(await service.update(undefined, DEADLINE)).toEqual([]);
    await service.install("p", R, DEADLINE);
    expect(service.uninstall("demo")).toEqual({
      name: "demo",
      version: "1.0.0",
      uninstalled: true,
    });
    expect(service.list()).toEqual([]);
  });

  it("names the credential keys of the plugin that config.yaml still holds", async () => {
    const credentials = [
      { key: "demoApiKey", summary: "k" },
      { key: "demoApiSecret", summary: "s" },
    ];
    const { service } = setup(
      { p: () => pkg({ credentials }) },
      { storedCredentials: ["demoApiSecret", "otherApiKey"] },
    );
    await service.install("p", R, DEADLINE);
    expect(service.uninstall("demo")).toEqual({
      name: "demo",
      version: "1.0.0",
      uninstalled: true,
      credentialsLeft: ["demoApiSecret"],
    });
  });

  it("lists a plugin of a local source as broken, fails its update untouched, and uninstalls it", async () => {
    const { service } = setup({
      a: () => pkg({ name: "alpha", groups: ["alpha"] }),
      b: () => pkg({ name: "beta", groups: ["beta"] }),
    });
    await service.install("a", R, DEADLINE);
    await service.install("b", R, DEADLINE);
    const path = join(home, "plugins/alpha/active.json");
    const local = JSON.stringify({
      ...JSON.parse(readFileSync(path, "utf8")),
      source: { type: "directory", path: "/src/alpha" },
    });
    writeFileSync(path, local);
    const reason =
      "plugin alpha was installed from a local package; run plugin uninstall alpha and install it by its npm package name";
    expect(service.list().map((e) => [e.name, e.state, e.reason])).toEqual([
      ["alpha", "broken", reason],
      ["beta", "ok", undefined],
    ]);
    await expect(service.update(undefined, DEADLINE)).rejects.toMatchObject({
      code: "plugin_load_failed",
      details: {
        results: [
          { name: "alpha", status: "failed", message: expect.stringContaining(reason) },
          { name: "beta", status: "unchanged", version: "1.0.0" },
        ],
      },
    });
    expect(readFileSync(path, "utf8")).toBe(local);
    expect(service.uninstall("alpha")).toEqual({ name: "alpha", uninstalled: true });
    expect(service.list().map((e) => e.name)).toEqual(["beta"]);
  });

  it("refuses an update whose plugin was uninstalled and reinstalled from another source meanwhile", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let slow = false;
    const { service } = setup({
      "@example/plugin-demo": async () => {
        if (slow) await gate;
        return pkg({ version: slow ? "2.0.0" : "1.0.0" });
      },
      b: () => pkg({ version: "1.5.0" }),
    });
    await service.install("@example/plugin-demo", R, DEADLINE);
    slow = true;
    const update = service.update("demo", DEADLINE);
    service.uninstall("demo");
    await service.install("b", R, DEADLINE);
    release();
    await expect(update).rejects.toMatchObject({
      code: "plugin_conflict",
      message: expect.stringContaining("changed while it was being updated"),
    });
    expect(service.list().find((e) => e.name === "demo")).toMatchObject({
      version: "1.5.0",
      source: { type: "registry", spec: "b@latest", registry: R },
    });
  });

  it("refuses an update whose plugin was uninstalled while it was being fetched", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let slow = false;
    const { service } = setup({
      "@example/plugin-demo": async () => {
        if (slow) await gate;
        return pkg({ version: slow ? "2.0.0" : "1.0.0" });
      },
    });
    await service.install("@example/plugin-demo", R, DEADLINE);
    slow = true;
    const update = service.update("demo", DEADLINE);
    service.uninstall("demo");
    release();
    const message =
      "plugin demo was uninstalled while it was being updated; run plugin install to install it again";
    await expect(update).rejects.toMatchObject({
      code: "plugin_conflict",
      message,
      details: { results: [{ name: "demo", status: "failed", code: "plugin_conflict", message }] },
    });
    expect(service.list().map((e) => e.name)).not.toContain("demo");
  });

  it.each([
    ["every plugin", undefined],
    ["the named plugin", "demo"],
  ])(
    "reports an update of %s whose durability step failed after the rename as updated and incomplete",
    async (_label, name) => {
      let version = "1.0.0";
      const injected = failAfter("rename");
      const { service } = setup({ p: () => pkg({ version }) }, { ops: injected.ops });
      await service.install("p", R, DEADLINE);
      version = "1.1.0";
      injected.state.armed = true;
      const error = await service.update(name, DEADLINE).catch((e: unknown) => e);
      expect(error).toMatchObject({
        code: "io_error",
        details: {
          results: [
            {
              name: "demo",
              status: "updated",
              from: "1.0.0",
              to: "1.1.0",
              incomplete: expect.stringContaining("demo 1.1.0 is installed"),
            },
          ],
        },
      });
      expect(service.list().find((e) => e.name === "demo")?.version).toBe("1.1.0");
      expect(await service.update("demo", DEADLINE)).toEqual([
        { name: "demo", status: "unchanged", version: "1.1.0" },
      ]);
    },
  );

  it("reports an uninstall whose durability step failed after the unlink as uninstalled", async () => {
    const injected = failAfter("unlink");
    const { service } = setup({ p: () => pkg() }, { ops: injected.ops });
    await service.install("p", R, DEADLINE);
    injected.state.armed = true;
    expect(() => service.uninstall("demo")).toThrow(
      expect.objectContaining({
        code: "io_error",
        message: expect.stringContaining("demo is uninstalled"),
        details: expect.objectContaining({ committed: true }),
      }),
    );
    expect(() => service.uninstall("demo")).toThrow(
      expect.objectContaining({ code: "plugin_not_installed" }),
    );
  });
});
