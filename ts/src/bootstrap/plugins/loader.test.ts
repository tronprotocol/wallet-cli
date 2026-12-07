import { afterAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommandRegistry } from "../../adapters/inbound/cli/registry/index.js";
import { CapabilityRegistry } from "../../application/services/capability/index.js";
import type { InstalledPlugin, StoredPlugin } from "../../application/ports/plugin-store.js";
import { ErrorCodeTable } from "../../domain/errors/codes.js";
import { PLUGIN_SDK_VERSION } from "../../domain/plugins/index.js";
import type { HostServices } from "../../plugin-sdk/host-services.js";
import { PLUGIN_SDK_GLOBAL, PLUGIN_SDK_OBJECT } from "./sdk-object.js";
import { PluginLoader } from "./loader.js";
import type { PluginImporter } from "./import-plugin.js";
import type { PluginTargets } from "./host.js";
import { registerPluginSdkImports } from "./sdk-imports.js";
import { CommandDeadline } from "../../application/services/command-deadline.js";

vi.mock("./sdk-imports.js", () => ({ registerPluginSdkImports: vi.fn() }));

const NO_LIMIT = new CommandDeadline(0);

const dir = mkdtempSync(join(tmpdir(), "wcli-loader-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A plugin module that registers one neutral command under each group.
function moduleSource(groups: string[], register = ""): string {
  return `
    const sdk = globalThis[Symbol.for("wallet-cli.plugin-sdk")];
    if (sdk === undefined) throw new Error("no host SDK");
    export function register(host) {
      ${register}
      for (const g of ${JSON.stringify(groups)}) {
        host.command({ path: [g, "run"], network: "none", wallet: "none", auth: "none",
          fields: sdk.cli.z.object({}), input: sdk.cli.z.object({}), examples: [],
          run: async () => ({ ok: true }) });
      }
    }`;
}

function plugin(
  name: string,
  opts: {
    groups?: string[];
    source?: string;
    sdkVersion?: string;
    file?: string | null;
    credentials?: { key: string; summary: string }[];
  } = {},
): StoredPlugin {
  const groups = opts.groups ?? [name];
  const entryPath = join(dir, `${name}-${Math.random().toString(36).slice(2)}.mjs`);
  if (opts.file !== null) writeFileSync(entryPath, opts.source ?? moduleSource(groups));
  const installed: InstalledPlugin = {
    name,
    version: "1.0.0",
    sdkVersion: opts.sdkVersion ?? PLUGIN_SDK_VERSION,
    groups: groups.map((g) => ({ name: g, summary: `${g} cmds`, families: [] })),
    credentials: opts.credentials ?? [],
    entryPath,
    source: { type: "registry", spec: name, registry: "https://r" },
    entrySha256: "",
    installedAt: "",
  };
  return { state: "installed", plugin: installed };
}

function setup(
  stored: StoredPlugin[],
  services = {} as HostServices,
  load: PluginImporter = (url) => import(url),
) {
  const commands = new CommandRegistry();
  commands.add({ path: ["list"], run: async () => ({}) } as never);
  const targets: PluginTargets = {
    commands,
    capabilities: new CapabilityRegistry(),
    errorCodes: new ErrorCodeTable(),
    networks: [],
    services,
  };
  const importer = vi.fn(load);
  const loader = new PluginLoader({ list: () => stored }, targets, importer);
  const warnings: string[] = [];
  return { loader, commands, importer, warn: (m: string) => warnings.push(m), warnings };
}

describe("PluginLoader", () => {
  it("imports no plugin for a core command, and lists installed groups from their manifests", async () => {
    vi.mocked(registerPluginSdkImports).mockClear();
    const t = setup([plugin("alpha"), plugin("beta")]);
    await t.loader.load({ all: false, word: "list" }, t.warn, NO_LIMIT);
    expect(t.importer).not.toHaveBeenCalled();
    expect(registerPluginSdkImports).not.toHaveBeenCalled();
    expect(t.commands.groups().map((g) => g.name)).toEqual(["alpha", "beta"]);
    expect(t.commands.resolveNeutral(["alpha", "run"])).toBeNull();
    expect(t.loader.owner("alpha")).toEqual({ name: "alpha", version: "1.0.0" });
  });

  it("imports only the plugin that owns the first word", async () => {
    const t = setup([plugin("alpha"), plugin("beta")]);
    await t.loader.load({ all: false, word: "beta" }, t.warn, NO_LIMIT);
    expect(t.importer).toHaveBeenCalledTimes(1);
    expect(t.commands.resolveNeutral(["beta", "run"])).not.toBeNull();
    expect(
      t.commands
        .groups()
        .map((g) => g.name)
        .sort(),
    ).toEqual(["alpha", "beta"]);
  });

  it("publishes the SDK object and registers the SDK imports before the first import", async () => {
    const t = setup([plugin("alpha")]);
    vi.mocked(registerPluginSdkImports).mockClear();
    await t.loader.load({ all: true }, t.warn, NO_LIMIT);
    expect((globalThis as Record<symbol, unknown>)[PLUGIN_SDK_GLOBAL]).toBe(PLUGIN_SDK_OBJECT);
    const registered = vi.mocked(registerPluginSdkImports).mock.invocationCallOrder[0]!;
    expect(registered).toBeLessThan(t.importer.mock.invocationCallOrder[0]!);
    expect(t.loader.state("alpha")).toEqual({ state: "ok" });
  });

  it.each([
    ["an import failure", { source: 'throw new Error("boom");' }, "failed to load (boom)"],
    [
      "a refused declaration",
      {
        source: moduleSource(
          ["broken"],
          'host.command({ path: ["tx", "x"], run: async () => ({}) });',
        ),
      },
      "registration failed",
    ],
    [
      "a register function that throws",
      { source: moduleSource(["broken"], 'throw new Error("register boom");') },
      "registration failed (register boom)",
    ],
    ["a missing entry file", { file: null }, "entry file is missing"],
    [
      "a module without a register export",
      { source: "export default { register() {} };" },
      "does not export a register function",
    ],
    [
      "a register export that is not a function",
      { source: "export const register = {};" },
      "does not export a register function",
    ],
  ])("marks a plugin broken on %s and publishes none of it", async (_label, opts, reason) => {
    const t = setup([plugin("broken", opts as never), plugin("healthy")]);
    await t.loader.load({ all: true }, t.warn, NO_LIMIT);
    expect(t.loader.state("broken")).toEqual({
      state: "broken",
      reason: expect.stringContaining(reason),
    });
    expect(t.loader.owner("broken")?.failure).toMatchObject({ code: "plugin_load_failed" });
    expect(t.commands.resolveNeutral(["broken", "run"])).toBeNull();
    expect(t.commands.resolveNeutral(["healthy", "run"])).not.toBeNull();
    expect(t.warnings).toEqual([expect.stringContaining("plugin broken is broken")]);
  });

  it.each([
    [
      "declares after an await",
      `await Promise.resolve();
       host.errorCodes({ late_error: { exit: 1, retry: "never", meaning: "Late" } });`,
    ],
    [
      "makes a declaration that is refused",
      `host.capabilities({ "elsewhere.read": () => "supported" });`,
    ],
  ])(
    "marks a plugin broken when its async register %s, and handles its rejection",
    async (_label, body) => {
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => rejections.push(reason);
      process.on("unhandledRejection", onRejection);
      try {
        const source = moduleSource(["late"]).replace(
          "export function register(host) {",
          `export async function register(host) {
          ${body}`,
        );
        const t = setup([plugin("late", { source }), plugin("healthy")]);
        await t.loader.load({ all: true }, t.warn, NO_LIMIT);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(t.loader.state("late")).toEqual({
          state: "broken",
          reason: expect.stringContaining("register must be synchronous"),
        });
        expect(t.loader.state("healthy")).toEqual({ state: "ok" });
        expect(t.commands.resolveNeutral(["late", "run"])).toBeNull();
        expect(t.commands.resolveNeutral(["healthy", "run"])).not.toBeNull();
        expect(rejections).toEqual([]);
      } finally {
        process.off("unhandledRejection", onRejection);
      }
    },
  );

  it("does not import an incompatible plugin, and names the side to update", async () => {
    const t = setup([plugin("newer", { sdkVersion: "^1.2.0" })]);
    await t.loader.load({ all: false, word: "newer" }, t.warn, NO_LIMIT);
    expect(t.importer).not.toHaveBeenCalled();
    expect(t.loader.state("newer")).toEqual({
      state: "incompatible",
      reason: `it needs plugin SDK ^1.2.0; this wallet-cli provides plugin SDK ${PLUGIN_SDK_VERSION}; update wallet-cli to use it`,
    });
    expect(t.loader.owner("newer")?.failure).toMatchObject({
      code: "plugin_incompatible",
      details: { plugin: "newer", update: "wallet-cli" },
    });
  });

  it("does not import a plugin whose range leaves out this wallet-cli, and names no side", async () => {
    const t = setup([plugin("gap", { sdkVersion: "<1.0.0 || >=2.0.0" })]);
    await t.loader.load({ all: false, word: "gap" }, t.warn, NO_LIMIT);
    expect(t.importer).not.toHaveBeenCalled();
    expect(t.loader.state("gap")).toEqual({
      state: "incompatible",
      reason: `it needs plugin SDK <1.0.0 || >=2.0.0; this wallet-cli provides plugin SDK ${PLUGIN_SDK_VERSION}`,
    });
    expect(t.loader.owner("gap")?.failure?.details).toEqual({ plugin: "gap" });
  });

  it("gives a contested group to the name that sorts first, and reports unreadable manifests", async () => {
    const t = setup([
      plugin("zeta", { groups: ["shared"] }),
      plugin("alpha", { groups: ["shared"] }),
      { state: "unreadable", name: "gamma", reason: "active.json is not JSON" },
    ]);
    await t.loader.load({ all: false, word: "shared" }, t.warn, NO_LIMIT);
    expect(t.loader.owner("shared")?.name).toBe("alpha");
    expect(t.loader.state("zeta")).toEqual({
      state: "broken",
      reason: expect.stringContaining('"shared" is already taken'),
    });
    expect(t.loader.state("gamma")).toEqual({ state: "broken", reason: "active.json is not JSON" });
  });

  it("goes on without plugins when the store cannot be read", async () => {
    const commands = new CommandRegistry();
    const loader = new PluginLoader(
      {
        list: () => {
          throw new Error("EACCES");
        },
      },
      { commands } as unknown as PluginTargets,
    );
    const warnings: string[] = [];
    await loader.load({ all: true }, (m) => warnings.push(m), NO_LIMIT);
    expect(warnings).toEqual(["installed plugins could not be read: EACCES"]);
  });
});

describe("an installed plugin's credentials", () => {
  it("are the ones its manifest declares", async () => {
    const register = `
      globalThis.ownRead = host.services.config.credential("ownApiKey");
      try { globalThis.otherRead = host.services.config.credential("otherApiKey"); }
      catch (error) { globalThis.otherRead = "refused: " + error.message; }`;
    const services = {
      config: { credential: (key: string) => `value of ${key}` },
    } as unknown as HostServices;
    const t = setup(
      [
        plugin("own", {
          source: moduleSource(["own"], register),
          credentials: [{ key: "ownApiKey", summary: "Own key" }],
        }),
      ],
      services,
    );
    await t.loader.load({ all: true }, t.warn, NO_LIMIT);
    expect(t.loader.state("own")).toEqual({ state: "ok" });
    const read = globalThis as Record<string, unknown>;
    expect(read.ownRead).toBe("value of ownApiKey");
    expect(read.otherRead).toBe("refused: plugin own did not declare the credential otherApiKey");
  });
});

describe("loading under a command deadline", () => {
  it("fails with timeout while an import is still pending, and registers nothing after it", async () => {
    let finish: (value: Record<string, unknown>) => void = () => {};
    const pending = new Promise<Record<string, unknown>>((resolve) => (finish = resolve));
    const register = vi.fn();
    const t = setup([plugin("slow")], {} as HostServices, () => pending);
    const deadline = new CommandDeadline(20);
    await expect(t.loader.load({ all: true }, t.warn, deadline)).rejects.toMatchObject({
      code: "timeout",
    });
    finish({ register });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(register).not.toHaveBeenCalled();
    expect(t.commands.resolveNeutral(["slow", "run"])).toBeNull();
    expect(t.loader.owner("slow")).toMatchObject({ name: "slow", version: "1.0.0" });
    expect(t.loader.owner("slow")?.failure).toBeUndefined();
    deadline.dispose();
  });

  // A deadline whose time runs out when `spend` is called, before its timer fires.
  function spentDeadline() {
    let now = 0;
    const deadline = new CommandDeadline(1000, 0, { now: () => now });
    return { deadline, spend: () => (now = 5000) };
  }

  it("fails with timeout when the import rejects after the time ran out", async () => {
    const { deadline, spend } = spentDeadline();
    const t = setup([plugin("late")], {} as HostServices, async () => {
      await Promise.resolve();
      spend();
      throw new Error("boom");
    });
    await expect(t.loader.load({ all: true }, t.warn, deadline)).rejects.toMatchObject({
      code: "timeout",
    });
    expect(t.loader.state("late")).toEqual({ state: "ok" });
    deadline.dispose();
  });

  it("publishes nothing when register returns after the time ran out", async () => {
    const { deadline, spend } = spentDeadline();
    const t = setup([plugin("late")], {} as HostServices, async () => ({
      register: (host: { command: (c: unknown) => void }) => {
        spend();
        host.command({
          path: ["late", "run"],
          network: "none",
          wallet: "none",
          auth: "none",
          fields: z.object({}),
          examples: [],
          run: async () => ({}),
        });
      },
    }));
    await expect(t.loader.load({ all: true }, t.warn, deadline)).rejects.toMatchObject({
      code: "timeout",
    });
    expect(t.commands.resolveNeutral(["late", "run"])).toBeNull();
    deadline.dispose();
  });

  it("waits for a slow import when the command has no deadline", async () => {
    const t = setup([plugin("patient")], {} as HostServices, async (url) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return import(url);
    });
    await t.loader.load({ all: true }, t.warn, NO_LIMIT);
    expect(t.loader.state("patient")).toEqual({ state: "ok" });
    expect(t.commands.resolveNeutral(["patient", "run"])).not.toBeNull();
  });
});
