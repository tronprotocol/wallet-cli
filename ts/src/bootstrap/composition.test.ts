import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { main } from "./runner.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

// The stored value equals the default network id, so an unmasked `config defaultNetwork` shows it.
const STORED = "probeKey: tron:728126428\n";

function home(config: string): string {
  const root = mkdtempSync(join(tmpdir(), "wcli-orphan-"));
  homes.push(root);
  writeFileSync(join(root, "config.yaml"), config);
  chmodSync(join(root, "config.yaml"), 0o600);
  return root;
}

function install(root: string, active: string): void {
  const version = join(root, "plugins", "probe", "versions", "1.0.0-aaaaaaaaaaaa");
  mkdirSync(version, { recursive: true });
  writeFileSync(join(version, "index.mjs"), "export function register() {}");
  writeFileSync(join(root, "plugins", "probe", "active.json"), active);
}

const MANIFEST = JSON.stringify({
  schema: 2,
  name: "probe",
  version: "1.0.0",
  sdkVersion: "^1.0.0",
  groups: [{ name: "probe", summary: "probe", families: [] }],
  credentials: [{ key: "probeKey", summary: "probe key" }],
  entry: "versions/1.0.0-aaaaaaaaaaaa/index.mjs",
  source: { type: "registry", spec: "probe@1.0.0", registry: "https://registry.npmjs.org" },
  entrySha256: "",
  installedAt: "2026-12-07T00:00:00.000Z",
});

async function run(
  root: string,
  args: string[],
  stdin?: Readable,
): Promise<{ code: number; out: string; err: string }> {
  const previous = process.env.WALLET_CLI_HOME;
  process.env.WALLET_CLI_HOME = root;
  const out: string[] = [];
  const err: string[] = [];
  const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    err.push(String(chunk));
    return true;
  });
  const stdinSpy = stdin && vi.spyOn(process, "stdin", "get").mockReturnValue(stdin as never);
  try {
    const code = await main(["node", "wallet-cli", ...args]);
    return { code, out: out.join(""), err: err.join("") };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
    stdinSpy?.mockRestore();
    if (previous === undefined) delete process.env.WALLET_CLI_HOME;
    else process.env.WALLET_CLI_HOME = previous;
  }
}

describe("a stored plugin credential is masked whatever the state of its plugin", () => {
  it.each([
    ["installed", MANIFEST],
    ["with an unreadable manifest", "{not json"],
    ["not installed", undefined],
  ])("masks it when its plugin is %s", async (_state, active) => {
    const root = home(STORED);
    if (active !== undefined) install(root, active);
    for (const output of ["json", "text"]) {
      const { code, out } = await run(root, ["config", "defaultNetwork", "-o", output]);
      expect(code).toBe(0);
      expect(out).toContain("********");
      expect(out).not.toContain("tron:728126428");
    }
  });

  it("lists it masked in the config overview while no plugin declares it", async () => {
    const { out } = await run(home(STORED), ["config", "-o", "json"]);
    expect(JSON.parse(out).data.probeKey).toBe("********");
  });
});

describe("a config.yaml error raised before output is masked", () => {
  it("does not repeat a stored credential the file also holds as another value", async () => {
    const sentinel = "inertmarker91";
    const root = home(
      `probeKey: ${sentinel}\nnetworks:\n  custom:1:\n    chainId: "1"\n    nativeSymbol: X\n    family: ${sentinel}\n`,
    );
    const json = await run(root, ["config", "-o", "json"]);
    expect(json.code).toBe(2);
    expect(JSON.parse(json.out).error).toMatchObject({ code: "invalid_value" });
    expect(json.out).toContain("family");
    const text = await run(root, ["config", "-o", "text"]);
    expect(text.code).toBe(2);
    expect(text.err).toContain("family");
    for (const output of [json.out, json.err, text.out, text.err]) {
      expect(output).not.toContain(sentinel);
    }
  });
});

describe("a config.yaml error that names a network an alias resolves", () => {
  it("masks the alias target when it equals a stored credential", async () => {
    const sentinel = "inertmarker92";
    const root = home(
      `probeKey: ${sentinel}\naliases:\n  mine: ${sentinel}\nnetworks:\n  mine:\n    chainId: "1"\n`,
    );
    const json = await run(root, ["config", "-o", "json"]);
    expect(json.code).toBe(2);
    expect(JSON.parse(json.out).error).toMatchObject({
      code: "invalid_value",
      message: expect.stringContaining("nativeSymbol"),
    });
    expect(json.out).toContain("********");
    const text = await run(root, ["config", "-o", "text"]);
    expect(text.code).toBe(2);
    expect(text.err).toContain("nativeSymbol");
    expect(text.err).toContain("********");
    for (const output of [json.out, json.err, text.out, text.err]) {
      expect(output).not.toContain(sentinel);
    }
  });
});

describe("a masked bootstrap error keeps its stable envelope fields", () => {
  it.runIf(process.platform !== "win32")(
    "keeps insecure_config when a stored credential is the word config",
    async () => {
      const root = home("probeKey: config\n");
      chmodSync(join(root, "config.yaml"), 0o644);
      const json = await run(root, ["config", "-o", "json"]);
      expect(json.code).toBe(2);
      expect(JSON.parse(json.out)).toMatchObject({
        schema: "wallet-cli.result.v1",
        success: false,
        command: "",
        error: { code: "insecure_config" },
      });
      const text = await run(root, ["config", "-o", "text"]);
      expect(text.code).toBe(2);
      expect(text.err).toContain("[insecure_config]");
    },
  );
});

describe("plugin uninstall", () => {
  it("names the credential keys it leaves in config.yaml", async () => {
    const root = home(STORED);
    install(root, MANIFEST);
    const { code, out } = await run(root, ["plugin", "uninstall", "probe", "-o", "json"]);
    expect(code).toBe(0);
    const envelope = JSON.parse(out);
    expect(envelope.data).toMatchObject({ name: "probe", credentialsLeft: ["probeKey"] });
    expect(envelope.meta.warnings).toEqual([
      expect.stringContaining("config.yaml still holds credentials of plugin probe: probeKey"),
    ]);
    expect(readFileSync(join(root, "config.yaml"), "utf8")).toBe(STORED);
  });
});

describe("config --unset", () => {
  it("removes a plugin credential no plugin declares and keeps the other keys", async () => {
    const root = home(`timeoutMs: 5000\n${STORED}`);
    const { code, out } = await run(root, ["config", "probeKey", "--unset", "-o", "json"]);
    expect(code).toBe(0);
    expect(JSON.parse(out).data).toEqual({ key: "probeKey", removed: true });
    expect(readFileSync(join(root, "config.yaml"), "utf8")).toBe("timeoutMs: 5000\n");
  });

  it.each([[["config", "--unset"]], [["config", "timeoutMs", "5", "--unset"]]])(
    "refuses %j",
    async (args) => {
      const root = home(STORED);
      const { code, out } = await run(root, [...args, "-o", "json"]);
      expect(code).toBe(2);
      expect(JSON.parse(out).error.code).toBe("invalid_option");
      expect(readFileSync(join(root, "config.yaml"), "utf8")).toBe(STORED);
    },
  );

  it("refuses --api-key-stdin before reading a pipe that stays open", async () => {
    const open = new Readable({ read() {} });
    const started = performance.now();
    const { code, out } = await run(
      home(STORED),
      ["--timeout", "5000", "config", "nosuchKey", "x", "--unset", "--api-key-stdin", "-o", "json"],
      open,
    );
    expect(code).toBe(2);
    expect(JSON.parse(out)).toMatchObject({
      command: "config",
      error: { code: "invalid_option", message: "--unset cannot be combined with --api-key-stdin" },
    });
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it("writes the credential from stdin when --unset=false turns the flag off", async () => {
    const root = home(STORED);
    const { code, out } = await run(
      root,
      ["config", "probeKey", "--unset=false", "--api-key-stdin", "-o", "json"],
      Readable.from([Buffer.from("fresh-secret\n")]),
    );
    expect(code).toBe(0);
    expect(JSON.parse(out).data).toEqual({ key: "probeKey", value: "********", input: "********" });
    expect(readFileSync(join(root, "config.yaml"), "utf8")).toBe("probeKey: fresh-secret\n");
  });

  it.each([
    [["--unset=true", "config", "tronlinkSecretId"]],
    [["--unset", "true", "config", "tronlinkSecretId"]],
    [["--unset", "config", "tronlinkSecretId"]],
  ])("refuses %j with --api-key-stdin before reading a pipe that stays open", async (args) => {
    const started = performance.now();
    const { code, out } = await run(
      home(STORED),
      ["--timeout", "5000", ...args, "--api-key-stdin", "-o", "json"],
      new Readable({ read() {} }),
    );
    expect(code).toBe(2);
    expect(JSON.parse(out).error.code).toBe("invalid_option");
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it("checks the --unset argument shape before the key", async () => {
    const { code, out } = await run(home(STORED), [
      "config",
      "nosuchKey",
      "x",
      "--unset",
      "-o",
      "json",
    ]);
    expect(code).toBe(2);
    expect(JSON.parse(out).error.code).toBe("invalid_option");
  });
});
