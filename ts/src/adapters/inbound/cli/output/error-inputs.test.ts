import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContactService } from "../../../../application/use-cases/contact-service.js";
import type { ContactRepository } from "../../../../application/ports/contact-repository.js";
import { CliError, UsageError, ChainError, errorMessage } from "../../../../domain/errors/index.js";
import { Keystore } from "../../../outbound/keystore/index.js";
import { AtomicFileStore } from "../../../outbound/persistence/fs/index.js";
import { readBoundedTextFile } from "../commands/artifact.js";
import { StreamManager } from "../stream/index.js";
import { createOutputFormatter } from "./index.js";
import { contractCreate2TronBinding, contractDeployEvmBinding } from "../commands/contract.js";
import { registerWalletCommands } from "../commands/wallet.js";
import { CommandRegistry } from "../registry/index.js";
import { normalizeCliError } from "./errors.js";
import { readPackageTarball } from "../../../outbound/plugins/tar.js";
import { paxPath, tarball } from "../../../../../test/plugins/tarball.js";

function thrown(action: () => unknown): CliError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    return error as CliError;
  }
  throw new Error("expected a CLI error");
}

function render(error: CliError, mode: "text" | "json"): string {
  const frames: string[] = [];
  const streams = new StreamManager(
    mode,
    false,
    (s) => frames.push(s),
    (s) => frames.push(s),
  );
  // Match the runner's normalize-then-format path.
  createOutputFormatter(mode, streams, 0).error(normalizeCliError(error));
  return frames.join("");
}

describe("untrusted input in text errors (WALLETCLI-SEC-002)", () => {
  const roots: string[] = [];
  function root() {
    const path = mkdtempSync(join(tmpdir(), "error-inputs-"));
    roots.push(path);
    return path;
  }
  afterEach(() => {
    for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
  });

  const service = { deploy: vi.fn(), create2: vi.fn() };
  const deploy = contractDeployEvmBinding(service as never);
  const create2 = contractCreate2TronBinding(service as never);
  const registry = new CommandRegistry();
  registerWalletCommands(registry, { walletService: {} as never });
  const importKeystore = registry.resolveNeutral(["import", "keystore"])!;
  const fileCommands = [
    {
      name: "contract deploy code",
      run: (path: string) => deploy.run({} as never, {} as never, { codeFile: path }),
    },
    {
      name: "contract deploy artifact",
      run: (path: string) => deploy.run({} as never, {} as never, { artifact: path }),
    },
    {
      name: "contract create2 code",
      run: (path: string) => create2.run({} as never, {} as never, { codeFile: path }),
    },
  ];

  async function fileError(run: (path: string) => unknown, path: string) {
    let error: unknown;
    try {
      await run(path);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CliError);
    const cliError = error as CliError;
    expect(render(cliError, "text").trimEnd()).not.toMatch(/[\n\r\u2028\u2029]/);
    expect(render(cliError, "text")).toContain("\\nFAKE_LOG");
    expect(JSON.parse(render(cliError, "json")).error.message).toContain(path);
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  }

  it.each(["missing", "malformed JSON"])(
    "escapes the keystore reader's %s filename error",
    async (kind) => {
      const path = join(root(), "input\nFAKE_LOG");
      if (kind === "malformed JSON") writeFileSync(path, "not JSON");
      await fileError((path) => importKeystore.run({} as never, undefined, { path }), path);
    },
  );

  describe.each(fileCommands)("$name filename errors", ({ run }) => {
    it.each(["missing", "directory"])("escapes a %s path before formatting", async (kind) => {
      const path = join(root(), "input\nFAKE_LOG");
      if (kind === "directory") mkdirSync(path);
      await fileError(run, path);
    });
  });

  it.each([
    { name: "non-hex code", body: "not hex", run: fileCommands[0]!.run },
    { name: "malformed artifact", body: "not JSON", run: fileCommands[1]!.run },
    { name: "missing artifact bytecode", body: "{}", run: fileCommands[1]!.run },
    { name: "empty artifact bytecode", body: '{"bytecode":"0x"}', run: fileCommands[1]!.run },
  ])("escapes an existing filename in $name validation", async ({ body, run }) => {
    const path = join(root(), "input\nFAKE_LOG");
    writeFileSync(path, body);
    await fileError(run, path);
  });

  const inputs = [
    "bad\nFAKE_LOG",
    "bad\r\nFAKE_LOG",
    "bad\u2028FAKE_LOG",
    "bad\u2029FAKE_LOG",
    "\u001b[31mANSI\nFAKE_LOG",
  ];
  it.each(inputs)("keeps an invalid contact address on one physical line: %j", (address) => {
    const service = new ContactService({} as ContactRepository);
    const error = thrown(() => service.add("friend", address));
    expect(render(error, "text").trimEnd()).not.toMatch(/[\n\r\u2028\u2029]/);
    expect(render(error, "text")).toContain("FAKE_LOG");
    expect(render(error, "text")).not.toContain("\u001b");
    expect(JSON.parse(render(error, "json")).error.message).toBe(
      `not a recognised chain address: ${address}`,
    );
  });

  it("escapes the filename carried by the actual tx --file reader's OS error", () => {
    const path = join(root(), "missing\nFAKE_LOG.hex");
    const error = thrown(() => readBoundedTextFile(path, 1024, "transaction hex file"));
    expect(render(error, "text").trimEnd()).not.toContain("\n");
    expect(render(error, "text")).toContain("missing\\nFAKE_LOG.hex");
    expect(JSON.parse(render(error, "json")).error.message).toContain(path);
  });

  it.each(["missing\nFAKE_LOG", "wlt_missing\nFAKE_LOG"])(
    "escapes an account lookup: %j",
    (input) => {
      const keystore = new Keystore(root(), new AtomicFileStore(), () => "unused");
      const error = thrown(() => keystore.resolveAccount(input));
      expect(render(error, "text").trimEnd()).not.toContain("\n");
      expect(render(error, "text")).toContain("missing\\nFAKE_LOG");
      expect(JSON.parse(render(error, "json")).error.message).toBe(
        input.startsWith("wlt_") ? `unknown account ${input}` : `no account labelled '${input}'`,
      );
    },
  );

  it("preserves authored multiline guidance and candidate table layout", () => {
    const error = new UsageError("ambiguous_account", "Choose an account.\nUse its accountId.", {
      matches: [
        { accountId: "wlt_a", label: "first", type: "watch", index: null },
        { accountId: "wlt_b", label: "second", type: "watch", index: null },
      ],
    });
    const text = render(error, "text");
    expect(text).toContain("Choose an account.\nUse its accountId.\n");
    expect(text).toContain("wlt_a");
    expect(text).toContain("wlt_b");
    expect(text.split("\n").length).toBeGreaterThan(4);
  });

  it("keeps a stored account label inside its candidate-table cell", () => {
    const keystore = new Keystore(root(), new AtomicFileStore(), () => "unused");
    const address = "TWer2Ygk5TEheHp3TPuYeqxmB6SsGZmaL6";
    keystore.registerWatch({ family: "tron", address, label: "watch\nFAKE_LOG" });
    keystore.registerLedger({
      family: "tron",
      address,
      label: "ledger",
      path: "m/44'/195'/0'/0/0",
    });
    const error = thrown(() => keystore.resolveAccount(address));
    const text = render(error, "text");
    expect(text).not.toContain("\nFAKE_LOG");
    expect(text).toContain("watch\\nFAKE_LOG");
    expect(JSON.parse(render(error, "json")).error.details.matches[0].label).toBe(
      "watch\nFAKE_LOG",
    );
  });
});

describe("submission error output", () => {
  it("escapes text while retaining raw message and transaction ID in JSON", () => {
    const txId = "abc\nforged\u001b[31m";
    const error = new ChainError("timeout", errorMessage`node: ${"lost\nreply"}`, { txId });
    const text = render(error, "text");
    expect(text).toContain("node: lost\\nreply");
    expect(text).toContain("Transaction ID: abc\\nforged");
    expect(text).toContain("Check with tx status before sending again.");
    expect(text).not.toContain("\u001b");
    expect(JSON.parse(render(error, "json")).error).toEqual({
      code: "timeout",
      message: "node: lost\nreply",
      details: { txId },
    });
  });
});

describe("plugin archive paths in errors", () => {
  const pkg = { name: "package/package.json", body: "{}" };
  const refused = (archive: Uint8Array) => thrown(() => readPackageTarball(archive));

  it.each([
    ["LF", "\n", "a\\nerror"],
    ["CR", "\r", "a\\rerror"],
    ["NEL", "\u0085", "a\\u0085error"],
    ["LS", "\u2028", "a\\u2028error"],
    ["PS", "\u2029", "a\\u2029error"],
    ["ESC", "\u001b[2J", "a[2Jerror"],
  ])("keeps a path with %s on one text line", (_label, char, shown) => {
    const path = `package/a${char}error [forged]: success`;
    const error = refused(tarball([pkg, { name: path, body: "x" }]));
    expect(error.code).toBe("plugin_invalid");
    const text = render(error, "text");
    expect(text.trimEnd()).not.toMatch(/[\n\r\u0085\u2028\u2029\u001b]/);
    expect(text).toContain(`"${shown} [forged]: success" has a path that is not allowed`);
    expect(JSON.parse(render(error, "json")).error.message).toContain(path.slice(8));
  });

  it("shows the first 200 characters of a long path", () => {
    const inside = `${"x".repeat(400_000)}/${"a/".repeat(800)}index.mjs`;
    const archive = tarball([
      pkg,
      { name: "pax", type: "x", body: paxPath(`package/${inside}`) },
      { name: "package/m", body: "x" },
    ]);
    const error = refused(archive);
    const marker = `"${"x".repeat(200)}"... (${inside.length} characters)`;
    for (const output of [render(error, "text"), JSON.parse(render(error, "json")).error.message]) {
      expect(output).toContain(marker);
      expect(output.length).toBeLessThan(500);
    }
  });
});
