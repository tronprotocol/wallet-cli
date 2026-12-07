import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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

async function run(root: string, args: string[]): Promise<{ code: number; out: string }> {
  const previous = process.env.WALLET_CLI_HOME;
  process.env.WALLET_CLI_HOME = root;
  const out: string[] = [];
  const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out.push(String(chunk));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    const code = await main(["node", "wallet-cli", ...args]);
    return { code, out: out.join("") };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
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
});
