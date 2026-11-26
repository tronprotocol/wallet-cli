import { describe, expect, it } from "vitest";
import { registerPluginCommands } from "./plugin.js";
import { CommandRegistry } from "../registry/index.js";
import type {
  PluginInstallResult,
  PluginListEntry,
  PluginService,
} from "../../../../application/use-cases/plugin-service.js";

describe("plugin list text", () => {
  it("shows name, version, state and source, and leaves the SDK version, groups and integrity to JSON", () => {
    const registry = new CommandRegistry();
    registerPluginCommands(registry, {} as PluginService);
    const list = registry.resolveNeutral(["plugin", "list"])!;
    const text = list.formatText!(
      [
        {
          name: "example",
          version: "1.2.0",
          sdkVersion: "^1.1.0",
          groups: ["example"],
          state: "ok",
          source: {
            type: "registry",
            spec: "@example/wallet-cli-plugin@latest",
            registry: "https://registry.npmjs.org",
          },
          integrity: "sha512-abc",
        },
        {
          name: "demo",
          version: "2.0.0",
          sdkVersion: "^1.1.0",
          groups: ["demo", "demo-extra"],
          state: "ok",
          source: { type: "registry", spec: "demo@2.0.0", registry: "https://r" },
        },
        { name: "lost", groups: [], state: "broken", reason: "active.json is not JSON" },
      ] satisfies PluginListEntry[],
      {} as never,
    );
    expect((text as string).split("\n")).toEqual([
      "NAME     VERSION  STATE   SOURCE",
      "example  1.2.0    ok      registry @example/wallet-cli-plugin@latest",
      "demo     2.0.0    ok      registry demo@2.0.0",
      "lost     -        broken  -",
      "",
      "lost: active.json is not JSON",
    ]);
    expect(text).not.toContain("sha512");
    expect(text).not.toContain("1.1.0");
    expect(text).not.toContain("demo-extra");
  });
});

describe("plugin install text", () => {
  it("names the plugin, its version and groups, and prints the source as plugin list does", () => {
    const registry = new CommandRegistry();
    registerPluginCommands(registry, {} as PluginService);
    const install = registry.resolveNeutral(["plugin", "install"])!;
    const text = install.formatText!(
      {
        name: "example",
        version: "1.2.0",
        sdkVersion: "^1.1.0",
        groups: ["example"],
        source: {
          type: "registry",
          spec: "@example/wallet-cli-plugin@latest",
          registry: "https://registry.npmjs.org",
        },
        integrity: "sha512-abc",
        installedAt: "2026-11-19T00:00:00.000Z",
        notice: "NOTICE",
      } satisfies PluginInstallResult,
      {} as never,
    );
    expect((text as string).split("\n")).toEqual([
      "installed example 1.2.0",
      "  groups: example",
      "  source: registry @example/wallet-cli-plugin@latest",
      "  integrity: sha512-abc",
      "",
      "NOTICE",
    ]);
  });
});

describe("plugin uninstall text", () => {
  it("names the plugin and its version, and only the name when the installation had none", () => {
    const registry = new CommandRegistry();
    registerPluginCommands(registry, {} as PluginService);
    const uninstall = registry.resolveNeutral(["plugin", "uninstall"])!;
    expect(
      uninstall.formatText!({ name: "example", version: "1.2.0", uninstalled: true }, {} as never),
    ).toBe("uninstalled example 1.2.0");
    expect(uninstall.formatText!({ name: "lost", uninstalled: true }, {} as never)).toBe(
      "uninstalled lost",
    );
    expect(registry.resolveNeutral(["plugin", "remove"])).toBeNull();
  });
});
