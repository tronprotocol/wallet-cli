import { homedir } from "node:os";
import path, { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parsePluginSource, registerPluginCommands } from "./plugin.js";
import { CommandRegistry } from "../registry/index.js";
import type {
  PluginInstallResult,
  PluginListEntry,
  PluginService,
} from "../../../../application/use-cases/plugin-service.js";

describe("parsePluginSource", () => {
  it("reads paths as directories or archives and everything else as a registry spec", () => {
    expect(parsePluginSource("sunswap")).toEqual({ type: "registry", spec: "sunswap" });
    expect(parsePluginSource("@acme/thing@1.0.0")).toEqual({
      type: "registry",
      spec: "@acme/thing@1.0.0",
    });
    expect(parsePluginSource("./probe", "/work")).toEqual({
      type: "directory",
      path: "/work/probe",
    });
    expect(parsePluginSource("../p/probe-1.0.0.tgz", "/work/x")).toEqual({
      type: "archive",
      path: "/work/p/probe-1.0.0.tgz",
    });
    expect(parsePluginSource("/abs/probe.tar.gz")).toEqual({
      type: "archive",
      path: "/abs/probe.tar.gz",
    });
    expect(parsePluginSource("~/probe")).toEqual({
      type: "directory",
      path: join(homedir(), "probe"),
    });
  });

  it("reads native absolute paths, bare archive names and npm: specs", () => {
    expect(parsePluginSource("C:\\plugins\\demo", "D:\\work", path.win32)).toEqual({
      type: "directory",
      path: "C:\\plugins\\demo",
    });
    expect(parsePluginSource("demo.tgz", "D:\\work", path.win32)).toEqual({
      type: "archive",
      path: "D:\\work\\demo.tgz",
    });
    expect(parsePluginSource("demo-1.0.0.tar.gz", "/work")).toEqual({
      type: "archive",
      path: "/work/demo-1.0.0.tar.gz",
    });
    expect(parsePluginSource("npm:custom-plugin@1.0.0")).toEqual({
      type: "registry",
      spec: "npm:custom-plugin@1.0.0",
    });
  });
});

describe("plugin list text", () => {
  it("shows each plugin's source after its version and leaves the integrity value to JSON", () => {
    const registry = new CommandRegistry();
    registerPluginCommands(registry, {} as PluginService);
    const list = registry.resolveNeutral(["plugin", "list"])!;
    const text = list.formatText!(
      [
        {
          name: "sunswap",
          version: "1.2.0",
          sdkVersion: "1.1.0",
          groups: ["sunswap"],
          state: "ok",
          source: {
            type: "registry",
            spec: "@tron-walletcli/plugin-sunswap",
            registry: "https://registry.npmjs.org",
          },
          integrity: "sha512-abc",
        },
        {
          name: "qaprobe",
          version: "0.1.0",
          sdkVersion: "1.0.2",
          groups: ["qaprobe"],
          state: "ok",
          source: { type: "directory", path: "/p/qaprobe" },
        },
        {
          name: "demo",
          version: "2.0.0",
          sdkVersion: "1.1.0",
          groups: ["demo", "demo-extra"],
          state: "ok",
          source: { type: "archive", path: "/p/demo-2.0.0.tgz" },
        },
        { name: "lost", groups: [], state: "broken", reason: "active.json is not JSON" },
      ] satisfies PluginListEntry[],
      {} as never,
    );
    expect((text as string).split("\n")).toEqual([
      "NAME     VERSION  SDK    SOURCE                                   STATE   GROUPS",
      "sunswap  1.2.0    1.1.0  registry @tron-walletcli/plugin-sunswap  ok      sunswap",
      "qaprobe  0.1.0    1.0.2  directory /p/qaprobe                     ok      qaprobe",
      "demo     2.0.0    1.1.0  archive /p/demo-2.0.0.tgz                ok      demo, demo-extra",
      "lost     -        -      -                                        broken  -",
      "",
      "lost: active.json is not JSON",
    ]);
    expect(text).not.toContain("sha512");
  });
});

describe("plugin install text", () => {
  it("names the SDK version and the groups, and prints the source as plugin list does", () => {
    const registry = new CommandRegistry();
    registerPluginCommands(registry, {} as PluginService);
    const install = registry.resolveNeutral(["plugin", "install"])!;
    const text = install.formatText!(
      {
        name: "sunswap",
        version: "1.2.0",
        sdkVersion: "1.1.0",
        groups: ["sunswap"],
        source: {
          type: "registry",
          spec: "@tron-walletcli/plugin-sunswap",
          registry: "https://registry.npmjs.org",
        },
        integrity: "sha512-abc",
        installedAt: "2026-11-19T00:00:00.000Z",
        notice: "NOTICE",
      } satisfies PluginInstallResult,
      {} as never,
    );
    expect((text as string).split("\n")).toEqual([
      "installed sunswap 1.2.0 (plugin SDK 1.1.0)",
      "  groups: sunswap",
      "  source: registry @tron-walletcli/plugin-sunswap",
      "  integrity: sha512-abc",
      "",
      "NOTICE",
    ]);
  });
});
