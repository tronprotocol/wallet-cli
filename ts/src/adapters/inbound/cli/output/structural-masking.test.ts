import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { buildCli, type ShellOptions } from "../shell/index.js";
import type { SessionRef } from "../contracts/index.js";
import { CommandRegistry } from "../registry/index.js";
import { CapabilityRegistry } from "../../../../application/services/capability/index.js";
import { TargetResolver } from "../../../../application/services/target/index.js";
import { StreamManager } from "../stream/index.js";
import { createOutputFormatter } from "./index.js";
import { ConfigLoader, NetworkRegistry } from "../../../outbound/config/index.js";
import { CommandDeadline } from "../../../../application/services/command-deadline.js";
import { Prompter } from "../input/prompt/index.js";
import { SecretResolver } from "../input/secret/index.js";
import { main } from "../../../../bootstrap/runner.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function tempHome(config?: string): string {
  const home = mkdtempSync(join(tmpdir(), "wcli-mask-"));
  homes.push(home);
  if (config !== undefined) {
    writeFileSync(join(home, "config.yaml"), config);
    chmodSync(join(home, "config.yaml"), 0o600);
  }
  return home;
}

// The whole CLI, as a process runs it, in a home whose config holds the given credentials.
async function run(config: string, args: string[]): Promise<{ code: number; out: string }> {
  const previous = process.env.WALLET_CLI_HOME;
  process.env.WALLET_CLI_HOME = tempHome(config);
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

describe("a JSON result keeps its member names and value types", () => {
  it("keeps the success member when a credential is the word success", async () => {
    const { code, out } = await run(`tronlinkSecretId: "success"\n`, ["config", "-o", "json"]);
    expect(code).toBe(0);
    const env = JSON.parse(out) as Record<string, unknown>;
    expect(env.success).toBe(true);
    expect((env.data as Record<string, unknown>).tronlinkSecretId).toBe("********");
  });

  it("keeps two member names apart that masking would make equal", async () => {
    const { out } = await run(`tronlinkSecretId: "Id"\ntronlinkSecretKey: "Key"\n`, [
      "config",
      "-o",
      "json",
    ]);
    const data = (JSON.parse(out) as { data: Record<string, unknown> }).data;
    expect(data.tronlinkSecretId).toBe("********");
    expect(data.tronlinkSecretKey).toBe("********");
  });

  it("keeps success true when a credential is true", async () => {
    const { out } = await run(`tronlinkSecretId: "true"\n`, ["config", "-o", "json"]);
    expect((JSON.parse(out) as { success: unknown }).success).toBe(true);
  });

  it("masks all of encoding convert, which is not an artifact, in JSON and text alike", async () => {
    const json = await run(`tronlinkSecretId: "beef"\n`, [
      "encoding",
      "convert",
      "deadbeef0102",
      "-o",
      "json",
    ]);
    expect(json.code).toBe(0);
    expect(json.out).not.toContain("beef");
    expect(json.out).toContain("dead********0102");
    const text = await run(`tronlinkSecretId: "beef"\n`, ["encoding", "convert", "deadbeef0102"]);
    expect(text.out).not.toContain("beef");
    expect(text.out).toContain("dead********0102");
  });
});

// A shell whose `tx sign` (TRON) or plugin command returns `data`, with `credential` configured.
async function shellResult(
  output: "json" | "text",
  credential: string,
  data: object,
  path = ["tx", "sign"],
  plugin = false,
): Promise<string> {
  const out: string[] = [];
  const streams = new StreamManager(
    output,
    false,
    (s) => out.push(s),
    () => {},
    undefined,
    [credential],
  );
  const config = ConfigLoader.load({ WALLET_CLI_HOME: tempHome() });
  const networkRegistry = new NetworkRegistry(config);
  const formatter = createOutputFormatter(output, streams, Date.now(), true);
  const prompter = new Prompter({
    isTTY: () => false,
    question: async () => "",
    readKey: async () => ({ name: "return" }),
    write() {},
    beginRaw() {},
    endRaw() {},
  } as never);
  const secrets = new SecretResolver(streams, {}, prompter);
  if (plugin) formatter.attribute({ name: "demo", version: "1.0.0" });
  const registry = new CommandRegistry();
  registry.addChain(
    {
      path,
      network: "optional",
      wallet: "none",
      auth: "none",
      examples: [],
      baseFields: z.object({}),
    },
    "tron",
    { run: async () => data },
  );
  const shellOpts = {
    registry,
    globals: { output, verbose: false, network: "tron:728126428" },
    deps: {
      config,
      deadline: new CommandDeadline(0),
      networkRegistry,
      streams,
      secrets,
      accounts: {},
      prompter,
      formatter,
    },
    targetResolver: new TargetResolver({ networkRegistry, keystore: {} as never }),
    caps: new CapabilityRegistry(),
    streams,
    formatter,
    session: {} as SessionRef,
  } as unknown as ShellOptions;
  await buildCli(shellOpts).parseAsync(path);
  return out.join("");
}

describe("the artifact of a core command is written as it is; the rest is masked", () => {
  const TX_ID = "0123beef4567";
  const signedJson = {
    kind: "sign",
    mode: "sign-only",
    signed: {
      txID: TX_ID,
      raw_data: { ref_block_hash: "beef" },
      raw_data_hex: "0a02beef",
      signature: ["beefbeef"],
      visible: false,
      note: "relayed by beef service",
    },
    address: "T1",
    txId: TX_ID,
  };

  it("keeps the signed protocol fields and masks the receipt txId and other members", async () => {
    const out = await shellResult("json", "beef", signedJson);
    const data = (JSON.parse(out) as { data: typeof signedJson }).data;
    expect(data.signed).toEqual({ ...signedJson.signed, note: "relayed by ******** service" });
    expect(data.txId).toBe("0123********4567");
  });

  it("masks every field of the same result from a plugin", async () => {
    const out = await shellResult("json", "beef", signedJson, ["tx", "sign"], true);
    expect(out).not.toContain("beef");
  });

  it("keeps an artifact of 7,000 strings in JSON and text", async () => {
    const signature = Array.from({ length: 7000 }, (_, i) => `beef${i}`);
    const data = { ...signedJson, signed: { ...signedJson.signed, signature } };
    const json = await shellResult("json", "beef", data);
    expect((JSON.parse(json) as { data: typeof data }).data.signed.signature).toEqual(signature);
    const text = await shellResult("text", "beef", data);
    expect(text).toContain("beef6999");
    expect(text).toContain("0123********4567");
    expect(text).toContain("relayed by ******** service");
  });
});
