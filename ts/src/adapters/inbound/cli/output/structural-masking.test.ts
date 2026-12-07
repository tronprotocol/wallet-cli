import { afterEach, describe, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { TextFormatters } from "../render/index.js";
import type { TextFormatter } from "../contracts/index.js";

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
async function run(
  config: string,
  args: string[],
  home = tempHome(config),
): Promise<{ code: number; out: string }> {
  const previous = process.env.WALLET_CLI_HOME;
  process.env.WALLET_CLI_HOME = home;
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

interface ShellCase {
  output: "json" | "text";
  credential: string;
  data: object;
  path?: string[];
  family?: "tron" | "evm";
  plugin?: boolean;
  terminal?: boolean;
  formatText?: TextFormatter;
}

// The CLI shell, with one chain command at `path` that returns `data` and `credential` configured.
async function shellResult({
  output,
  credential,
  data,
  path = ["tx", "sign"],
  family = "tron",
  plugin = false,
  terminal = true,
  formatText,
}: ShellCase): Promise<string> {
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
  const formatter = createOutputFormatter(output, streams, Date.now(), terminal);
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
      ...(formatText ? { formatText } : {}),
    },
    family,
    { run: async () => data },
  );
  const shellOpts = {
    registry,
    globals: {
      output,
      verbose: false,
      network: family === "tron" ? "tron:728126428" : "eip155:1",
    },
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

const dataOf = <T>(frame: string) => (JSON.parse(frame) as { data: T }).data;

describe("JSON keeps the protocol fields of a TRON transaction and masks the rest", () => {
  const TX_ID = "0123beef4567";
  const signedJson = {
    kind: "sign",
    mode: "sign-only",
    signed: {
      txID: TX_ID,
      raw_data: { ref_block_hash: "beef", note: "beef annotation" },
      raw_data_hex: "0a02beef",
      signature: ["beefbeef"],
      raw: "beef raw",
      hash: "beef hash",
      visible: false,
    },
    address: "T1",
    txId: TX_ID,
  };

  it("keeps txID, raw_data_hex and signature, and masks raw_data, raw, hash and the receipt txId", async () => {
    const data = dataOf<typeof signedJson>(
      await shellResult({ output: "json", credential: "beef", data: signedJson }),
    );
    expect(data.signed).toEqual({
      txID: TX_ID,
      raw_data: { ref_block_hash: "********", note: "******** annotation" },
      raw_data_hex: "0a02beef",
      signature: ["beefbeef"],
      raw: "******** raw",
      hash: "******** hash",
      visible: false,
    });
    expect(data.txId).toBe("0123********4567");
  });

  it("masks every field of the same result from a plugin", async () => {
    const out = await shellResult({
      output: "json",
      credential: "beef",
      data: signedJson,
      plugin: true,
    });
    expect(out).not.toContain("beef");
  });

  it("keeps an artifact of 7,000 strings", async () => {
    const signature = Array.from({ length: 7000 }, (_, i) => `beef${i}`);
    const data = { ...signedJson, signed: { ...signedJson.signed, signature } };
    const json = await shellResult({ output: "json", credential: "beef", data });
    expect(dataOf<typeof data>(json).signed.signature).toEqual(signature);
  });

  it("keeps the TRON hex of a build-only result whose mode equals the credential", async () => {
    const data = {
      kind: "send",
      mode: "build-only",
      hex: "0a02build-only",
      tx: {
        txID: "abbuild-only",
        raw_data: { note: "build-only" },
        raw_data_hex: "0a02build-only",
      },
    };
    const json = dataOf<Record<string, unknown>>(
      await shellResult({ output: "json", credential: "build-only", data, path: ["tx", "send"] }),
    );
    expect(json).toEqual({
      kind: "send",
      mode: "********",
      hex: "0a02build-only",
      tx: { txID: "abbuild-only", raw_data: { note: "********" }, raw_data_hex: "0a02build-only" },
    });
  });
});

describe("JSON keeps an EVM signed transaction on an EVM command only", () => {
  const signed = {
    kind: "sign",
    mode: "sign-only",
    signed: { raw: "0xbeef", hash: "0xbeef" },
    hex: "0xbeef",
  };

  it("keeps raw, hash and hex on EVM", async () => {
    const out = await shellResult({
      output: "json",
      credential: "beef",
      data: signed,
      family: "evm",
    });
    expect(dataOf<typeof signed>(out)).toEqual(signed);
  });

  it("masks an artifact of a command that declares none", async () => {
    const out = await shellResult({
      output: "json",
      credential: "beef",
      data: signed,
      family: "evm",
      path: ["block"],
    });
    expect(out).not.toContain("beef");
  });
});

describe("JSON keeps the shape the serializer writes", () => {
  const data = () => ({
    buffer: Buffer.from([0, 7]),
    bytes: Uint8Array.from([0, 7]),
    big: 7123n,
    keyed: { toJSON: (key: string) => `key ${key}` },
  });
  const expected = {
    buffer: { type: "Buffer", data: [0, 7] },
    bytes: "0007",
    big: "7123",
    keyed: "key keyed",
  };

  it.each(["", "unrelated"])(
    "writes Buffer, Uint8Array, bigint and keyed toJSON as before (credential %j)",
    async (credential) => {
      const out = await shellResult({ output: "json", credential, data: data(), path: ["block"] });
      expect(dataOf(out)).toEqual(expected);
    },
  );

  it("masks a bigint's decimal string that equals a credential", async () => {
    const out = await shellResult({
      output: "json",
      credential: "7123",
      data: data(),
      path: ["block"],
    });
    expect(dataOf(out)).toEqual({ ...expected, big: "********" });
  });
});

describe("text is rendered from the real result and masked as text", () => {
  const built = {
    kind: "send",
    mode: "build-only",
    hex: "0a02build-only",
    tx: { txID: "ab", raw_data: {}, raw_data_hex: "0a02build-only" },
    fee: { feeModel: "tron-resource" },
  };

  it("writes the bare hex of a redirected build-only result whose mode equals the credential", async () => {
    const out = await shellResult({
      output: "text",
      credential: "build-only",
      data: built,
      path: ["tx", "send"],
      terminal: false,
      formatText: TextFormatters.txReceipt as TextFormatter,
    });
    expect(out).toBe("0a02build-only\n");
  });

  it("renders the build-only receipt at a terminal and masks it as text", async () => {
    const out = await shellResult({
      output: "text",
      credential: "build-only",
      data: built,
      path: ["tx", "send"],
      formatText: TextFormatters.txReceipt as TextFormatter,
    });
    expect(out).toContain("Built");
    expect(out).not.toContain("Sent");
    expect(out).not.toContain("build-only");
  });

  it("renders a TRON block when the credential is the family name", async () => {
    const block = {
      block: { blockID: "00ab", block_header: { raw_data: { number: 1 } } },
      number: 1234567,
      timestampMs: 1722925264000,
      transactionCount: 2,
    };
    const out = await shellResult({
      output: "text",
      credential: "tron",
      data: block,
      path: ["block"],
      formatText: TextFormatters.block,
    });
    expect(out).toContain("1,234,567");
    expect(out).not.toContain("tron");
  });

  it("masks a signed receipt as text, its signature included", async () => {
    const signature = Array.from({ length: 7000 }, (_, i) => `beef${i}`);
    const out = await shellResult({
      output: "text",
      credential: "beef",
      data: {
        kind: "sign",
        mode: "sign-only",
        signed: { txID: "0123beef4567", signature },
        txId: "0123beef4567",
      },
    });
    expect(out).toContain("0123********4567");
    expect(out).not.toContain("beef");
  });
});

// A home with `config` and an installed plugin `cap` whose module body is `register`.
function installCap(config: string, register: string): string {
  const home = tempHome(config);
  const version = join(home, "plugins", "cap", "versions", "1.0.0-aaaaaaaaaaaa");
  mkdirSync(version, { recursive: true });
  writeFileSync(
    join(version, "index.mjs"),
    `const sdk = globalThis[Symbol.for("wallet-cli.plugin-sdk")];
    export function register(host) { ${register} }`,
  );
  writeFileSync(
    join(home, "plugins", "cap", "active.json"),
    JSON.stringify({
      schema: 2,
      name: "cap",
      version: "1.0.0",
      sdkVersion: "^1.0.0",
      groups: [{ name: "cap", summary: "cap", families: [] }],
      credentials: [{ key: "capKey", summary: "cap key" }],
      entry: "versions/1.0.0-aaaaaaaaaaaa/index.mjs",
      source: { type: "registry", spec: "cap@1.0.0", registry: "https://registry.npmjs.org" },
      entrySha256: "",
      installedAt: "2026-12-07T00:00:00.000Z",
    }),
  );
  return home;
}

const capCommand = (extra: string) =>
  `host.command({ path: ["cap", "show"], network: "none", wallet: "none", auth: "none",
    fields: sdk.cli.z.object({}), examples: [], ${extra} });`;

describe("an installed plugin's text formatter", () => {
  it("is masked when it prints a value it captured", async () => {
    const config = `capKey: "inert-marker-77"\n`;
    const home = installCap(
      config,
      `const captured = host.services.config.credential("capKey");
      ${capCommand(`formatText: () => "captured " + captured, run: async () => ({ shown: true })`)}`,
    );
    const { code, out } = await run(config, ["cap", "show"], home);
    expect(code).toBe(0);
    expect(out).toContain("captured ********");
    expect(out).not.toContain("inert-marker-77");
  });
});

describe("a JSON result with an unrelated credential is written as the serializer wrote it", () => {
  const config = `capKey: "inert-marker-77"\n`;

  it("keeps number tokens a JavaScript number cannot hold", async () => {
    const home = installCap(
      config,
      capCommand(
        `run: async () => ({ big: JSON.rawJSON("9223372036854775807"), huge: JSON.rawJSON("1e400") })`,
      ),
    );
    const { code, out } = await run(config, ["cap", "show", "-o", "json"], home);
    expect(code).toBe(0);
    expect(out).toContain('"data":{"big":9223372036854775807,"huge":1e400}');
  });

  it("masks a result 2,400 levels deep", async () => {
    const home = installCap(
      config,
      capCommand(`run: async () => {
        let value = { leaf: "inert-marker-77" };
        for (let i = 0; i < 2400; i++) value = { k: value };
        return value;
      }`),
    );
    const { code, out } = await run(config, ["cap", "show", "-o", "json"], home);
    expect(code).toBe(0);
    expect(out).toContain('{"leaf":"********"}');
    expect(out.split('{"k":').length - 1).toBe(2400);
  });
});
