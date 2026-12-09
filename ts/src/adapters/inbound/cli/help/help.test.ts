import { describe, it, expect } from "vitest";
import { z } from "zod";
import { HelpService } from "./index.js";
import { CommandRegistry } from "../registry/index.js";
import type { ChainSpec, FamilyBinding, StreamManager } from "../contracts/index.js";
import {
  txBroadcastSpec,
  txBroadcastTronBinding,
  txSendSpec,
  txSendTronBinding,
  txTronLinkMultisigSpec,
} from "../commands/tx.js";
import { messageSignSpec } from "../commands/shared.js";
import { registerContactCommands } from "../commands/contact.js";
import { ciEnum } from "../arity/index.js";
import { UsageError } from "../../../../domain/errors/index.js";
import type { ContactService } from "../../../../application/use-cases/contact-service.js";
import { registerPlugin } from "../../../../bootstrap/plugins/host.js";
import { CapabilityRegistry } from "../../../../application/services/capability/index.js";
import { ErrorCodeTable } from "../../../../domain/errors/codes.js";
import type { HostServices } from "../../../../plugin-sdk/host-services.js";

function makeStream(): StreamManager & { last: string | undefined } {
  const s: any = {
    last: undefined,
    result(text: string) {
      s.last = text;
    },
    diagnostic() {},
    errorLine() {},
    event() {},
    readStdinOnce: () => "",
    warnings: () => [],
  };
  return s;
}

function chainSpec(path: string[], shape: z.ZodRawShape): ChainSpec {
  return {
    path,
    network: "optional",
    wallet: "none",
    auth: "none",
    baseFields: z.object(shape),
    examples: [],
  };
}

function build(): { help: HelpService; stream: ReturnType<typeof makeStream> } {
  const reg = new CommandRegistry();
  reg.addChain(chainSpec(["block"], { number: z.string().optional() }), "tron", {
    run: async () => ({}),
  });
  reg.addChain(chainSpec(["tx", "info"], { txid: z.string().min(1) }), "tron", {
    run: async () => ({}),
  });
  reg.addChain(chainSpec(["tx", "send"], { to: z.string() }), "tron", { run: async () => ({}) });
  const stream = makeStream();
  const help = new HelpService(reg, stream, "9.9.9");
  return { help, stream };
}

describe("HelpService --json-schema", () => {
  it("emits a multi-segment chain leaf's own input schema (not the catalog)", () => {
    const { help, stream } = build();
    help.handleMeta(["tx", "info", "--json-schema"]);
    const out = JSON.parse(stream.last!);
    expect(out.properties).toHaveProperty("txid");
    expect(out).not.toHaveProperty("commands");
  });

  it("still emits a single-segment chain leaf's input schema", () => {
    const { help, stream } = build();
    help.handleMeta(["block", "--json-schema"]);
    const out = JSON.parse(stream.last!);
    expect(out.properties).toHaveProperty("number");
    expect(out).not.toHaveProperty("commands");
  });

  it("emits the machine catalog for a group head with no bare command", () => {
    const { help, stream } = build();
    help.handleMeta(["tx", "--json-schema"]);
    const out = JSON.parse(stream.last!);
    expect(out).toHaveProperty("commands");
  });

  it("scopes a concrete chain command schema to the addressed family", () => {
    const reg = new CommandRegistry();
    const spec = chainSpec(["tx", "send"], { to: z.string() });
    reg.addChain(spec, "tron", {
      run: async () => ({}),
      fields: z.object({ feeLimit: z.string() }),
    });
    reg.addChain(spec, "evm", {
      run: async () => ({}),
      fields: z.object({ gasLimit: z.string() }),
    });
    const stream = makeStream();

    new HelpService(reg, stream, "9.9.9").handleMeta(["evm", "tx", "send", "--json-schema"]);

    const out = JSON.parse(stream.last!);
    expect(out.properties).toHaveProperty("to");
    expect(out.properties).toHaveProperty("gasLimit");
    expect(out.properties).not.toHaveProperty("feeLimit");
  });

  it("scopes the family catalog's input schemas to that family", () => {
    const reg = new CommandRegistry();
    const spec = chainSpec(["tx", "send"], { to: z.string() });
    reg.addChain(spec, "tron", {
      run: async () => ({}),
      fields: z.object({ feeLimit: z.string() }),
    });
    reg.addChain(spec, "evm", {
      run: async () => ({}),
      fields: z.object({ gasLimit: z.string() }),
    });
    const stream = makeStream();

    new HelpService(reg, stream, "9.9.9").handleMeta(["evm", "--json-schema"]);

    const command = JSON.parse(stream.last!).commands.find(
      (c: { id: string }) => c.id === "tx.send",
    );
    expect(command.inputSchema.properties).toHaveProperty("to");
    expect(command.inputSchema.properties).toHaveProperty("gasLimit");
    expect(command.inputSchema.properties).not.toHaveProperty("feeLimit");
  });
});

describe("shipped exclusive groups actually render", () => {
  // Family-specific flags require the real binding.
  function optionsOf(spec: ChainSpec, binding?: FamilyBinding): string[] {
    const reg = new CommandRegistry();
    reg.addChain(spec, "tron", binding ?? { run: async () => ({}) });
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta([...spec.path, "--help"]);
    const lines = (stream.last ?? "").split("\n");
    return lines.slice(lines.indexOf("Options:") + 1, lines.indexOf("Global options:"));
  }

  it("renders both of tx send's groups, with the right requirement wording", () => {
    const out = optionsOf(txSendSpec, txSendTronBinding({} as never));
    expect(out).toContain("  Exactly one of these — the amount to send:");
    expect(out).toContain(
      "  At most one of these — which asset to send; omit for the network's native coin:",
    );
    const amount = out[out.indexOf("  Exactly one of these — the amount to send:") + 1]!;
    expect(amount).toContain("--amount");
    expect(out[out.indexOf("  Exactly one of these — the amount to send:") + 2]).toContain(
      "--raw-amount",
    );
  });

  it("renders message sign's group, pairing the inline flag with its stdin channel", () => {
    const out = optionsOf(messageSignSpec);
    expect(out[0]).toBe("  Exactly one of these — the message to sign:");
    expect(out.slice(1, 3).map((l) => l.trim().split(" ")[0])).toEqual([
      "--message",
      "--message-stdin",
    ]);
    expect(out[1]).not.toContain("[optional]");
  });

  it("renders tx broadcast's group including the stdin channel flag", () => {
    const out = optionsOf(txBroadcastSpec, txBroadcastTronBinding({} as never));
    expect(out[0]).toBe("  Exactly one of these — the signed transaction to broadcast:");
    expect(out.slice(1, 5).map((l) => l.trim().split(" ")[0])).toEqual([
      "--transaction",
      "--tx-stdin",
      "--hex",
      "--file",
    ]);
    expect(out[1]).toContain("(TRON only)");
    expect(out[2]).toContain("(TRON only)");
    expect(out[1]).not.toContain("[optional]");
    expect(out[3]).not.toContain("(TRON only)");
    expect(out[4]).not.toContain("(TRON only)");
  });

  it("renders tx multisig's mode group, keeping the members optional", () => {
    const out = optionsOf(txTronLinkMultisigSpec);
    expect(out[0]).toBe("  At most one of these — which mode to run; omit all three to list:");
    expect(out.slice(1, 4).map((l) => l.trim().split(" ")[0])).toEqual([
      "--create",
      "--sign",
      "--watch",
    ]);
    for (const line of out.slice(1, 4)) expect(line).toContain("[optional");
    expect(out.filter((l) => l.includes("--hex") || l.includes("--file"))).toHaveLength(2);
  });
});

// A plugin group whose commands serve TRON only, as an installed plugin declares it.
function withPluginGroup(reg: CommandRegistry): CommandRegistry {
  reg.addGroup({
    name: "demo",
    summary: "Demo plugin commands",
    description: "Demo plugin commands.",
    families: ["tron"],
  });
  return reg;
}

describe("root help family tags", () => {
  function rootRow(name: string): string {
    const stream = makeStream();
    new HelpService(withPluginGroup(new CommandRegistry()), stream, "0.0.0").handleMeta(["--help"]);
    return (stream.last ?? "").split("\n").find((l) => l.trimStart().startsWith(`${name} `)) ?? "";
  }

  it("leaves chain untagged, because chain node / chain prices serve EVM too", () => {
    expect(rootRow("chain")).not.toMatch(/\(TRON only\)$/);
  });

  it("still tags the groups that really are TRON-only", () => {
    for (const group of ["permission", "demo", "stake", "vote", "reward"]) {
      expect(rootRow(group)).toMatch(/\(TRON only\)$/);
    }
  });

  it("leaves family-neutral groups untagged", () => {
    for (const group of ["contract", "message", "block"]) {
      expect(rootRow(group)).not.toMatch(/\(TRON only\)$/);
    }
  });
});

describe("root help Plugin Commands section", () => {
  type Group = { name: string; summary: string; families: ("tron" | "evm")[] };
  function rootHelp(groups: Group[]): string {
    const reg = new CommandRegistry();
    for (const g of groups) reg.addGroup({ ...g, description: `${g.summary}.` });
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["--help"]);
    return stream.last ?? "";
  }
  function section(text: string, title: string): string[] {
    const lines = text.split("\n");
    const start = lines.indexOf(title);
    if (start < 0) return [];
    const end = lines.indexOf("", start);
    return lines.slice(start + 1, end < 0 ? undefined : end);
  }
  const CORE = ["Common Commands:", "Management Commands:", "Commands:"];
  const groups: Group[] = [
    {
      name: "zeta",
      summary: "A plugin group whose summary is longer than any core one",
      families: ["tron"],
    },
    { name: "alpha", summary: "Short", families: ["evm"] },
    { name: "mid", summary: "Neutral group", families: [] },
  ];

  it("has no section when no plugin group is registered", () => {
    expect(rootHelp([])).not.toContain("Plugin Commands:");
  });

  it("lists plugin groups in registration order between Management Commands and Commands", () => {
    const text = rootHelp(groups);
    const titles = text.split("\n").filter((l) => l.endsWith("Commands:"));
    expect(titles).toEqual([
      "Common Commands:",
      "Management Commands:",
      "Plugin Commands:",
      "Commands:",
    ]);
    expect(section(text, "Plugin Commands:").map((l) => l.trim().split(/\s+/)[0])).toEqual([
      "zeta",
      "alpha",
      "mid",
    ]);
    for (const name of ["zeta", "alpha", "mid"]) {
      expect(section(text, "Management Commands:").join("\n")).not.toMatch(
        new RegExp(`^  ${name}\\s`, "m"),
      );
    }
  });

  it("leaves the core sections byte-equal to the help with no plugin", () => {
    const none = rootHelp([]);
    const some = rootHelp(groups);
    for (const title of CORE) expect(section(some, title)).toEqual(section(none, title));
  });

  it("aligns the family tag per section and keeps one name column", () => {
    const text = rootHelp(groups);
    const tagAt = (line: string): number => line.indexOf("(");
    const plugin = section(text, "Plugin Commands:");
    const zeta = plugin.find((l) => l.trimStart().startsWith("zeta "))!;
    const alpha = plugin.find((l) => l.trimStart().startsWith("alpha "))!;
    expect(zeta).toMatch(/\(TRON only\)$/);
    expect(alpha).toMatch(/\(EVM only\)$/);
    expect(tagAt(alpha)).toBe(tagAt(zeta));
    const permission = section(text, "Management Commands:").find((l) =>
      l.trimStart().startsWith("permission "),
    )!;
    expect(tagAt(permission)).toBeLessThan(tagAt(zeta));
    const descAt = (line: string): number => line.search(/(?<=^ {2}\S+\s+)\S/);
    expect(descAt(zeta)).toBe(descAt(permission));
  });
});

describe("group help states what a command costs", () => {
  function groupHelp(group: string): string {
    const reg = withPluginGroup(new CommandRegistry());
    reg.addChain(chainSpec([group, "show"], {}), "tron", { run: async () => ({}) });
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta([group, "--help"]);
    return stream.last ?? "";
  }

  it("permission help explains the model and names the update fee", () => {
    const text = groupHelp("permission");
    expect(text).toMatch(/owner/i);
    expect(text).toMatch(/active/i);
    expect(text).toMatch(/witness/i);
    expect(text).toMatch(/100 TRX on mainnet/);
  });
});

describe("--json-schema catalog: exclusive groups", () => {
  function catalogEntry(spec: Partial<ChainSpec>): any {
    const reg = new CommandRegistry();
    reg.addChain(
      {
        path: ["demo"],
        network: "none",
        wallet: "none",
        auth: "none",
        examples: [],
        baseFields: z.object({ hex: z.string().optional(), file: z.string().optional() }),
        ...spec,
      } as ChainSpec,
      "tron",
      { run: async () => ({}) },
    );
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["--json-schema"]);
    return JSON.parse(stream.last!).commands.find((c: any) => c.id === "demo");
  }

  it("emits the declared groups on a chain command", () => {
    const entry = catalogEntry({ exclusive: [{ label: "the input", flags: ["hex", "file"] }] });
    expect(entry.exclusive).toEqual([{ label: "the input", flags: ["hex", "file"] }]);
  });

  it("omits the key entirely when the command declares no group", () => {
    expect(catalogEntry({})).not.toHaveProperty("exclusive");
  });

  it("carries tx multisig's real mode group, so an agent sees the constraint too", () => {
    const reg = new CommandRegistry();
    reg.addChain(txTronLinkMultisigSpec, "tron", { run: async () => ({}) });
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["--json-schema"]);
    const entry = JSON.parse(stream.last!).commands.find((c: any) => c.id === "tx.multisig");
    expect(entry.exclusive).toEqual([
      {
        label: "which mode to run; omit all three to list",
        flags: ["create", "sign", "watch"],
        select: "at-most-one",
      },
    ]);
  });
});

describe("HelpService ChainCommandDefinition", () => {
  it("renders one chain leaf and one family-keyed catalog entry", () => {
    const reg = new CommandRegistry();
    reg.addChain(
      {
        path: ["block"],
        network: "optional",
        wallet: "none",
        auth: "none",
        positionals: [{ field: "number" }],
        summary: "Get a block by number",
        examples: [],
        baseFields: z.object({ number: z.string().optional().describe("block number") }),
      },
      "tron",
      { run: async () => ({}) },
    );
    const stream = makeStream();
    const help = new HelpService(reg, stream, "9.9.9");

    help.handleMeta(["block", "--help"]);
    expect(stream.last).toContain("Get a block by number");
    expect(stream.last!.match(/^  number\s/gm)).toHaveLength(1);

    help.handleMeta(["--json-schema"]);
    const catalog = JSON.parse(stream.last!);
    expect(catalog.commands).toContainEqual(
      expect.objectContaining({ id: "block", families: ["tron"] }),
    );
  });
});

describe("Options: exclusive groups", () => {
  function renderOptions(spec: Partial<ChainSpec>, stdinFlags = false): string[] {
    const reg = new CommandRegistry();
    reg.addChain(
      {
        path: ["demo"],
        network: "none",
        wallet: "none",
        auth: "none",
        examples: [],
        ...(stdinFlags ? { stdin: "tx" as const } : {}),
        baseFields: z.object({
          hex: z.string().optional().describe("transaction hex"),
          file: z.string().optional().describe("file containing the hex"),
          dryRun: z.boolean().default(false).describe("estimate only"),
        }),
        ...spec,
      } as ChainSpec,
      "tron",
      { run: async () => ({}) },
    );
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["demo", "--help"]);
    const lines = (stream.last ?? "").split("\n");
    const start = lines.indexOf("Options:");
    return lines.slice(start + 1, lines.indexOf("Global options:"));
  }

  it("heads the group and drops the misleading per-member [optional] tag", () => {
    const out = renderOptions({
      exclusive: [{ label: "the transaction to inspect", flags: ["hex", "file"] }],
    });
    expect(out[0]).toBe("  Exactly one of these — the transaction to inspect:");
    expect(out[1]).toContain("--hex");
    expect(out[1]).not.toContain("[optional]");
    expect(out[2]).toContain("--file");
    expect(out[2]).not.toContain("[optional]");
  });

  it("keeps ungrouped options tagged, in their own block below the group", () => {
    const out = renderOptions({ exclusive: [{ label: "the input", flags: ["hex", "file"] }] });
    expect(out[3]).toBe("");
    expect(out[4]).toContain("--dry-run");
    expect(out[4]).toContain("[optional, default: false]");
  });

  it("orders members as declared and can include a --*-stdin channel flag", () => {
    const out = renderOptions(
      { exclusive: [{ label: "the input", flags: ["file", "tx-stdin", "hex"] }] },
      true,
    );
    expect(out.slice(1, 4).map((l) => l.trim().split(" ")[0])).toEqual([
      "--file",
      "--tx-stdin",
      "--hex",
    ]);
  });

  it("says 'At most one' and keeps the tags for a set that may be omitted", () => {
    const out = renderOptions({
      exclusive: [{ label: "which asset to send", flags: ["hex", "file"], select: "at-most-one" }],
    });
    expect(out[0]).toBe("  At most one of these — which asset to send:");
    expect(out[1]).toContain("[optional]");
    expect(out[2]).toContain("[optional]");
  });

  it("refuses to render a group that names an unknown flag", () => {
    expect(() =>
      renderOptions({ exclusive: [{ label: "the input", flags: ["hex", "fyle"] }] }),
    ).toThrow(/fyle/);
  });

  it("leaves options untouched when no group is declared", () => {
    const out = renderOptions({});
    expect(out.every((l) => !l.includes("Exactly one of these"))).toBe(true);
    expect(out[0]).toContain("[optional]");
  });
});

describe("Requires: master password line", () => {
  function renderAuthLine(spec: Partial<ChainSpec>): string {
    const reg = new CommandRegistry();
    reg.addChain(
      {
        path: ["demo"],
        network: "none",
        wallet: "none",
        auth: "required",
        baseFields: z.object({}),
        examples: [],
        ...spec,
      } as ChainSpec,
      "tron",
      { run: async () => ({}) },
    );
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["demo", "--help"]);
    return (stream.last ?? "").split("\n").find((l) => l.includes("master password")) ?? "";
  }

  it("says a non-interactive command never prompts", () => {
    expect(renderAuthLine({})).toContain("never prompts");
  });

  it("offers the TTY route only when the command opts into prompting", () => {
    expect(renderAuthLine({ interactive: true })).toContain("enter it interactively in a TTY");
    expect(renderAuthLine({ interactive: true })).not.toContain("never prompts");
  });

  it("describes mode-dependent authentication in terms of the password, not a lock state", () => {
    const line = renderAuthLine({ auth: "conditional" });
    expect(line).toContain("only when the selected mode signs");
    expect(line).toContain("other modes need no password");
    expect(line).not.toContain("locked");
  });
});

describe("help tags family-specific flags", () => {
  function twoFamilyHelp() {
    const reg = new CommandRegistry();
    const spec = chainSpec(["tx", "send"], {
      to: z.string().describe("recipient"),
      amount: z.string().optional().describe("amount to send"),
    });
    reg.addChain(spec, "tron", {
      run: async () => ({}),
      fields: z.object({ feeLimit: z.string().optional().describe("max TRX to burn") }),
    });
    reg.addChain(spec, "evm", {
      run: async () => ({}),
      fields: z.object({
        gasLimit: z.string().optional().describe("gas units"),
        maxFee: z.string().optional().describe("max fee in gwei"),
      }),
    });
    const stream = makeStream();
    new HelpService(reg, stream, "9.9.9").handleMeta(["tx", "send", "--help"]);
    return stream.last!;
  }

  it("lists both families' flags, however the network is set", () => {
    const out = twoFamilyHelp();
    expect(out).toContain("--fee-limit");
    expect(out).toContain("--gas-limit");
    expect(out).toContain("--max-fee");
  });

  it("marks each family-specific flag with its family, at the end of the line", () => {
    const line = (flag: string) =>
      twoFamilyHelp()
        .split("\n")
        .find((l) => l.includes(`${flag} `) || l.trimEnd().endsWith(flag))!;

    expect(line("--fee-limit").trimEnd()).toMatch(/\(TRON only\)$/);
    expect(line("--gas-limit").trimEnd()).toMatch(/\(EVM only\)$/);
    expect(line("--max-fee").trimEnd()).toMatch(/\(EVM only\)$/);
  });

  it("leaves a flag declared by every family untagged", () => {
    const reg = new CommandRegistry();
    const spec = chainSpec(["tx", "send"], { to: z.string().describe("recipient") });
    const shared = z.object({ memo: z.string().optional().describe("note") });
    reg.addChain(spec, "tron", { run: async () => ({}), fields: shared });
    reg.addChain(spec, "evm", { run: async () => ({}), fields: shared });
    const stream = makeStream();
    new HelpService(reg, stream, "9.9.9").handleMeta(["tx", "send", "--help"]);

    const memoLine = stream.last!.split("\n").find((l) => l.includes("--memo"))!;
    expect(memoLine).not.toMatch(/\((tron|evm)\)/);
  });

  it("leaves a base field untagged even when one family refines it", () => {
    const reg = new CommandRegistry();
    const spec = chainSpec(["tx", "send"], { to: z.string().describe("recipient") });
    reg.addChain(spec, "tron", {
      run: async () => ({}),
      fields: z.object({ to: z.string().min(34).describe("recipient") }),
    });
    reg.addChain(spec, "evm", { run: async () => ({}) });
    const stream = makeStream();
    new HelpService(reg, stream, "9.9.9").handleMeta(["tx", "send", "--help"]);

    const toLine = stream.last!.split("\n").find((l) => l.includes("--to "))!;
    expect(toLine).not.toMatch(/\((tron|evm)\)/);
  });

  it("leaves shared flags untagged", () => {
    const out = twoFamilyHelp();
    const toLine = out.split("\n").find((l) => l.includes("--to "))!;

    expect(toLine).not.toMatch(/\((tron|evm)\)/);
  });
});

describe("--json-schema describes the input a caller passes", () => {
  type Catalog = {
    commands: {
      id: string;
      usage: string;
      positionals?: string[];
      inputSchema: {
        required?: string[];
        properties: Record<string, { default?: unknown }>;
        additionalProperties?: unknown;
      };
    }[];
  };
  const catalogOf = (reg: CommandRegistry): Catalog => {
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["--json-schema"]);
    return JSON.parse(stream.last!);
  };
  const entry = (catalog: Catalog, id: string) => catalog.commands.find((c) => c.id === id)!;

  function coreRegistry(): CommandRegistry {
    const reg = new CommandRegistry();
    reg.addChain(
      chainSpec(["account", "history"], {
        address: z.string(),
        limit: z.number().int().default(20),
        dryRun: z.boolean().default(false),
      }),
      "tron",
      { run: async () => ({}) },
    );
    registerContactCommands(reg, {} as ContactService);
    return reg;
  }

  it("leaves a core option with a default out of required and keeps its default", () => {
    const schema = entry(catalogOf(coreRegistry()), "account.history").inputSchema;
    expect(schema.required).toEqual(["address"]);
    expect(schema.properties.limit!.default).toBe(20);
    expect(schema.properties.dryRun!.default).toBe(false);
  });

  function pluginSchema(fields: z.ZodObject<z.ZodRawShape>, kind: "chain" | "neutral" = "chain") {
    const reg = new CommandRegistry();
    const result = registerPlugin(
      {
        name: "demo",
        groups: [{ name: "demo", summary: "Demo commands", families: ["tron"] }],
        credentials: [],
      },
      (host) =>
        host.command({
          path: ["demo", "show"],
          ...(kind === "chain" ? { families: ["tron"] as const } : { network: "none" as const }),
          wallet: "none",
          auth: "none",
          fields,
          examples: [],
          run: async () => ({}),
        }),
      {
        commands: reg,
        capabilities: new CapabilityRegistry(),
        errorCodes: new ErrorCodeTable(),
        networks: [],
        services: { config: { credential: () => undefined } } as unknown as HostServices,
      },
    );
    expect(result).toEqual({ ok: true });
    return entry(catalogOf(reg), "demo.show").inputSchema;
  }

  it("leaves a plugin option with a default out of required and keeps its default", () => {
    const schema = pluginSchema(z.object({ value: z.string(), sign: z.boolean().default(false) }));
    expect(schema.required).toEqual(["value"]);
    expect(schema.properties.sign!.default).toBe(false);
  });

  it("keeps the default and values of a field that normalizes its input", () => {
    const schema = pluginSchema(
      z.object({ resource: ciEnum(["energy", "bandwidth"]).default("bandwidth") }),
    );
    expect(schema.properties.resource).toMatchObject({
      default: "bandwidth",
      enum: ["energy", "bandwidth"],
    });
  });

  it("keeps the values of a piped enum", () => {
    const protocol = z
      .string()
      .transform((value) => value.trim().toUpperCase())
      .pipe(z.enum(["V3", "V4"]));
    const schema = pluginSchema(z.object({ protocol }));
    expect(schema.properties.protocol).toMatchObject({ type: "string", enum: ["V3", "V4"] });
  });

  it("keeps a piped field with no default required", () => {
    const schema = pluginSchema(z.object({ value: z.string().optional().pipe(z.string()) }));
    expect(schema.required).toEqual(["value"]);
  });

  it("keeps a field whose default is only an annotation required", () => {
    const schema = pluginSchema(z.object({ value: z.string().meta({ default: "sample" }) }));
    expect(schema.required).toEqual(["value"]);
  });

  it("keeps a prefaulted field required, because its value is still validated", () => {
    const schema = pluginSchema(z.object({ value: z.string().min(1).prefault("") }));
    expect(schema.required).toEqual(["value"]);
  });

  it("keeps a defaulted field with its own check required", () => {
    const schema = pluginSchema(
      z.object({
        value: z
          .string()
          .default("sample")
          .refine((v) => v !== "sample"),
      }),
    );
    expect(schema.required).toEqual(["value"]);
  });

  it("keeps a caught field required", () => {
    const schema = pluginSchema(z.object({ value: z.string().catch("sample") }));
    expect(schema.required).toEqual(["value"]);
  });

  it("keeps a caught field required when its inner parser throws on omission", () => {
    const value = z
      .preprocess((v) => {
        if (v === undefined)
          throw new UsageError("missing_option", "missing required option --value");
        return v;
      }, z.string())
      .catch("sample");
    const schema = pluginSchema(z.object({ value }), "neutral");
    expect(schema.required).toEqual(["value"]);
  });

  it("keeps unknown properties refused, in the catalog and in a command's own schema", () => {
    const reg = coreRegistry();
    expect(entry(catalogOf(reg), "account.history").inputSchema.additionalProperties).toBe(false);
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["account", "history", "--json-schema"]);
    const own = JSON.parse(stream.last!);
    expect(own.additionalProperties).toBe(false);
    expect(own.required).toEqual(["address"]);
  });

  it("names positionals in argv order, with the help usage line", () => {
    const reg = coreRegistry();
    const add = entry(catalogOf(reg), "contact.add");
    expect(add.usage).toBe("wallet-cli contact add <name> <address> [options]");
    expect(add.positionals).toEqual(["name", "address"]);
    const stream = makeStream();
    new HelpService(reg, stream, "0.0.0").handleMeta(["contact", "add", "--help"]);
    expect(stream.last).toContain(`  ${add.usage}\n`);
    expect(entry(catalogOf(reg), "account.history")).not.toHaveProperty("positionals");
  });

  it("renders an optional positional as [<name>]", () => {
    const reg = new CommandRegistry();
    reg.addChain(
      {
        ...chainSpec(["block"], { number: z.string().optional() }),
        positionals: [{ field: "number" }],
      },
      "tron",
      { run: async () => ({}) },
    );
    const block = entry(catalogOf(reg), "block");
    expect(block.usage).toBe("wallet-cli block [<number>] [options]");
    expect(block.positionals).toEqual(["number"]);
  });
});
