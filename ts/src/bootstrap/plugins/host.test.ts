import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { z, type RefinementCtx } from "zod";
import { CommandRegistry } from "../../adapters/inbound/cli/registry/index.js";
import {
  chainInputSchema,
  neutralInputSchema,
  parseInputSchema,
} from "../../adapters/inbound/cli/shell/index.js";
import { CapabilityRegistry } from "../../application/services/capability/index.js";
import { errorCodeEntry, ErrorCodeTable } from "../../domain/errors/codes.js";
import type { ExecutionContext } from "../../adapters/inbound/cli/contracts/index.js";
import type { NetworkDescriptor } from "../../domain/types/index.js";
import type { DispatchCheck } from "../../application/contracts/deadline.js";
import type { Host as PluginHost } from "../../plugin-sdk/index.js";
import type { HostServices } from "../../plugin-sdk/host-services.js";
import type {
  ChainCommand as PluginChainCommand,
  Command as PluginCommand,
  NeutralCommand as PluginNeutralCommand,
} from "../../plugin-sdk/cli.js";
import type { ChainSpec, ExclusiveGroup } from "../../adapters/inbound/cli/contracts/index.js";
import {
  addPluginCommand,
  hostServices,
  pluginCommandContext,
  registerPlugin,
  type PluginDescription,
  type PluginTargets,
} from "./host.js";

// A plugin reads its service credentials when it registers.
const SERVICES = { config: { credential: () => undefined } } as unknown as HostServices;

const NETWORKS = [
  { id: "tron:1", family: "tron", chainId: "1", nativeSymbol: "TRX", capabilities: [] },
  { id: "tron:2", family: "tron", chainId: "2", nativeSymbol: "TRX", capabilities: [] },
] as NetworkDescriptor[];

function targets(): PluginTargets & {
  commands: CommandRegistry;
  capabilities: CapabilityRegistry;
} {
  const commands = new CommandRegistry();
  commands.addChain(coreSpec(["tx", "send"]), "tron", { run: async () => ({}) });
  return {
    commands,
    capabilities: new CapabilityRegistry(),
    errorCodes: new ErrorCodeTable(),
    networks: NETWORKS,
    services: SERVICES,
  };
}

// Everything a registration can change, for comparing before and after.
function contents(t: PluginTargets & { capabilities: CapabilityRegistry }) {
  return {
    commands: t.commands.all().map((c) => ("spec" in c ? c.spec.path : c.path).join(" ")),
    groups: t.commands.groups().map((g) => g.name),
    codes: Object.keys(t.errorCodes.table()).length,
    predicate: t.capabilities.hasPredicate("demo.read"),
  };
}

function coreSpec(path: string[]): ChainSpec {
  return {
    path,
    network: "optional",
    wallet: "none",
    auth: "none",
    baseFields: z.object({}),
    examples: [],
  };
}

// A plugin command for chain families; TRON alone unless the test names the families.
function command(
  path: string[],
  families: readonly string[] = ["tron"],
  handler: PluginChainCommand["run"] = run,
): PluginChainCommand {
  return {
    path,
    families: families as PluginChainCommand["families"],
    wallet: "none",
    auth: "none",
    fields: z.object({}),
    examples: [],
    run: handler,
  };
}

// A plugin command of no chain family.
function neutralCommand(path: string[]): PluginNeutralCommand {
  return {
    path,
    network: "none",
    wallet: "none",
    auth: "none",
    fields: z.object({}),
    examples: [],
    run,
  };
}

interface TestPlugin extends PluginDescription {
  readonly register: (host: PluginHost) => void;
}

// A manifest's description with the entry module's register function.
function plugin(
  register: (host: PluginHost) => void,
  overrides: Partial<PluginDescription> = {},
): TestPlugin {
  return {
    name: "demo",
    groups: [{ name: "demo", summary: "Demo commands", families: ["tron"] }],
    credentials: [],
    register,
    ...overrides,
  };
}

const publish = (p: TestPlugin, t: PluginTargets) => registerPlugin(p, p.register, t);

const run = async () => ({});
const ENTRY = { exit: 1, retry: "never", meaning: "a demo failure" } as const;

describe("registerPlugin", () => {
  it("publishes every declaration of a plugin", () => {
    const t = targets();
    const result = publish(
      plugin((host) => {
        host.command(command(["demo", "show"]));
        host.errorCodes({ demo_publish_failed: ENTRY });
        host.capabilities({ "demo.read": () => "unsupported" });
      }),
      t,
    );
    expect(result).toEqual({ ok: true });
    expect(t.commands.resolveChain(["demo", "show"])).not.toBeNull();
    expect(t.commands.group("demo")?.summary).toBe("Demo commands");
    expect(t.errorCodes.entry("demo_publish_failed")).toEqual(ENTRY);
    expect(Object.keys(t.errorCodes.table()).at(-1)).toBe("demo_publish_failed");
    expect(errorCodeEntry("demo_publish_failed")).toBeUndefined();
    expect(t.capabilities.hasPredicate("demo.read")).toBe(true);
  });

  it("refuses a command outside the plugin's groups", () => {
    const t = targets();
    const result = publish(
      plugin((host) => host.command(command(["other", "show"]))),
      t,
    );
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringContaining("outside its groups"),
    });
    expect(t.commands.resolveChain(["other", "show"])).toBeNull();
  });

  it("refuses a capability key that does not start with the plugin or a group name", () => {
    const t = targets();
    const result = publish(
      plugin((host) => host.capabilities({ "demolition.read": () => "supported" }), {
        name: "demo-plugin",
      }),
      t,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("demolition.read") });
    expect(
      publish(
        plugin((host) => host.capabilities({ "demo-plugin.read": () => "supported" }), {
          name: "demo-plugin",
        }),
        targets(),
      ),
    ).toEqual({ ok: true });
  });

  it("refuses an error code already defined with a different entry, and accepts the same entry", () => {
    const changed = publish(
      plugin((host) => host.errorCodes({ timeout: { ...ENTRY } })),
      targets(),
    );
    expect(changed).toMatchObject({ ok: false, reason: expect.stringContaining("timeout") });
    expect(errorCodeEntry("timeout")?.meaning).not.toBe(ENTRY.meaning);
    const same = publish(
      plugin((host) => host.errorCodes({ timeout: errorCodeEntry("timeout")! })),
      targets(),
    );
    expect(same).toEqual({ ok: true });
  });

  it.each([["tx"], ["tron"], ["plugin"]])("refuses the group name %s", (word) => {
    const t = targets();
    const result = publish(
      plugin(() => {}, { groups: [{ name: word, summary: "taken", families: [] }] }),
      t,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining(`"${word}"`) });
    expect(t.commands.group(word)).toBeUndefined();
  });

  it("refuses a group another plugin already uses", () => {
    const t = targets();
    expect(
      publish(
        plugin(() => {}),
        t,
      ),
    ).toEqual({ ok: true });
    expect(
      publish(
        plugin(() => {}, { name: "second" }),
        t,
      ),
    ).toMatchObject({ ok: false });
    expect(t.commands.groups().map((g) => g.name)).toEqual(["demo"]);
  });

  it("leaves nothing behind when a plugin fails after one successful declaration", () => {
    const t = targets();
    const result = publish(
      plugin((host) => {
        host.command(command(["demo", "show"]));
        host.errorCodes({ demo_partial_failed: ENTRY });
        host.capabilities({ "demo.partial": () => "supported" });
        throw new Error("register failed");
      }),
      t,
    );
    expect(result).toEqual({ ok: false, reason: "register failed" });
    expect(t.commands.resolveChain(["demo", "show"])).toBeNull();
    expect(t.commands.groups()).toEqual([]);
    expect(t.errorCodes.entry("demo_partial_failed")).toBeUndefined();
    expect(t.capabilities.hasPredicate("demo.partial")).toBe(false);
  });

  it("fails a plugin that catches a refused declaration, and stages no part of a refused batch", () => {
    const t = targets();
    const before = contents(t);
    const result = publish(
      plugin((host) => {
        host.command(command(["demo", "show"]));
        host.capabilities({ "demo.read": () => "supported" });
        try {
          host.errorCodes({ demo_caught: ENTRY, timeout: { ...ENTRY } });
        } catch {
          // the plugin ignores the refusal
        }
      }),
      t,
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("timeout") });
    expect(contents(t)).toEqual(before);
    expect(t.errorCodes.entry("demo_caught")).toBeUndefined();
  });

  it("publishes what the plugin declared, not what it changed afterwards", () => {
    const t = targets();
    const path = ["demo", "first"];
    const shared = command(["demo", "chain"], ["tron", "evm"]);
    const result = publish(
      plugin((host) => {
        host.command({ path, network: "none", fields: z.object({}), examples: [], run } as never);
        path[1] = "second";
        host.command({ path, network: "none", fields: z.object({}), examples: [], run } as never);
        host.command(shared);
        shared.path[1] = "moved";
        (shared.families as string[]).pop();
        (shared as { passwordMode?: string }).passwordMode = "verify";
      }),
      t,
    );
    expect(result).toEqual({ ok: true });
    expect(t.commands.resolveNeutral(["demo", "first"])).not.toBeNull();
    expect(t.commands.resolveNeutral(["demo", "second"])).not.toBeNull();
    const chain = t.commands.resolveChain(["demo", "chain"])!;
    expect(Object.keys(chain.families)).toEqual(["tron", "evm"]);
    expect(chain.spec.path).toEqual(["demo", "chain"]);
    expect("passwordMode" in chain.spec).toBe(false);
  });

  it("refuses a wallet-management field the declaration inherits", () => {
    const inherited = Object.assign(
      Object.create({ passwordMode: "verify" }),
      command(["demo", "x"]),
    );
    expect(
      publish(
        plugin((host) => host.command(inherited)),
        targets(),
      ),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("passwordMode") });
  });

  it.each([
    ["own", (c: object) => ({ ...c, stdinExcludes: ["--x"] })],
    ["inherited", (c: object) => Object.assign(Object.create({ stdinExcludes: ["--x"] }), c)],
    [
      "own field removed from the declaration while it is copied",
      (c: object) => {
        const declared: Record<string, unknown> = { stdinExcludes: ["--x"], ...c };
        Object.defineProperty(declared, "zz", {
          enumerable: true,
          get: () => delete declared.stdinExcludes,
        });
        return declared;
      },
    ],
  ])("refuses stdinExcludes as an %s field", (_how, declare) => {
    expect(
      publish(
        plugin((host) => host.command(declare(command(["demo", "x"])) as never)),
        targets(),
      ),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("stdinExcludes") });
  });

  it("publishes nothing when the target registry refuses the batch", () => {
    const t = targets();
    t.commands.add({ path: ["demo", "show"], run } as never);
    const before = contents(t);
    const result = publish(
      plugin((host) => {
        host.errorCodes({ demo_refused: ENTRY });
        host.command(neutralCommand(["demo", "show"]));
      }),
      // Taken words are checked against the group; the command path is only found by the target.
      { ...t, commands: Object.assign(t.commands, { topLevelWords: () => new Set<string>() }) },
    );
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("demo.show") });
    expect(contents(t)).toEqual(before);
  });

  it("fails a plugin whose predicate throws on a configured network, and keeps the others", () => {
    const t = targets();
    const result = publish(
      plugin((host) => {
        host.command(command(["demo", "show"]));
        host.capabilities({
          "demo.read": (network) => {
            if (network.id === "tron:2") throw new Error("bad demo block");
            return "supported";
          },
        });
      }),
      t,
    );
    expect(result).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/demo\.read failed on tron:2: bad demo block/),
    });
    expect(t.commands.groups()).toEqual([]);
    expect(t.capabilities.hasPredicate("demo.read")).toBe(false);
    expect(t.commands.resolveChain(["tx", "send"])).not.toBeNull();
    expect(
      publish(
        plugin(() => {}, { name: "other" }),
        t,
      ),
    ).toEqual({ ok: true });
  });

  it("evaluates a plugin predicate once per network and records its result", () => {
    const t = targets();
    const predicate = vi.fn(() => "needs-inputs" as const);
    publish(
      plugin((host) => host.capabilities({ "demo.read": predicate })),
      t,
    );
    for (const network of NETWORKS) t.capabilities.register(network, ["demo.read"]);
    expect(predicate).toHaveBeenCalledTimes(NETWORKS.length);
    expect(t.capabilities.support("tron:1", "demo.read")).toBe("needs-inputs");
  });

  it("keeps each runtime's codes to itself", () => {
    const declare = () => plugin((host) => host.errorCodes({ demo_runtime: ENTRY }));
    const a = targets();
    const b = targets();
    expect(publish(declare(), a)).toEqual({ ok: true });
    expect(b.errorCodes.entry("demo_runtime")).toBeUndefined();
    expect(publish(declare(), b)).toEqual({ ok: true });
    expect(b.errorCodes.entry("demo_runtime")).toEqual(ENTRY);
  });

  it("refuses wallet-management fields and late declarations", () => {
    expect(
      publish(
        plugin((host) =>
          host.command({ ...command(["demo", "x"]), passwordMode: "verify" } as never),
        ),
        targets(),
      ),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("passwordMode") });
    let kept: PluginHost | undefined;
    publish(
      plugin((host) => (kept = host)),
      targets(),
    );
    expect(() => kept!.errorCodes({ demo_late: ENTRY })).toThrow(/after its registration/);
  });

  it("refuses a register that returns a thenable, and publishes none of its declarations", () => {
    const t = targets();
    const before = contents(t);
    const result = publish(
      plugin(((host: PluginHost) => {
        host.command(command(["demo", "show"]));
        return { then: () => undefined };
      }) as never),
      t,
    );
    expect(result).toEqual({ ok: false, reason: expect.stringContaining("must be synchronous") });
    expect(contents(t)).toEqual(before);
  });

  it("runs a plugin command with the plugin context instead of the execution context", async () => {
    const t = targets();
    const seen = vi.fn(async (ctx: object) => Object.keys(ctx));
    publish(
      plugin((host) => host.command(command(["demo", "show"], ["tron"], seen))),
      t,
    );
    const ctx = executionContext();
    const result = await t.commands
      .resolveChain(["demo", "show"])!
      .families.tron!.run(ctx, {} as NetworkDescriptor, {});
    expect(result).toEqual(CONTEXT_MEMBERS);
  });
});

// Two options that one exclusive group allows only one of, and a refinement that reports its name.
const TWO_OPTIONS = z.object({ a: z.string().optional(), b: z.string().optional() });
const A_OR_B: ExclusiveGroup = { label: "a or b", flags: ["a", "b"], select: "at-most-one" };
const issue = (message: string) => (_value: unknown, ctx: RefinementCtx) =>
  ctx.addIssue({ code: "custom", message });
const messages = (result: { error?: { issues: { message: string }[] } }) =>
  result.error?.issues.map((i) => i.message) ?? [];

describe("host.command", () => {
  const declareOn = (t: ReturnType<typeof targets>, definition: PluginCommand) =>
    publish(
      plugin((host) => host.command(definition)),
      t,
    );
  const declare = (definition: PluginCommand) => declareOn(targets(), definition);

  it("merges a family's fields onto the command's and hands the parsed input to its handler", async () => {
    const t = targets();
    const seen = vi.fn(async (_ctx: object, _net: NetworkDescriptor, input: object) => input);
    const definition: PluginCommand = {
      ...command(["demo", "show"], ["tron"], seen),
      fields: z.object({ value: z.string() }),
      familyFields: { tron: { fields: z.object({ memo: z.string() }) } },
    };
    expect(
      publish(
        plugin((host) => host.command(definition)),
        t,
      ),
    ).toEqual({ ok: true });
    const chain = t.commands.resolveChain(["demo", "show"])!;
    const { input } = chainInputSchema(chain.spec, chain.families.tron!);
    const parsed = parseInputSchema(input, { value: "a", memo: "b" });
    await chain.families.tron!.run(executionContext(), {} as NetworkDescriptor, parsed);
    expect(seen.mock.calls[0]![2]).toEqual({ value: "a", memo: "b" });
  });

  it("checks a command with families by its exclusive groups, then its refine, then the family's", () => {
    const t = targets();
    publish(
      plugin((host) =>
        host.command({
          ...command(["demo", "show"]),
          familyFields: { tron: { refine: issue("family") } },
          fields: TWO_OPTIONS,
          exclusive: [A_OR_B],
          refine: issue("command"),
        }),
      ),
      t,
    );
    const chain = t.commands.resolveChain(["demo", "show"])!;
    const { input } = chainInputSchema(chain.spec, chain.families.tron!);
    expect(messages(input.safeParse({ a: "1", b: "2" }))).toEqual([
      "cannot be combined with --b",
      "command",
      "family",
    ]);
  });

  it("checks a command with run by its refine, then its exclusive groups", () => {
    const t = targets();
    publish(
      plugin((host) =>
        host.command({
          path: ["demo", "show"],
          network: "none",
          wallet: "none",
          auth: "none",
          fields: TWO_OPTIONS,
          refine: issue("command"),
          exclusive: [A_OR_B],
          examples: [],
          run,
        }),
      ),
      t,
    );
    const cmd = t.commands.resolveNeutral(["demo", "show"])!;
    expect(messages(neutralInputSchema(cmd).safeParse({ a: "1", b: "2" }))).toEqual([
      "command",
      "cannot be combined with --b",
    ]);
  });

  it("gives a command with families the network option the core resolves", () => {
    const t = targets();
    publish(
      plugin((host) => host.command(command(["demo", "show"]))),
      t,
    );
    expect(t.commands.resolveChain(["demo", "show"])!.spec.network).toBe("optional");
  });

  it("binds every family of one declaration to one command", () => {
    const t = targets();
    publish(
      plugin((host) =>
        host.command({
          ...command(["demo", "show"], ["evm", "tron"]),
          familyFields: { tron: { fields: z.object({ memo: z.string() }) } },
        }),
      ),
      t,
    );
    const chain = t.commands.resolveChain(["demo", "show"])!;
    expect(Object.keys(chain.families)).toEqual(["evm", "tron"]);
    expect(chain.families.evm!.run).toBe(chain.families.tron!.run);
    expect(Object.keys(chainInputSchema(chain.spec, chain.families.tron!).fields.shape)).toEqual([
      "memo",
    ]);
    expect(Object.keys(chainInputSchema(chain.spec, chain.families.evm!).fields.shape)).toEqual([]);
  });

  it("takes a declaration whose families are undefined as a command of no family", () => {
    const t = targets();
    expect(
      publish(
        plugin((host) =>
          host.command({ ...neutralCommand(["demo", "show"]), families: undefined }),
        ),
        t,
      ),
    ).toEqual({ ok: true });
    expect(t.commands.resolveNeutral(["demo", "show"])).not.toBeNull();
  });

  it("accepts descriptive fields of the documented shape, and an empty examples list", () => {
    const t = targets();
    const described = {
      ...neutralCommand(["demo", "show"]),
      fields: z.object({ name: z.string() }),
      summary: "show",
      description: "show one",
      positionals: [{ field: "name", placeholder: "NAME" }],
      examples: [{ cmd: "wallet-cli demo show ada", note: "by name" }],
    };
    expect(
      publish(
        plugin((host) => host.command(described)),
        t,
      ),
    ).toEqual({ ok: true });
    expect(
      publish(
        plugin((host) => host.command({ ...command(["demo", "list"]), examples: [] })),
        targets(),
      ),
    ).toEqual({ ok: true });
  });

  const x = ["demo", "x"];
  it.each<[string, object, string]>([
    ["no run", { ...command(x), run: undefined }, "has no run"],
    [
      "a run that is not a function",
      { ...neutralCommand(x), run: "go" },
      "has a run that is not a function",
    ],
    [
      "a handler per family",
      { ...command(x), families: { tron: { run } } },
      "has families that are not a list",
    ],
    [
      "families as a string",
      { ...command(x), families: "tron" },
      "has families that are not a list",
    ],
    ["null families", { ...command(x), families: null }, "has families that are not a list"],
    ["an empty families", command(x, []), "has no families"],
    ["an unknown family", command(x, ["solana"]), "names the unknown family solana"],
    [
      "a family that is not a string",
      { ...command(x), families: [42] },
      "names the unknown family 42",
    ],
    ["a family named twice", command(x, ["tron", "tron"]), "names the family tron twice"],
    [
      "no network and no families",
      { ...neutralCommand(x), network: undefined },
      'has a network that is not "none" or "optional"',
    ],
    [
      "a required network",
      { ...neutralCommand(x), network: "required" },
      'has a network that is not "none" or "optional"',
    ],
    [
      "families and a network",
      { ...command(x), network: "optional" },
      "sets network with families",
    ],
    [
      "families and requiresAfterAuth",
      { ...command(x), requiresAfterAuth: [] },
      "sets requiresAfterAuth with families",
    ],
    [
      "families and commandIdFor",
      { ...command(x), commandIdFor: () => "demo.x" },
      "sets commandIdFor with families",
    ],
    [
      "familyFields without families",
      { ...neutralCommand(x), familyFields: {} },
      "sets familyFields without families",
    ],
    [
      "rejectsAccount without families",
      { ...neutralCommand(x), rejectsAccount: "no" },
      "sets rejectsAccount without families",
    ],
    [
      "rejectsWaitWith without families",
      { ...neutralCommand(x), rejectsWaitWith: "quote" },
      "sets rejectsWaitWith without families",
    ],
    [
      "stdinFamily without families",
      { ...neutralCommand(x), stdinFamily: "tron" },
      "sets stdinFamily without families",
    ],
    [
      "familyFields as a list",
      { ...command(x), familyFields: [] },
      "has familyFields that are not a plain object",
    ],
    [
      "familyFields for an unknown family",
      { ...command(x), familyFields: { solana: {} } },
      "names the unknown family solana in familyFields",
    ],
    [
      "familyFields for an undeclared family",
      { ...command(x), familyFields: { evm: {} } },
      "has familyFields for the undeclared family evm",
    ],
    [
      "a familyFields entry that is not an object",
      { ...command(x), familyFields: { tron: 5 } },
      "has familyFields.tron that is not a plain object",
    ],
    [
      "a run in familyFields",
      { ...command(x), familyFields: { tron: { run } } },
      "has run in familyFields.tron; it takes only fields and refine",
    ],
    [
      "a family refine that is not a function",
      { ...command(x), familyFields: { tron: { refine: true } } },
      "has familyFields.tron.refine that is not a function",
    ],
    [
      "family fields that are not a schema",
      { ...command(x), familyFields: { tron: { fields: { memo: "x" } } } },
      "has familyFields.tron.fields that is not a schema object",
    ],
    [
      "null family fields",
      { ...command(x), familyFields: { tron: { fields: null } } },
      "has familyFields.tron.fields that is not a schema object",
    ],
    ["no fields", { ...command(x), fields: undefined }, "has fields that are not a schema object"],
    [
      "fields that look like a schema",
      { ...neutralCommand(x), fields: { shape: {} } },
      "has fields that are not a schema object",
    ],
    [
      "a refine that is not a function",
      { ...command(x), refine: true },
      "has a refine that is not a function",
    ],
    ["no examples", { ...command(x), examples: undefined }, "has examples that are not a list"],
    [
      "examples that are not a list",
      { ...neutralCommand(x), examples: { cmd: "demo x" } },
      "has examples that are not a list",
    ],
    [
      "an example whose cmd is not a string",
      { ...command(x), examples: [{ cmd: 5 }] },
      "has an example that is not { cmd, note? } of strings",
    ],
    [
      "an example that is a string",
      { ...neutralCommand(x), examples: ["demo x"] },
      "has an example that is not { cmd, note? } of strings",
    ],
    [
      "an example whose note is not a string",
      { ...neutralCommand(x), examples: [{ cmd: "demo x", note: 1 }] },
      "has an example that is not { cmd, note? } of strings",
    ],
    [
      "a summary that is a number",
      { ...command(x), summary: 5 },
      "has a summary that is not a string",
    ],
    [
      "a description that is a number",
      { ...neutralCommand(x), description: 5 },
      "has a description that is not a string",
    ],
    [
      "positionals as a string",
      { ...neutralCommand(x), positionals: "name" },
      "has positionals that are not a list of { field, placeholder? }",
    ],
    [
      "a positional whose field is not a string",
      { ...command(x), positionals: [{ field: 5 }] },
      "has positionals that are not a list of { field, placeholder? }",
    ],
    [
      "exclusive as a string",
      { ...neutralCommand(x), exclusive: "x" },
      "has exclusive groups that are not a list of { label, flags, select? }",
    ],
    [
      "an exclusive group whose flags are a string",
      { ...command(x), exclusive: [{ label: "l", flags: "ab" }] },
      "has exclusive groups that are not a list of { label, flags, select? }",
    ],
    [
      "examples with a hole",
      // eslint-disable-next-line no-sparse-arrays
      { ...neutralCommand(x), examples: [, { cmd: "demo x" }] },
      "has an example that is not { cmd, note? } of strings",
    ],
    [
      "positionals with a hole",
      { ...command(x), positionals: new Array(1) },
      "has positionals that are not a list of { field, placeholder? }",
    ],
    [
      "exclusive groups with a hole",
      { ...neutralCommand(x), exclusive: new Array(1) },
      "has exclusive groups that are not a list of { label, flags, select? }",
    ],
    [
      "exclusive flags with a hole",
      // eslint-disable-next-line no-sparse-arrays
      { ...command(x), exclusive: [{ label: "l", flags: ["a", , "b"] }] },
      "has exclusive groups that are not a list of { label, flags, select? }",
    ],
    ["a wallet field", { ...command(x), interactive: true }, "sets interactive"],
  ])("refuses a command with %s, naming the plugin and the command", (_, definition, problem) => {
    expect(declare(definition as PluginCommand)).toEqual({
      ok: false,
      reason: `plugin demo command demo x ${problem}`,
    });
  });

  it("refuses a path outside the plugin's groups", () => {
    expect(declare(command(["other", "x"]))).toMatchObject({
      ok: false,
      reason: "plugin demo command other x is outside its groups",
    });
  });

  it.each([
    [["demo", ""], "demo "],
    [["demo", "Bad verb"], "demo Bad verb"],
  ])("refuses the path %j, which is not of command words", (path, words) => {
    expect(declare(command(path))).toEqual({
      ok: false,
      reason: `plugin demo command ${words} has a path that is not one or two command words`,
    });
  });

  it("refuses a path of three words, and registers one- and two-word paths", () => {
    expect(declare(command(["demo", "top", "leaf"]))).toEqual({
      ok: false,
      reason: "plugin demo command demo top leaf has a path that is not one or two command words",
    });
    expect(declare(neutralCommand(["demo", "a", "b", "c"]))).toMatchObject({ ok: false });
    expect(declare(neutralCommand([]))).toMatchObject({ ok: false });
    const t = targets();
    expect(
      publish(
        plugin((host) => {
          host.command(neutralCommand(["demo"]));
          host.command(command(["demo", "show"]));
        }),
        t,
      ),
    ).toEqual({ ok: true });
    expect(t.commands.resolveNeutral(["demo"])).not.toBeNull();
    expect(t.commands.resolveChain(["demo", "show"])).not.toBeNull();
  });

  it("refuses a path declared twice, also once with run and once with families", () => {
    const neutral = {
      path: ["demo", "x"],
      network: "none",
      wallet: "none",
      auth: "none",
      fields: z.object({}),
      examples: [],
      run,
    } satisfies PluginCommand;
    for (const [first, second] of [
      [command(["demo", "x"]), command(["demo", "x"])],
      [neutral, command(["demo", "x"])],
      [command(["demo", "x"]), neutral],
    ] as const) {
      const t = targets();
      const before = contents(t);
      const result = publish(
        plugin((host) => {
          host.command(first);
          host.command(second);
        }),
        t,
      );
      expect(result).toEqual({ ok: false, reason: "plugin demo command demo x is declared twice" });
      expect(contents(t)).toEqual(before);
    }
  });

  it("adds a command to a registry only when neither form holds its path", () => {
    const refuse = (problem: string) => new Error(problem);
    const withRun: PluginCommand = {
      path: ["demo", "x"],
      network: "none",
      wallet: "none",
      auth: "none",
      fields: z.object({}),
      examples: [],
      run,
    };
    for (const [first, second] of [
      [withRun, command(["demo", "x"])],
      [command(["demo", "x"]), withRun],
      [command(["demo", "x"]), command(["demo", "x"], ["evm"])],
    ] as const) {
      const registry = new CommandRegistry();
      addPluginCommand(registry, first, refuse);
      const before = registry.all();
      expect(() => addPluginCommand(registry, second, refuse)).toThrow("is declared twice");
      expect(registry.all()).toEqual(before);
      expect(registry.resolveNeutral(["demo", "x"]) === null).not.toBe(
        registry.resolveChain(["demo", "x"]) === null,
      );
    }
  });

  it.each<[string, PluginCommand]>([
    ["a family named twice", command(["demo", "x"], ["tron", "tron"])],
    [
      "a bad entry for its second family",
      { ...command(["demo", "x"], ["tron", "evm"]), familyFields: { evm: { refine: 1 as never } } },
    ],
  ])("adds no part of a declaration with %s to a registry", (_, definition) => {
    const registry = new CommandRegistry();
    expect(() => addPluginCommand(registry, definition, (p) => new Error(p))).toThrow();
    expect(registry.all()).toEqual([]);
    expect(registry.resolveChain(["demo", "x"])).toBeNull();
  });

  // Values that pass a check of their outline but would fail when the command is parsed.
  it.each<[string, object, string]>([
    [
      "fields whose shape is null",
      { tron: { fields: { shape: null } } },
      "has familyFields.tron.fields that is not a schema object",
    ],
    [
      "fields whose shape is a list",
      { tron: { fields: { shape: [] } } },
      "has familyFields.tron.fields that is not a schema object",
    ],
    [
      "fields whose shape holds no schema",
      { tron: { fields: { shape: { memo: 42 } } } },
      "has familyFields.tron.fields that is not a schema object",
    ],
    [
      "an inherited entry",
      Object.create({ tron: { refine: true } }),
      "has familyFields that are not a plain object",
    ],
    [
      "an entry with inherited members",
      { tron: Object.create({ refine: true }) },
      "has familyFields.tron that is not a plain object",
    ],
  ])("refuses familyFields with %s, and adds nothing", (_, familyFields, problem) => {
    const definition = { ...command(["demo", "x"]), familyFields } as PluginCommand;
    const t = targets();
    const before = contents(t);
    expect(declareOn(t, definition)).toEqual({
      ok: false,
      reason: `plugin demo command demo x ${problem}`,
    });
    expect(contents(t)).toEqual(before);
    const registry = new CommandRegistry();
    expect(() => addPluginCommand(registry, definition, (p) => new Error(p))).toThrow(problem);
    expect(registry.all()).toEqual([]);
  });

  it("reads a familyFields entry that is undefined as no extra fields or checks", () => {
    const t = targets();
    expect(
      declareOn(t, {
        ...command(["demo", "x"], ["tron", "evm"]),
        fields: z.object({ value: z.string() }),
        familyFields: {
          tron: undefined,
          evm: { fields: z.object({ memo: z.string() }), refine: undefined },
        },
      }),
    ).toEqual({ ok: true });
    const chain = t.commands.resolveChain(["demo", "x"])!;
    expect(Object.keys(chain.families.tron!).sort()).toEqual(["run"]);
    expect(Object.keys(chain.families.evm!).sort()).toEqual(["fields", "run"]);
    expect(Object.keys(chainInputSchema(chain.spec, chain.families.tron!).fields.shape)).toEqual([
      "value",
    ]);
  });

  it("fails a plugin that catches a refused command", () => {
    const t = targets();
    const before = contents(t);
    const result = publish(
      plugin((host) => {
        host.command(command(["demo", "show"]));
        try {
          host.command(command(["demo", "x"], []));
        } catch {
          // the plugin ignores the refusal
        }
      }),
      t,
    );
    expect(result).toEqual({ ok: false, reason: "plugin demo command demo x has no families" });
    expect(contents(t)).toEqual(before);
  });
});

const CONTEXT_MEMBERS = [
  "deadline",
  "activeAccount",
  "resolveAddress",
  "wait",
  "emit",
  "warn",
  "readStdinBytes",
];

function executionContext(secrets: string[] = []): ExecutionContext {
  return {
    deadline: {
      signal: new AbortController().signal,
      remainingMs: () => 1,
      expired: () => false,
      assertActive: () => {},
      dispose: () => {},
    },
    activeAccount: "wlt_a",
    resolveAddress: () => "TADDR",
    wait: undefined,
    emit: vi.fn(),
    warn: vi.fn(),
    output: "json",
    config: {},
    networkRegistry: {},
    streams: {
      errorLine: vi.fn(),
      diagnostic: vi.fn(),
      readStdinBytesOnce: vi.fn(async () => new Uint8Array([1])),
    },
    secrets: { has: (kind: string) => secrets.includes(kind), masterPassword: () => "pw" },
    prompt: {},
  } as unknown as ExecutionContext;
}

// Everything a plugin can reach on an object, own and inherited.
function reachable(value: object): string[] {
  const names: string[] = [];
  for (let o: object | null = value; o !== null; o = Object.getPrototypeOf(o)) {
    names.push(...Object.getOwnPropertyNames(o), ...Object.getOwnPropertySymbols(o).map(String));
  }
  return names;
}

describe("the native balance", () => {
  it("is read through the core's gateway, under the caller's check", async () => {
    const getNativeBalance = vi.fn(async () => "5");
    const client = vi.fn(() => ({ getNativeBalance }));
    const services = hostServices({
      gateways: { client },
      config: { credentials: new Map() },
    } as never);
    const network = { id: "tron:1" } as NetworkDescriptor;
    const check = { assertDispatchable: vi.fn() } as unknown as DispatchCheck;
    expect(await services.gateways.getNativeBalance(network, "TAddr", check)).toBe("5");
    expect(client).toHaveBeenCalledWith(network, check);
    expect(getNativeBalance).toHaveBeenCalledWith("TAddr");
  });
});

describe("the lifetime log", () => {
  function lifetimeLog(output: "text" | "json") {
    const streams = { errorLine: vi.fn(), diagnostic: vi.fn() };
    const services = hostServices({
      lifetime: { keepAlive: vi.fn() },
      streams,
      output,
      config: { credentials: new Map() },
    } as never);
    return { log: services.lifetime.log, streams };
  }

  it("writes the text of a record in text mode", () => {
    const { log, streams } = lifetimeLog("text");
    log.record("Request failed: HTTP 503 (1 ms)", { status: 503 });
    expect(streams.errorLine.mock.calls).toEqual([["Request failed: HTTP 503 (1 ms)"]]);
  });

  it("writes the data of a record as one JSON line in JSON mode", () => {
    const { log, streams } = lifetimeLog("json");
    log.record("ignored", { event: "example.request", status: 503, durationMs: 0 });
    expect(streams.errorLine.mock.calls).toEqual([
      ['{"event":"example.request","status":503,"durationMs":0}'],
    ]);
  });

  it("hands diagnostics to the diagnostic stream at their level", () => {
    const { log, streams } = lifetimeLog("json");
    log.diagnostic("debug", "line");
    expect(streams.diagnostic.mock.calls).toEqual([["debug", "line"]]);
    expect(streams.errorLine).not.toHaveBeenCalled();
  });
});

describe("objects handed to a plugin", () => {
  it("keep the started child behind the detached start facade", () => {
    const raw = Object.assign(new EventEmitter(), {
      pid: 7,
      connected: true,
      disconnect: vi.fn(() => raw),
      unref: vi.fn(() => raw),
      kill: vi.fn(() => true),
    });
    const services = hostServices({
      lifetime: { keepAlive: vi.fn() },
      launcher: { startDetached: () => raw },
      streams: { errorLine: vi.fn(), diagnostic: vi.fn() },
      output: "json",
      config: { credentials: new Map() },
    } as never);
    const child = services.lifetime.startDetached({ argv: [], env: {}, stderr: 2 });
    const calls: { receiver: unknown; args: unknown[] }[] = [];
    function listener(this: unknown, ...args: unknown[]) {
      calls.push({ receiver: this, args });
    }

    expect(child.on("message", listener)).toBeUndefined();
    raw.emit("message", { ready: true }, "handle");
    expect(calls).toEqual([{ receiver: undefined, args: [{ ready: true }] }]);
    expect(child.off("message", listener)).toBeUndefined();
    raw.emit("message", { ready: false });
    expect(calls).toHaveLength(1);
    expect(raw.listenerCount("message")).toBe(0);

    expect(child.once("exit", listener)).toBeUndefined();
    raw.emit("exit", 3, null);
    raw.emit("exit", 3, null);
    expect(calls.slice(1)).toEqual([{ receiver: undefined, args: [] }]);
    expect(child.once("error", listener)).toBeUndefined();
    expect(child.off("error", listener)).toBeUndefined();
    expect(raw.listenerCount("error")).toBe(0);

    expect(child.disconnect()).toBeUndefined();
    expect(child.unref()).toBeUndefined();
    expect(child.kill("SIGTERM")).toBeUndefined();
    expect(raw.kill).toHaveBeenCalledWith("SIGTERM");
    expect(child.pid).toBe(7);
  });

  it("give the command context exactly its documented members", async () => {
    const ctx = pluginCommandContext(executionContext());
    expect(reachable(ctx)).toEqual(CONTEXT_MEMBERS);
    expect(reachable(ctx.deadline)).toEqual(["signal", "remainingMs", "expired", "assertActive"]);
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(await ctx.readStdinBytes()).toEqual(new Uint8Array([1]));
  });

  it("refuse stdin when a secret was given on it", async () => {
    const ctx = pluginCommandContext(executionContext(["password"]));
    await expect(ctx.readStdinBytes()).rejects.toMatchObject({
      code: "invalid_option",
      message: "stdin is already used by --password-stdin",
    });
    await expect(ctx.readStdinBytes("--body-file -")).rejects.toMatchObject({
      code: "invalid_option",
      message: "--body-file - cannot share stdin with --password-stdin",
    });
  });

  it("give each host service exactly its documented members", () => {
    const gateway = { getTrc20Balance: vi.fn(), getTokenInfo: vi.fn(), sendRaw: vi.fn() };
    const child = {
      pid: 7,
      connected: true,
      on: vi.fn(),
      once: vi.fn(),
      off: vi.fn(),
      disconnect: vi.fn(),
      unref: vi.fn(),
      kill: vi.fn(),
      send: vi.fn(),
      stdin: null,
    };
    const launcher = { startDetached: vi.fn(() => child) };
    const aliases = { nile: "tron:3448148188" };
    const services = hostServices({
      signing: {
        assertCanSign: vi.fn(),
        prepare: vi.fn(),
        signerAddress: vi.fn(),
        sign: vi.fn(),
        resolve: vi.fn(),
      } as never,
      tronCalls: { run: vi.fn(), gateways: {} } as never,
      tokens: { official: vi.fn(), effective: vi.fn(), add: vi.fn() } as never,
      aliases,
      networks: { resolve: vi.fn(), resolveDefault: vi.fn() } as never,
      lifetime: { keepAlive: vi.fn(), longLived: false } as never,
      launcher,
      streams: { errorLine: vi.fn(), diagnostic: vi.fn(), result: vi.fn() } as never,
      output: "json",
      accounts: { resolveAccount: vi.fn(), unlock: vi.fn() } as never,
      gateways: {
        get: () => gateway,
        client: () => ({ getNativeBalance: vi.fn(), x: 1 }),
      } as never,
      contracts: {
        tron: { call: vi.fn(), send: vi.fn(), deploy: vi.fn() },
        evm: { call: vi.fn(), send: vi.fn(), deploy: vi.fn() },
      } as never,
      recipients: { resolve: vi.fn() },
      config: {
        credentials: new Map([
          ["demoApiKey", "k"],
          ["demoApiSecret", "s"],
          ["otherApiKey", "b"],
        ]),
      },
      broadcastGuard: { assertAllowed: vi.fn() },
    });
    expect(reachable(services)).toEqual([
      "signing",
      "gateways",
      "contracts",
      "tronCalls",
      "tokens",
      "networks",
      "recipients",
      "config",
      "broadcastGuard",
      "lifetime",
      "accounts",
    ]);
    expect(reachable(services.signing)).toEqual([
      "assertCanSign",
      "prepare",
      "signerAddress",
      "sign",
    ]);
    expect(reachable(services.gateways)).toEqual(["get", "getNativeBalance"]);
    expect(reachable(services.gateways.get({} as never, "tron", {} as never))).toEqual([
      "getTrc20Balance",
      "getTokenInfo",
      "getAccount",
      "getTransactionInfoById",
      "receivedAmount",
      "triggerConstantContract",
    ]);
    expect(reachable(services.gateways.get({} as never, "evm", {} as never))).toEqual([
      "getTransactionReceipt",
      "getErc20Balance",
    ]);
    expect(reachable(services.contracts)).toEqual(["tron", "evm"]);
    expect(reachable(services.contracts.tron)).toEqual(["call", "send"]);
    expect(reachable(services.contracts.evm)).toEqual(["call", "send"]);
    expect(reachable(services.tronCalls)).toEqual(["run"]);
    expect(reachable(services.tokens)).toEqual(["official", "effective"]);
    expect(reachable(services.networks)).toEqual(["aliases", "resolve"]);
    aliases.nile = "changed";
    expect(services.networks.aliases()).toEqual({ nile: "tron:3448148188" });
    expect(Object.isFrozen(services.networks.aliases())).toBe(true);
    expect(reachable(services.recipients)).toEqual(["resolve"]);
    expect(reachable(services.config)).toEqual(["credential"]);
    expect(reachable(services.broadcastGuard)).toEqual(["assertAllowed"]);
    expect(reachable(services.lifetime)).toEqual(["keepAlive", "startDetached", "log"]);
    const started = services.lifetime.startDetached({
      argv: ["example", "serve"],
      env: { MARKER: "1" },
      stderr: 9,
      execPath: "/bin/sh",
    } as never);
    expect(launcher.startDetached.mock.calls).toEqual([
      [{ argv: ["example", "serve"], env: { MARKER: "1" }, stderr: 9 }],
    ]);
    expect(reachable(started)).toEqual([
      "pid",
      "connected",
      "on",
      "once",
      "off",
      "disconnect",
      "unref",
      "kill",
    ]);
    expect(started.pid).toBe(7);
    expect(reachable(services.lifetime.log)).toEqual(["record", "diagnostic"]);
    expect(reachable(services.accounts)).toEqual(["checkAccount"]);
    expect(services.accounts.checkAccount("main", "tron")).toBeUndefined();
    expect(services.config.credential("tronlinkSecretKey" as never)).toBeUndefined();
    expect(services.config.credential("demoApiKey")).toBe("k");
  });

  it("give the plugin host exactly its documented members", () => {
    let members: string[] = [];
    publish(
      plugin((host) => (members = reachable(host))),
      targets(),
    );
    expect(members).toEqual(["services", "command", "errorCodes", "capabilities"]);
  });
});

describe("plugin credentials", () => {
  const credentialTargets = () => ({
    ...targets(),
    services: {
      config: { credential: (key: string) => `value of ${key}` },
    } as unknown as HostServices,
  });

  it("hands a plugin only the credential keys it declares", () => {
    let config: HostServices["config"] | undefined;
    const result = publish(
      plugin((host) => (config = host.services.config), {
        credentials: [{ key: "demoApiKey", summary: "Demo API key" }],
      }),
      credentialTargets(),
    );
    expect(result).toEqual({ ok: true });
    expect(config!.credential("demoApiKey")).toBe("value of demoApiKey");
    for (const key of ["otherApiKey", "undeclaredApiKey", "constructor", "toString", "__proto__"]) {
      expect(() => config!.credential(key)).toThrow(/did not declare the credential/);
    }
  });

  it("does not count a key another plugin declares", () => {
    const t = credentialTargets();
    publish(
      plugin(() => {}, {
        name: "owner",
        groups: [{ name: "owner", summary: "Owner", families: [] }],
        credentials: [{ key: "ownerApiKey", summary: "Owner key" }],
      }),
      t,
    );
    let config: HostServices["config"] | undefined;
    publish(
      plugin((host) => (config = host.services.config)),
      t,
    );
    expect(() => config!.credential("ownerApiKey")).toThrow(/did not declare/);
  });

  it("lets two plugins declare the same key", () => {
    const t = credentialTargets();
    const shared = [{ key: "sharedApiKey", summary: "Shared key" }];
    const read: (string | undefined)[] = [];
    for (const name of ["first", "second"]) {
      const result = publish(
        plugin((host) => read.push(host.services.config.credential("sharedApiKey")), {
          name,
          groups: [{ name, summary: name, families: [] }],
          credentials: shared,
        }),
        t,
      );
      expect(result).toEqual({ ok: true });
    }
    expect(read).toEqual(["value of sharedApiKey", "value of sharedApiKey"]);
  });
});

describe("an error code several plugins share", () => {
  const twin = (name: string, register: (host: PluginHost) => void) =>
    plugin(register, { name, groups: [{ name, summary: name, families: [] }] });

  it.each([
    ["first", "second"],
    ["second", "first"],
  ])("is published once when %s and then %s declare the same entry", (a, b) => {
    const t = targets();
    for (const name of [a, b]) {
      const result = publish(
        twin(name, (host) => host.errorCodes({ demo_shared: ENTRY })),
        t,
      );
      expect(result).toEqual({ ok: true });
    }
    expect(t.errorCodes.entry("demo_shared")).toEqual(ENTRY);
    expect(Object.keys(t.errorCodes.table()).filter((c) => c === "demo_shared")).toHaveLength(1);
  });

  it("refuses a second plugin that declares a different entry", () => {
    const t = targets();
    publish(
      twin("first", (host) => host.errorCodes({ demo_shared: ENTRY })),
      t,
    );
    const result = publish(
      twin("second", (host) => host.errorCodes({ demo_shared: { ...ENTRY, retry: "same" } })),
      t,
    );
    expect(result.ok).toBe(false);
    expect(t.errorCodes.entry("demo_shared")).toEqual(ENTRY);
  });

  it("keeps the first entry when a second plugin stages it and then fails", () => {
    const t = targets();
    publish(
      twin("first", (host) => host.errorCodes({ demo_shared: ENTRY })),
      t,
    );
    const result = publish(
      twin("second", (host) => {
        host.errorCodes({ demo_shared: ENTRY, demo_second_only: ENTRY });
        throw new Error("second failed");
      }),
      t,
    );
    expect(result).toEqual({ ok: false, reason: "second failed" });
    expect(t.errorCodes.entry("demo_shared")).toEqual(ENTRY);
    expect(t.errorCodes.entry("demo_second_only")).toBeUndefined();
    expect(t.commands.groups().map((g) => g.name)).toEqual(["first"]);
  });
});
