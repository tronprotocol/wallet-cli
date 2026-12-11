// Builds what a plugin registers against, checks everything it declares, and publishes it in one step.
import type {
  ChainFamily,
  Config,
  NetworkDescriptor,
  OutputMode,
} from "../../domain/types/index.js";
import type { ErrorCodeEntry, ErrorCodeTable } from "../../domain/errors/codes.js";
import { ZodObject } from "zod";
import { UsageError } from "../../domain/errors/index.js";
import { FAMILIES } from "../../domain/family/index.js";
import type { BroadcastGuard } from "../../application/contracts/broadcast-guard.js";
import type { DispatchCheck, ExecutionDeadline } from "../../application/contracts/deadline.js";
import type { ChainGatewayProvider } from "../../application/ports/chain/gateway-provider.js";
import type { NetworkRegistry } from "../../application/ports/network-registry.js";
import type { AccountStore } from "../../application/ports/account-store.js";
import type {
  CapabilityRegistry,
  CapabilitySupport,
} from "../../application/services/capability/index.js";
import type { PluginSigning } from "../../application/services/plugins/plugin-signing.js";
import type { RecipientResolver } from "../../application/services/recipient-resolver.js";
import type { ProcessLifetime } from "../process-lifetime.js";
import type { CliLauncher, DetachedCli } from "../../application/ports/cli-launcher.js";
import type {
  ChainSpec,
  CommandDefinition,
  ExecutionContext,
  FamilyBinding,
} from "../../adapters/inbound/cli/contracts/index.js";
import { SECRET_KINDS } from "../../adapters/inbound/cli/contracts/index.js";
import { CommandRegistry, type HelpGroup } from "../../adapters/inbound/cli/registry/index.js";
import { camelToKebab } from "../../adapters/inbound/cli/arity/index.js";
import type { Host as PluginHost } from "../../plugin-sdk/index.js";
import type { CapabilityPredicate } from "../../plugin-sdk/application.js";
import type { HostServices } from "../../plugin-sdk/host-services.js";
import {
  WALLET_MANAGEMENT_FIELDS,
  type Command as PluginCommand,
  type CommandContext as PluginCommandContext,
} from "../../plugin-sdk/command.js";
import type {
  EvmGateway as PluginEvmGateway,
  Gateways as PluginGateways,
  SigningService as PluginSigningService,
  SignRequest as PluginSignRequest,
  Tokens as PluginTokens,
  TronCalls as PluginTronCalls,
  TronGateway as PluginTronGateway,
} from "../../plugin-sdk/host-services.js";
import { PLUGIN_WORD, type PluginManifest } from "../../domain/plugins/index.js";
import type { JsonValue } from "../../domain/types/index.js";
import type { TransactionScope } from "../../application/contracts/execution-scope.js";
import type { TronContractService } from "../../application/use-cases/tron/contract-service.js";
import type { EvmContractService } from "../../application/use-cases/evm/contract-service.js";

// Words the core keeps for itself even before it registers a command under them.
export const RESERVED_WORDS: ReadonlySet<string> = new Set(["plugin", "help"]);

// An object with exactly these members: no prototype, frozen, every value a closure or plain data.
export function facade<T extends object>(members: T): T {
  return Object.freeze(Object.create(null, Object.getOwnPropertyDescriptors(members))) as T;
}

export interface HostServiceDependencies {
  readonly signing: PluginSigning;
  readonly tronCalls: PluginTronCalls;
  readonly tokens: PluginTokens;
  readonly aliases: Readonly<Record<string, string>>;
  readonly networks: Pick<NetworkRegistry, "resolve">;
  readonly lifetime: Pick<ProcessLifetime, "keepAlive">;
  readonly launcher: CliLauncher;
  // Where and in which form the lifetime log writes.
  readonly streams: Pick<ExecutionContext["streams"], "errorLine" | "diagnostic">;
  readonly output: OutputMode;
  readonly accounts: Pick<AccountStore, "resolveAccount">;
  readonly gateways: ChainGatewayProvider;
  readonly contracts: {
    readonly tron: Pick<TronContractService, "call" | "send">;
    readonly evm: Pick<EvmContractService, "call" | "send">;
  };
  readonly recipients: Pick<RecipientResolver, "resolve">;
  readonly config: Pick<Config, "credentials">;
  readonly broadcastGuard: BroadcastGuard;
}

export function hostServices(deps: HostServiceDependencies): HostServices {
  const { signing, gateways, contracts, recipients, config, broadcastGuard } = deps;
  const { tronCalls, tokens } = deps;
  const aliases = Object.freeze({ ...deps.aliases });
  return facade<HostServices>({
    signing: facade({
      assertCanSign: (account, family) => signing.assertCanSign(account, family),
      prepare: (account, family) => signing.prepare(account, family),
      signerAddress: (account, family) => signing.signerAddress(account, family),
      sign: ((scope: TransactionScope, request: PluginSignRequest<never>) =>
        signing.sign(scope, request)) as PluginSigningService["sign"],
    }),
    gateways: facade({
      get: ((network: NetworkDescriptor, family: ChainFamily, check: DispatchCheck) => {
        if (family === "evm") {
          const evm = gateways.get(network, "evm", check);
          return facade({
            getTransactionReceipt: (hash: string) => evm.getTransactionReceipt(hash),
            getErc20Balance: (contract: string, owner: string) =>
              evm.getErc20Balance(contract, owner),
          } satisfies PluginEvmGateway);
        }
        const gateway = gateways.get(network, "tron", check);
        return facade({
          getTrc20Balance: (contract: string, address: string) =>
            gateway.getTrc20Balance(contract, address),
          getTokenInfo: (contract: string) => gateway.getTokenInfo(contract),
          getAccount: (address: string) => gateway.getAccount(address),
          getTransactionInfoById: (txid: string) => gateway.getTransactionInfoById(txid),
          receivedAmount: (txid: string, token: string, recipient: string) =>
            gateway.receivedAmount(txid, token, recipient),
          triggerConstantContract: (
            contract: string,
            method: string,
            parameters: Parameters<PluginTronGateway["triggerConstantContract"]>[2],
            owner?: string,
          ) => gateway.triggerConstantContract(contract, method, parameters, owner),
        } satisfies PluginTronGateway);
      }) as PluginGateways["get"],
      getNativeBalance: (network, address, check) =>
        gateways.client(network, check).getNativeBalance(address),
    }),
    contracts: facade({
      tron: facade({
        call: (deadline, network, contract, method, parameters) =>
          contracts.tron.call(deadline, network, contract, method, parameters),
        send: (scope, network, input) => contracts.tron.send(scope, network, input),
      }),
      evm: facade({
        call: (deadline, network, contract, method, params) =>
          contracts.evm.call(deadline, network, contract, method, params),
        send: (scope, network, input) => contracts.evm.send(scope, network, input),
      }),
    }),
    tronCalls: facade({
      run: (scope, network, payload, options) => tronCalls.run(scope, network, payload, options),
    }),
    tokens: facade({
      official: (networkId) => tokens.official(networkId),
      effective: (networkId, account) => tokens.effective(networkId, account),
    }),
    networks: facade({
      aliases: () => aliases,
      resolve: (id) => deps.networks.resolve(id),
    }),
    recipients: facade({ resolve: (family, input) => recipients.resolve(family, input) }),
    config: facade({
      // Each plugin receives this behind its own check of the keys it declared.
      credential: (key) => config.credentials.get(key),
    }),
    broadcastGuard: facade({ assertAllowed: () => broadcastGuard.assertAllowed() }),
    lifetime: facade({
      keepAlive: () => deps.lifetime.keepAlive(),
      startDetached: (start) =>
        detachedFacade(
          deps.launcher.startDetached({
            argv: [...start.argv],
            env: { ...start.env },
            stderr: start.stderr,
          }),
        ),
      log: facade({
        record: (text, data) =>
          deps.streams.errorLine(deps.output === "json" ? JSON.stringify(data) : text),
        diagnostic: (level, text) => deps.streams.diagnostic(level, text),
      }),
    }),
    // Only whether the selector resolves; the wallet record stays in the core.
    accounts: facade({
      checkAccount: (account, family) => {
        deps.accounts.resolveAccount(account, family);
      },
    }),
  });
}

type ChildEvent = "message" | "error" | "exit";
type ChildListener = (message: JsonValue) => void;

// The child's own methods return the child and call a listener with the child as `this`; neither reaches
// the plugin. Each plugin listener has one wrapper per event, so `off` removes what `on` or `once` added.
function detachedFacade(child: DetachedCli): DetachedCli {
  const wrappers = new WeakMap<ChildListener, Map<ChildEvent, ChildListener>>();
  const wrapper = (event: ChildEvent, listener: ChildListener): ChildListener => {
    let byEvent = wrappers.get(listener);
    if (!byEvent) wrappers.set(listener, (byEvent = new Map()));
    let wrapped = byEvent.get(event);
    if (!wrapped) {
      wrapped =
        event === "message" ? (message) => listener(message) : () => (listener as () => void)();
      byEvent.set(event, wrapped);
    }
    return wrapped;
  };
  const raw = child as unknown as {
    on(event: ChildEvent, listener: ChildListener): unknown;
    once(event: ChildEvent, listener: ChildListener): unknown;
    off(event: ChildEvent, listener: ChildListener): unknown;
  };
  return facade<DetachedCli>({
    get pid() {
      return child.pid;
    },
    get connected() {
      return child.connected;
    },
    on: ((event: ChildEvent, listener: ChildListener) => {
      raw.on(event, wrapper(event, listener));
    }) as DetachedCli["on"],
    once: ((event: ChildEvent, listener: ChildListener) => {
      raw.once(event, wrapper(event, listener));
    }) as DetachedCli["once"],
    off: ((event: ChildEvent, listener: ChildListener) => {
      raw.off(event, wrapper(event, listener));
    }) as DetachedCli["off"],
    disconnect: () => {
      child.disconnect();
    },
    unref: () => {
      child.unref();
    },
    kill: (signal) => {
      child.kill(signal);
    },
  });
}

function deadlineFacade(deadline: ExecutionDeadline): ExecutionDeadline {
  return facade<ExecutionDeadline>({
    get signal() {
      return deadline.signal;
    },
    remainingMs: () => deadline.remainingMs(),
    expired: () => deadline.expired(),
    assertActive: () => deadline.assertActive(),
  });
}

export function pluginCommandContext(ctx: ExecutionContext): PluginCommandContext {
  return facade<PluginCommandContext>({
    deadline: deadlineFacade(ctx.deadline),
    get activeAccount() {
      return ctx.activeAccount;
    },
    resolveAddress: (family) => ctx.resolveAddress(family),
    wait: ctx.wait,
    emit: (event) => ctx.emit(event),
    warn: (message) => ctx.warn(message),
    // Refused before reading, so a secret on stdin is never handed to the plugin.
    readStdinBytes: async (input?: string) => {
      const claimed = SECRET_KINDS.find((kind) => ctx.secrets.has(kind));
      if (claimed !== undefined) {
        const flag = `--${camelToKebab(claimed)}-stdin`;
        throw new UsageError(
          "invalid_option",
          input === undefined
            ? `stdin is already used by ${flag}`
            : `${input} cannot share stdin with ${flag}`,
        );
      }
      return ctx.streams.readStdinBytesOnce(ctx.deadline.signal);
    },
  });
}

export interface PluginTargets {
  readonly commands: CommandRegistry;
  readonly capabilities: Pick<CapabilityRegistry, "hasPredicate" | "addPredicates">;
  readonly errorCodes: ErrorCodeTable;
  // Every configured network; a plugin's predicates are evaluated on each before it is published.
  readonly networks: readonly NetworkDescriptor[];
  readonly services: HostServices;
}

export type PluginRegistration =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };

interface StagedPlugin {
  readonly groups: HelpGroup[];
  readonly commands: CommandDefinition[];
  readonly chains: { spec: ChainSpec; family: ChainFamily; binding: FamilyBinding }[];
  readonly codes: Map<string, ErrorCodeEntry>;
  readonly predicates: Map<string, CapabilityPredicate>;
}

// What registration reads from an installed plugin's manifest.
export type PluginDescription = Pick<PluginManifest, "name" | "groups" | "credentials">;

// A plugin entry module's one export.
export type PluginRegisterFunction = (host: PluginHost) => void;

// Publishes all of a plugin's declarations, or none of them. Names, group words, capability key
// prefixes and credential access are checked against the manifest.
export function registerPlugin(
  plugin: PluginDescription,
  register: PluginRegisterFunction,
  targets: PluginTargets,
  // Runs after the plugin's code and before anything is published; what it throws propagates.
  beforePublish: () => void = () => undefined,
): PluginRegistration {
  let staged: StagedPlugin;
  let predicates: Record<string, CapabilityPredicate>;
  try {
    staged = stage(plugin, register, targets);
    predicates = evaluatePredicates(staged.predicates, targets.networks);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  beforePublish();
  try {
    // The only step that can refuse; it checks the whole batch before it changes anything.
    targets.commands.addAll(staged);
    targets.errorCodes.declare(Object.fromEntries(staged.codes));
    targets.capabilities.addPredicates(predicates);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

// Runs each predicate on every configured network now, so a throwing predicate fails its plugin
// instead of composition; the registry then reads the recorded results.
function evaluatePredicates(
  predicates: ReadonlyMap<string, CapabilityPredicate>,
  networks: readonly NetworkDescriptor[],
): Record<string, CapabilityPredicate> {
  const out: Record<string, CapabilityPredicate> = {};
  for (const [key, predicate] of predicates) {
    const results = new Map<string, CapabilitySupport>();
    for (const network of networks) {
      try {
        results.set(network.id, predicate(network));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`capability ${key} failed on ${network.id}: ${reason}`, { cause: error });
      }
    }
    out[key] = (network) =>
      results.has(network.id) ? results.get(network.id)! : predicate(network);
  }
  return out;
}

// A copy of a declaration's plain data (arrays and plain objects, recursively), frozen, so the
// plugin cannot change what the host checked. Schemas, functions and other objects are kept as is.
function snapshot<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map((item) => snapshot(item))) as T;
  if (typeof value !== "object" || value === null) return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value))
    copy[key] = snapshot((value as Record<string, unknown>)[key]);
  return Object.freeze(copy) as T;
}

// Fields only one case of a plugin command has.
const CHAIN_FIELDS = ["familyFields", "rejectsAccount", "rejectsWaitWith", "stdinFamily"] as const;
const NEUTRAL_FIELDS = ["network", "requiresAfterAuth", "commandIdFor"] as const;

// The core registry form of a plugin command: one command, or one spec with a binding per declared
// family, every binding calling the same `run`. Each run receives the plugin context. The whole
// declaration is checked before anything is returned; `refuse` names the problem.
// Command definition fields a plugin may not set.
const CORE_ONLY_FIELDS = [...WALLET_MANAGEMENT_FIELDS, "stdinExcludes"] as const;

export function pluginCommandForms(
  declared: PluginCommand,
  refuse: (problem: string) => Error,
  ownsPath: (path: readonly string[]) => void = () => undefined,
):
  | { command: CommandDefinition }
  | { spec: ChainSpec; bindings: readonly [ChainFamily, FamilyBinding][] } {
  // Checked on a copy, so the plugin cannot change the declaration after the check.
  const definition = snapshot({ ...declared }) as PluginCommand & Record<string, unknown>;
  ownsPath(definition.path);
  // The shell routes only `<group>` and `<group> <verb>`; another path could never run.
  if (
    !isListOf(definition.path, (word) => isString(word) && PLUGIN_WORD.test(word)) ||
    definition.path.length < 1 ||
    definition.path.length > 2
  )
    throw refuse("has a path that is not one or two command words");
  // Own fields are checked on the copy that is registered; `in` on the declaration finds inherited ones.
  const field = CORE_ONLY_FIELDS.find((f) => Object.hasOwn(definition, f) || f in declared);
  if (field) throw refuse(`sets ${field}`);
  if (definition.run === undefined) throw refuse("has no run");
  if (typeof definition.run !== "function") throw refuse("has a run that is not a function");
  const run = definition.run as (
    ctx: PluginCommandContext,
    net: NetworkDescriptor | undefined,
    input: unknown,
  ) => Promise<unknown>;
  const wrapped = (ctx: ExecutionContext, net: NetworkDescriptor | undefined, input: unknown) =>
    run(pluginCommandContext(ctx), net, input);
  if (!(definition.fields instanceof ZodObject))
    throw refuse("has fields that are not a schema object");
  if (definition.refine !== undefined && typeof definition.refine !== "function")
    throw refuse("has a refine that is not a function");
  checkDescription(definition, refuse);
  if (definition.families === undefined) {
    const misplaced = CHAIN_FIELDS.find((f) => definition[f] !== undefined);
    if (misplaced) throw refuse(`sets ${misplaced} without families`);
    if (definition.network !== "none" && definition.network !== "optional")
      throw refuse('has a network that is not "none" or "optional"');
    const { fields, refine, families: _families, run: _run, ...described } = definition;
    return {
      command: snapshot({
        ...(described as Omit<CommandDefinition, "fields" | "input" | "run">),
        fields,
        input: refine ? fields.superRefine(refine) : fields,
        run: wrapped,
      }),
    };
  }
  const families = chainFamilies(definition.families, refuse);
  const misplaced = NEUTRAL_FIELDS.find((f) => definition[f] !== undefined);
  if (misplaced) throw refuse(`sets ${misplaced} with families`);
  const perFamily = familyFields(definition.familyFields, families, refuse);
  const {
    fields,
    refine,
    families: _families,
    familyFields: _familyFields,
    run: _run,
    ...described
  } = definition as Extract<PluginCommand, { families: readonly ChainFamily[] }>;
  // One spec for every family: the registry binds the families of a path to the same object.
  const spec: ChainSpec = snapshot({
    ...(described as Omit<ChainSpec, "baseFields" | "baseRefine" | "network">),
    network: "optional",
    baseFields: fields,
    ...(refine ? { baseRefine: refine } : {}),
  });
  const bindings = families.map((family): [ChainFamily, FamilyBinding] => [
    family,
    snapshot({ ...perFamily[family], run: wrapped }) as FamilyBinding,
  ]);
  return { spec, bindings };
}

const isString = (value: unknown): value is string => typeof value === "string";
// `every` skips the holes of a sparse array; a hole is an empty slot here.
const isListOf = (value: unknown, test: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && Array.from(value, (item, i) => i in value && test(item)).every(Boolean);
const isStringList = (value: unknown) => isListOf(value, isString);
const isOptionalString = (value: unknown) => value === undefined || isString(value);

// The descriptive fields that help and `--json-schema` read: one malformed field would otherwise
// fail the whole catalog instead of this plugin.
function checkDescription(
  definition: Record<string, unknown>,
  refuse: (problem: string) => Error,
): void {
  const { examples, positionals, exclusive } = definition;
  if (!Array.isArray(examples)) throw refuse("has examples that are not a list");
  if (!isListOf(examples, (e) => isPlainObject(e) && isString(e.cmd) && isOptionalString(e.note)))
    throw refuse("has an example that is not { cmd, note? } of strings");
  if (!isOptionalString(definition.summary)) throw refuse("has a summary that is not a string");
  if (!isOptionalString(definition.description))
    throw refuse("has a description that is not a string");
  if (
    positionals !== undefined &&
    !isListOf(
      positionals,
      (p) => isPlainObject(p) && isString(p.field) && isOptionalString(p.placeholder),
    )
  )
    throw refuse("has positionals that are not a list of { field, placeholder? }");
  if (
    exclusive !== undefined &&
    !isListOf(
      exclusive,
      (g) =>
        isPlainObject(g) &&
        isString(g.label) &&
        isStringList(g.flags) &&
        (g.select === undefined || g.select === "exactly-one" || g.select === "at-most-one"),
    )
  )
    throw refuse("has exclusive groups that are not a list of { label, flags, select? }");
}

// The declared families, in order; refused unless a non-empty list of known families, each once.
function chainFamilies(value: unknown, refuse: (problem: string) => Error): ChainFamily[] {
  if (!Array.isArray(value)) throw refuse("has families that are not a list");
  if (value.length === 0) throw refuse("has no families");
  const families: ChainFamily[] = [];
  for (const family of value) {
    if (typeof family !== "string" || !Object.hasOwn(FAMILIES, family))
      throw refuse(`names the unknown family ${String(family)}`);
    if (families.includes(family as ChainFamily)) throw refuse(`names the family ${family} twice`);
    families.push(family as ChainFamily);
  }
  return families;
}

type FamilyExtras = { fields?: ZodObject; refine?: (value: any, ctx: any) => void };

// A plain record: the snapshot copies one, so nothing of it can come from a prototype.
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// The extra fields and checks per declared family, rebuilt from the own entries it checked, so the
// bindings never read an unchecked or inherited one; refused when malformed or for another family.
function familyFields(
  value: unknown,
  families: readonly ChainFamily[],
  refuse: (problem: string) => Error,
): Partial<Record<ChainFamily, FamilyExtras>> {
  if (value === undefined) return {};
  if (!isPlainObject(value)) throw refuse("has familyFields that are not a plain object");
  const checked: Partial<Record<ChainFamily, FamilyExtras>> = {};
  for (const [family, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    if (!Object.hasOwn(FAMILIES, family))
      throw refuse(`names the unknown family ${family} in familyFields`);
    if (!families.includes(family as ChainFamily))
      throw refuse(`has familyFields for the undeclared family ${family}`);
    if (!isPlainObject(entry))
      throw refuse(`has familyFields.${family} that is not a plain object`);
    const extras: FamilyExtras = {};
    for (const [key, item] of Object.entries(entry)) {
      if (key !== "fields" && key !== "refine")
        throw refuse(`has ${key} in familyFields.${family}; it takes only fields and refine`);
      if (item === undefined) continue;
      if (key === "refine") {
        if (typeof item !== "function")
          throw refuse(`has familyFields.${family}.refine that is not a function`);
        extras.refine = item as FamilyExtras["refine"];
      } else {
        if (!(item instanceof ZodObject))
          throw refuse(`has familyFields.${family}.fields that is not a schema object`);
        extras.fields = item;
      }
    }
    checked[family as ChainFamily] = extras;
  }
  return checked;
}

// The path of a declaration as the user types it, for messages.
function pathWords(path: unknown): string {
  return Array.isArray(path) ? path.join(" ") : String(path);
}

// Adds a plugin command to a registry with every check `host.command` makes on one declaration. The
// registry keeps commands with `run` and with families apart, so a path either form holds is refused.
export function addPluginCommand(
  registry: CommandRegistry,
  declared: PluginCommand,
  refuse: (problem: string) => Error,
  ownsPath?: (path: readonly string[]) => void,
): ReturnType<typeof pluginCommandForms> {
  const forms = pluginCommandForms(declared, refuse, ownsPath);
  const path = "command" in forms ? forms.command.path : forms.spec.path;
  if (registry.resolveNeutral(path) || registry.resolveChain(path))
    throw refuse("is declared twice");
  if ("command" in forms) registry.add(forms.command);
  else
    for (const [family, binding] of forms.bindings) registry.addChain(forms.spec, family, binding);
  return forms;
}

function stage(
  plugin: PluginDescription,
  register: PluginRegisterFunction,
  targets: PluginTargets,
): StagedPlugin {
  const name = plugin.name;
  if (!PLUGIN_WORD.test(name)) throw new Error(`plugin name ${JSON.stringify(name)} is not valid`);
  const taken = targets.commands.topLevelWords();
  const groups: HelpGroup[] = [];
  for (const declared of plugin.groups) {
    const word = declared.name;
    if (
      !PLUGIN_WORD.test(word) ||
      taken.has(word) ||
      RESERVED_WORDS.has(word) ||
      Object.hasOwn(FAMILIES, word) ||
      groups.some((g) => g.name === word)
    ) {
      throw new Error(`plugin ${name} cannot use the command group "${word}"`);
    }
    groups.push({
      name: word,
      summary: declared.summary,
      ...(declared.description === undefined ? {} : { description: declared.description }),
      families: declared.families,
    });
  }
  const ownsPath = (path: readonly string[]) => {
    if (!Array.isArray(path) || !groups.some((g) => g.name === path[0])) {
      throw new Error(`plugin ${name} command ${pathWords(path)} is outside its groups`);
    }
  };
  const declaredKeys = new Set(plugin.credentials.map((c) => c.key));
  const services = facade<HostServices>({
    ...targets.services,
    config: facade({
      credential: (key: string) => {
        if (!declaredKeys.has(key)) {
          throw new Error(`plugin ${name} did not declare the credential ${String(key)}`);
        }
        return targets.services.config.credential(key);
      },
    }),
  });
  const capabilityPrefixes = [name, ...groups.map((g) => g.name)].map((p) => `${p}.`);
  // Rejects duplicate paths within the plugin before anything is published.
  const scratch = new CommandRegistry();
  const staged: StagedPlugin = {
    groups,
    commands: [],
    chains: [],
    codes: new Map(),
    predicates: new Map(),
  };
  let open = true;
  let refused: unknown;
  // Every declaration checks its whole input before it stages any of it. A refusal fails the
  // registration even when the plugin catches the exception.
  const declare =
    <A extends unknown[]>(fn: (...args: A) => void) =>
    (...args: A): void => {
      if (!open) throw new Error(`plugin ${name} declared after its registration ended`);
      try {
        fn(...args);
      } catch (error) {
        refused ??= error;
        throw error;
      }
    };
  const host: PluginHost = facade<PluginHost>({
    services,
    command: declare((declared) => {
      const forms = addPluginCommand(
        scratch,
        declared,
        (problem) => new Error(`plugin ${name} command ${pathWords(declared.path)} ${problem}`),
        ownsPath,
      );
      if ("command" in forms) staged.commands.push(forms.command);
      else
        for (const [family, binding] of forms.bindings)
          staged.chains.push({ spec: forms.spec, family, binding });
    }),
    errorCodes: declare((codes) => {
      const accepted = new Map<string, ErrorCodeEntry>();
      for (const [code, declared] of Object.entries(codes)) {
        const entry = { exit: declared.exit, retry: declared.retry, meaning: declared.meaning };
        const existing =
          accepted.get(code) ?? staged.codes.get(code) ?? targets.errorCodes.entry(code);
        if (existing !== undefined && !sameEntry(existing, entry)) {
          throw new Error(`plugin ${name} redefines the error code ${code}`);
        }
        accepted.set(code, entry);
      }
      for (const [code, entry] of accepted) staged.codes.set(code, entry);
    }),
    capabilities: declare((predicates) => {
      const accepted = new Map<string, CapabilityPredicate>();
      for (const [key, predicate] of Object.entries(predicates)) {
        if (!capabilityPrefixes.some((prefix) => key.startsWith(prefix))) {
          throw new Error(`plugin ${name} cannot declare the capability ${key}`);
        }
        if (typeof predicate !== "function") {
          throw new Error(`plugin ${name} declares the capability ${key} without a predicate`);
        }
        if (staged.predicates.has(key) || targets.capabilities.hasPredicate(key)) {
          throw new Error(`plugin ${name} redefines the capability ${key}`);
        }
        accepted.set(key, predicate);
      }
      for (const [key, predicate] of accepted) staged.predicates.set(key, predicate);
    }),
  });
  let returned: unknown;
  try {
    returned = (register as (host: PluginHost) => unknown)(host);
  } finally {
    open = false;
  }
  if (isThenable(returned)) {
    // It rejects when a declaration was or is later refused; that must not reach the process as unhandled.
    Promise.resolve(returned).catch(() => undefined);
    throw new Error(
      `plugin ${name} returned a promise from register; register must be synchronous`,
    );
  }
  if (refused !== undefined) throw refused;
  return staged;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function sameEntry(a: ErrorCodeEntry, b: ErrorCodeEntry): boolean {
  return a.exit === b.exit && a.retry === b.retry && a.meaning === b.meaning;
}
