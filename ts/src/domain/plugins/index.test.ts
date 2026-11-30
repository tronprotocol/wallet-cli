import { describe, expect, it } from "vitest";
import {
  findCaseCollision,
  isPackagePath,
  isPluginFilePath,
  formatRegistrySpec,
  incompatiblePlugin,
  isPinned,
  mergeCredentials,
  parsePluginManifest,
  parseRegistrySpec,
  pluginCompatibility,
  PLUGIN_SDK_VERSION,
} from "./index.js";

const manifest = (plugin: object, version = "1.0.0") => ({
  name: "@x/plugin-demo",
  version,
  walletCli: {
    plugin: {
      name: "demo",
      sdkVersion: "1.0.0",
      entry: "dist/index.mjs",
      groups: [{ name: "demo", summary: "Demo", families: ["tron"] }],
      ...plugin,
    },
  },
});

describe("parsePluginManifest", () => {
  it("reads the walletCli.plugin manifest", () => {
    expect(parsePluginManifest(manifest({}))).toEqual({
      name: "demo",
      version: "1.0.0",
      sdkVersion: "1.0.0",
      entry: "dist/index.mjs",
      groups: [{ name: "demo", summary: "Demo", families: ["tron"] }],
      credentials: [],
    });
  });

  it.each([
    ["no manifest", { walletCli: {} }],
    ["a bad name", manifest({ name: "Demo" })],
    ["an entry outside the package", manifest({ entry: "../index.mjs" })],
    ["an entry that is not a module", manifest({ entry: "dist/index.ts" })],
    ["no groups", manifest({ groups: [] })],
    [
      "a repeated group",
      manifest({
        groups: [
          { name: "a", summary: "A", families: [] },
          { name: "a", summary: "A", families: [] },
        ],
      }),
    ],
    ["an unknown family", manifest({ groups: [{ name: "a", summary: "A", families: ["btc"] }] })],
    ["a version that is not semver", manifest({}, "1.0")],
    ["no SDK version", manifest({ sdkVersion: undefined })],
    ["an empty SDK version range", manifest({ sdkVersion: "" })],
    ["a blank SDK version range", manifest({ sdkVersion: " " })],
    ["an SDK version range that semver refuses", manifest({ sdkVersion: "not a range" })],
    ["an SDK version range of a bad operator", manifest({ sdkVersion: ">=>1" })],
    ["an SDK version given as a number", manifest({ sdkVersion: 1 })],
    ["credentials that are not a list", manifest({ credentials: { key: "demoKey" } })],
    ["a credential that is not an object", manifest({ credentials: ["demoKey"] })],
    ["a credential key with a dot", manifest({ credentials: [{ key: "demo.key", summary: "S" }] })],
    [
      "a credential key in upper case",
      manifest({ credentials: [{ key: "DemoKey", summary: "S" }] }),
    ],
    ["a credential without a summary", manifest({ credentials: [{ key: "demoKey" }] })],
    ["a blank credential summary", manifest({ credentials: [{ key: "demoKey", summary: " " }] })],
    [
      "a credential summary of two lines",
      manifest({ credentials: [{ key: "demoKey", summary: "one\ntwo" }] }),
    ],
    [
      "a repeated credential key",
      manifest({
        credentials: [
          { key: "demoKey", summary: "A" },
          { key: "demoKey", summary: "B" },
        ],
      }),
    ],
  ])("refuses %s", (_label, pkg) => {
    expect(() => parsePluginManifest(pkg as never)).toThrow(
      expect.objectContaining({ code: "plugin_invalid" }),
    );
  });
});

describe("plugin credentials", () => {
  it.each(["timeoutMs", "networks", "price", "tronlinkSecretId", "tronlinkChannel"])(
    "refuses the core key %s as a credential",
    (key) => {
      expect(() =>
        parsePluginManifest(manifest({ credentials: [{ key, summary: "S" }] }) as never),
      ).toThrow(expect.objectContaining({ code: "plugin_invalid" }));
    },
  );

  it("reads the declared keys and summaries", () => {
    const credentials = [{ key: "demoApiKey", summary: "Demo API key" }];
    expect(parsePluginManifest(manifest({ credentials }))).toMatchObject({ credentials });
  });

  it("lists a key several plugins declare once, with the first summary", () => {
    expect(
      mergeCredentials([
        [{ key: "sharedKey", summary: "first" }],
        [
          { key: "sharedKey", summary: "second" },
          { key: "ownKey", summary: "own" },
        ],
      ]),
    ).toEqual([
      { key: "sharedKey", summary: "first" },
      { key: "ownKey", summary: "own" },
    ]);
  });
});

describe("pluginCompatibility", () => {
  it("provides the version of the SDK package", () => {
    expect(PLUGIN_SDK_VERSION).toBe("1.0.0");
  });

  it.each(["01.1.0", "1.01.0", "1.1.00", "1.1.0-01", "1.1.0-a..b", "1.1.0+..", "1.1.0-", "1.1.0+"])(
    "refuses the malformed version %s as a plugin version and as an SDK version",
    (version) => {
      const refused = expect.objectContaining({ code: "plugin_invalid" });
      expect(() => parsePluginManifest(manifest({}, version) as never)).toThrow(refused);
      expect(() => parsePluginManifest(manifest({ sdkVersion: version }) as never)).toThrow(
        refused,
      );
    },
  );

  it.each(["1.0.3-beta.1", "1.1.0+build.5", "1.1.0-0.3.7", "1.1.0-x-y.1+001"])(
    "reads the version %s",
    (version) => {
      expect(parsePluginManifest(manifest({ sdkVersion: version }, version))).toMatchObject({
        version,
        sdkVersion: version,
      });
    },
  );

  it.each([
    ["^1.0.0", true],
    ["~1.0.0", true],
    [">=1.0.0 <2", true],
    ["1.x", true],
    ["^1.0.0 || ^2.0.0", true],
    ["1.0.0", true],
    ["*", true],
    [">=1.0.0", true],
    ["^0.9.0 || ^1.0.0", true],
    [" >=1.0.0   <2 ", true],
    ["^1.1.0", false],
    ["1.0.4", false],
    ["1.0.0-beta.1", false],
  ])("reads the SDK range %s as declared; loads it: %s", (range, compatible) => {
    expect(parsePluginManifest(manifest({ sdkVersion: range }))).toMatchObject({
      sdkVersion: range,
    });
    expect(pluginCompatibility(range).compatible).toBe(compatible);
  });

  it.each([
    ["^1.1.0", "wallet-cli"],
    ["^2.0.0", "wallet-cli"],
    ["1.0.4", "wallet-cli"],
    ["^0.9.0", "plugin"],
    ["1.0.0-beta.1", "plugin"],
  ])("refuses %s and names the side to update: %s", (range, update) => {
    expect(pluginCompatibility(range)).toEqual({
      compatible: false,
      update,
      reason: `it needs plugin SDK ${range}; this wallet-cli provides plugin SDK 1.0.0`,
    });
  });

  it("names no side to update when the version falls in a gap of the range", () => {
    const range = "<1.0.0 || >=2.0.0";
    const compatibility = pluginCompatibility(range);
    expect(compatibility).toEqual({
      compatible: false,
      reason: "it needs plugin SDK <1.0.0 || >=2.0.0; this wallet-cli provides plugin SDK 1.0.0",
    });
    const error = incompatiblePlugin("demo", compatibility as never);
    expect(error.message).toBe(
      "plugin demo is incompatible: it needs plugin SDK <1.0.0 || >=2.0.0; this wallet-cli provides plugin SDK 1.0.0",
    );
    expect(error.details).toEqual({ plugin: "demo" });
  });

  it("names the side to update in the message and the details", () => {
    const error = incompatiblePlugin("demo", pluginCompatibility("^0.9.0") as never);
    expect(error.message).toBe(
      "plugin demo is incompatible: it needs plugin SDK ^0.9.0; this wallet-cli provides plugin SDK 1.0.0; update the plugin demo to a build for this wallet-cli",
    );
    expect(error.details).toEqual({ plugin: "demo", update: "plugin" });
  });
});

describe("parseRegistrySpec", () => {
  it.each([
    ["example", { name: "example", version: "latest" }],
    ["wallet-cli-plugin@1.2.0", { name: "wallet-cli-plugin", version: "1.2.0" }],
    ["@acme/thing@beta", { name: "@acme/thing", version: "beta" }],
    ["@acme/thing", { name: "@acme/thing", version: "latest" }],
    ["demo.tgz@1.0.0", { name: "demo.tgz", version: "1.0.0" }],
    ["@acme/demo.tar.gz@latest", { name: "@acme/demo.tar.gz", version: "latest" }],
  ])("reads %s", (spec, expected) => {
    expect(parseRegistrySpec(spec)).toEqual(expected);
  });

  it.each(["@scope/-plugin", "x", "a.b_c-d", "@a~b/c", "x".repeat(214)])(
    "accepts the npm package name %s",
    (name) => {
      expect(parseRegistrySpec(name)).toEqual({ name, version: "latest" });
    },
  );

  it.each([
    "node_modules",
    "favicon.ico",
    "-plugin",
    ".plugin",
    "_plugin",
    "@scope/.plugin",
    "@scope/_plugin",
    "@.scope/plugin",
    "@_scope/plugin",
    "Plugin",
    "@scope/Plugin",
    "plug in",
    "plug~in",
    "scope/plugin",
    "@scope/",
    "x".repeat(215),
  ])("refuses %s as a package name", (name) => {
    expect(() => parseRegistrySpec(name)).toThrow(
      expect.objectContaining({ code: "invalid_value" }),
    );
  });

  it.each([
    "./my-plugin",
    "../my-plugin",
    ".",
    "~",
    "~/my-plugin",
    "/abs/my-plugin",
    "C:\\plugins\\demo",
    "my-plugin-1.0.0.tgz",
    "demo.TGZ",
    "@acme/thing-1.0.0.tar.gz",
    "./dist/demo.tgz",
  ])("refuses the local source %s and names the npm package form", (text) => {
    expect(() => parseRegistrySpec(text)).toThrow(
      expect.objectContaining({
        code: "invalid_value",
        message: `"${text}" is not an npm package name; a plugin is installed by its npm package name, such as @example/wallet-cli-plugin`,
      }),
    );
  });

  it("refuses ranges and bad names; only an exact version is pinned", () => {
    expect(() => parseRegistrySpec("demo@^1.0.0")).toThrow(/ranges are not supported/);
    expect(() => parseRegistrySpec("Bad Name")).toThrow(/not an npm package name/);
    expect(isPinned(parseRegistrySpec("demo@1.0.0"))).toBe(true);
    expect(isPinned(parseRegistrySpec("demo@latest"))).toBe(false);
    expect(isPinned(parseRegistrySpec("demo"))).toBe(false);
  });

  it("takes the package name as given, refuses an npm: prefix, and formats a spec so it parses back", () => {
    expect(() => parseRegistrySpec("npm:custom-plugin")).toThrow(
      expect.objectContaining({ code: "invalid_value" }),
    );
    for (const text of ["demo@latest", "demo@1.0.0", "@acme/thing@beta", "x.y@2.0.0"]) {
      expect(formatRegistrySpec(parseRegistrySpec(text))).toBe(text);
    }
    expect(formatRegistrySpec(parseRegistrySpec("@acme/thing"))).toBe("@acme/thing@latest");
  });
});

describe("isPluginFilePath", () => {
  it("accepts short ASCII paths of letters, digits and . _ - @ +", () => {
    const ok = ["index.mjs", "docs/commands/install.md", "@scope/a-b_c+d.1.mjs", ".npmrc"];
    for (const path of [...ok, "console.mjs", "con-x/a", "com0", "lpt10.txt", "auxiliary"]) {
      expect(isPluginFilePath(path)).toBe(true);
    }
    expect(isPluginFilePath(`${"a/".repeat(31)}b`)).toBe(true);
    expect(isPluginFilePath("a".repeat(255))).toBe(true);
  });

  it("refuses every other path", () => {
    const bad = ["", "a//b", "./a", "a/..", "C:/x", "C:x", "a:b", "a\\b", "a b", "indéx.mjs", "/a"];
    const windows = ["index.mjs.", "a./b", "...", "CON", "con.txt", "dist/nul", "Aux.d.ts", "com1"];
    for (const path of [...windows, "lpt9.mjs", "PRN", `${"a/".repeat(32)}b`, "a".repeat(256)]) {
      expect(isPluginFilePath(path)).toBe(false);
    }
    for (const path of bad) expect(isPluginFilePath(path)).toBe(false);
  });
});

describe("findCaseCollision", () => {
  it("names a path that differs from another, or from a parent of another, only in case", () => {
    expect(findCaseCollision(["index.mjs", "INDEX.MJS"])).toMatch(/^index\.mjs$/i);
    expect(findCaseCollision(["lib/a.mjs", "x", "LIB/b.mjs"])).toMatch(/^lib$/i);
    expect(findCaseCollision(["a/B/c", "a/b"])).toMatch(/^a\/b$/i);
  });

  it("accepts paths that are equal or differ in more than case", () => {
    expect(findCaseCollision(["a/b", "a/b", "a", "ab/c", "a-b", "A.b"])).toBeUndefined();
    expect(findCaseCollision([])).toBeUndefined();
  });
});

describe("isPackagePath", () => {
  it("accepts only normalized relative paths", () => {
    expect(isPackagePath("dist/index.mjs")).toBe(true);
    for (const bad of ["", "/abs", "a/../b", "./a", "a//b", "a\\b", "C:/x"]) {
      expect(isPackagePath(bad)).toBe(false);
    }
  });
});
