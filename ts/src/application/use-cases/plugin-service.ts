import { createHash } from "node:crypto";
import {
  classifyError,
  errorMessage,
  ExecutionError,
  type CliError,
  UsageError,
} from "../../domain/errors/index.js";
import { REGISTRY_URL_RULE } from "../../domain/config/index.js";
import {
  assertPluginName,
  incompatiblePlugin,
  isPinned,
  parsePluginManifest,
  parseRegistrySpec,
  pluginCompatibility,
  pluginConflict,
  type PluginGroupManifest,
  type PluginManifest,
  type PluginSourceRecord,
} from "../../domain/plugins/index.js";
import type { DispatchCheck, ExecutionDeadline } from "../contracts/deadline.js";
import { withErrorDetails } from "../contracts/deadline.js";
import { requestDispatchCheck } from "../services/command-deadline.js";
import type { WallClock } from "../contracts/wall-clock.js";
import type { PluginPackage, PluginSource } from "../ports/plugin-source.js";
import type { InstalledPlugin, PluginStore, StoredPlugin } from "../ports/plugin-store.js";

// What install output and help say about every installed plugin.
export const PLUGIN_TRUST_NOTICE =
  "Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust.";

export type PluginLoadState =
  { readonly state: "ok" } | { readonly state: "incompatible" | "broken"; readonly reason: string };

export interface PluginEnvironment {
  // Top-level words of core commands, family names and other words the core keeps.
  readonly reservedWords: ReadonlySet<string>;
  // Whether each installed plugin could be loaded in this process.
  loadState(name: string): PluginLoadState | undefined;
  // The plugin credential keys config.yaml holds.
  readonly storedCredentials: readonly string[];
}

export interface PluginListEntry {
  readonly name: string;
  readonly version?: string;
  readonly sdkVersion?: string;
  readonly groups: readonly string[];
  readonly state: "ok" | "incompatible" | "broken";
  readonly reason?: string;
  readonly source?: PluginSourceRecord;
  readonly integrity?: string;
  readonly installedAt?: string;
}

export interface PluginInstallResult {
  readonly name: string;
  readonly version: string;
  readonly sdkVersion: string;
  readonly groups: readonly string[];
  readonly source: PluginSourceRecord;
  readonly integrity?: string;
  readonly installedAt: string;
  readonly notice: string;
}

export type PluginUpdateResult =
  | {
      readonly name: string;
      readonly status: "updated";
      readonly from: string;
      readonly to: string;
      // The update is installed, but this part of it could not be completed.
      readonly incomplete?: string;
    }
  | { readonly name: string; readonly status: "unchanged"; readonly version: string }
  | {
      readonly name: string;
      readonly status: "failed";
      readonly code: string;
      readonly message: string;
    };

export interface PluginUninstallResult {
  readonly name: string;
  readonly version?: string;
  readonly uninstalled: true;
  // Credential keys of the plugin that config.yaml still holds; absent when there are none.
  readonly credentialsLeft?: readonly string[];
}

interface ValidPackage {
  readonly manifest: PluginManifest;
  readonly entry: Uint8Array;
  readonly pkg: PluginPackage;
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export class PluginService {
  constructor(
    private readonly store: PluginStore,
    private readonly source: PluginSource,
    private readonly env: PluginEnvironment,
    private readonly clock: WallClock,
  ) {}

  list(): PluginListEntry[] {
    return this.store
      .list()
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
      .map((stored): PluginListEntry => {
        if (stored.state === "unreadable") {
          return {
            name: stored.name,
            groups: [],
            state: "broken",
            reason: stored.reason,
          };
        }
        const p = stored.plugin;
        const load = this.env.loadState(p.name) ?? { state: "ok" as const };
        return {
          name: p.name,
          version: p.version,
          sdkVersion: p.sdkVersion,
          groups: p.groups.map((g) => g.name),
          state: load.state,
          ...(load.state === "ok" ? {} : { reason: load.reason }),
          source: p.source,
          ...(p.integrity === undefined ? {} : { integrity: p.integrity }),
          installedAt: p.installedAt,
        };
      });
  }

  // `spec` is an npm package name with an optional exact version or dist-tag.
  async install(
    spec: string,
    registry: string,
    deadline: ExecutionDeadline,
  ): Promise<PluginInstallResult> {
    const parsed = parseRegistrySpec(spec);
    if (!REGISTRY_URL_RULE.accepts(registry)) {
      throw new UsageError(
        "invalid_value",
        errorMessage`pluginRegistry is ${registry}, which is not ${REGISTRY_URL_RULE.description}; nothing was fetched. Set it with wallet-cli config pluginRegistry <url>`,
      );
    }
    const check = requestDispatchCheck(deadline);
    const valid = this.#validate(await this.source.fromRegistry(registry, parsed, check));
    const { manifest } = valid;
    const record = this.#record(valid);
    this.store.update(manifest.name, (installed) => {
      if (installed.some((s) => nameOf(s) === manifest.name)) {
        throw pluginConflict(
          `plugin ${manifest.name} is already installed; run plugin update ${manifest.name} to replace it`,
        );
      }
      assertGroupsFree(manifest, installed);
      return { change: { kind: "publish", plugin: record, entry: valid.entry }, result: undefined };
    });
    return {
      name: record.name,
      version: record.version,
      sdkVersion: record.sdkVersion,
      groups: record.groups.map((g) => g.name),
      source: record.source,
      ...(record.integrity === undefined ? {} : { integrity: record.integrity }),
      installedAt: record.installedAt,
      notice: PLUGIN_TRUST_NOTICE,
    };
  }

  // One installed plugin, or every one when no name is given; one failure does not stop the others,
  // and a failure carries every result in error.details.results.
  async update(
    name: string | undefined,
    deadline: ExecutionDeadline,
  ): Promise<PluginUpdateResult[]> {
    if (name !== undefined) assertPluginName(name);
    const check = requestDispatchCheck(deadline);
    const stored = this.store.list().sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const selected = name === undefined ? stored : stored.filter((s) => nameOf(s) === name);
    if (name !== undefined && selected.length === 0) throw notInstalled(name);
    const results: PluginUpdateResult[] = [];
    let firstFailure: CliError | undefined;
    for (const item of selected) {
      try {
        if (item.state === "unreadable") {
          throw new ExecutionError(
            "plugin_load_failed",
            `the active manifest of plugin ${item.name} cannot be read: ${item.reason}; uninstall and install it again`,
          );
        }
        results.push(await this.#updateOne(item.plugin, check));
      } catch (error) {
        if (error instanceof CommittedUpdate) {
          firstFailure ??= error.error;
          results.push({ ...error.result, incomplete: error.error.message });
          continue;
        }
        const failure = classifyError(error);
        firstFailure ??= failure;
        results.push({
          name: nameOf(item),
          status: "failed",
          code: failure.code,
          message: failure.message,
        });
      }
    }
    // The first failure keeps its own details, such as a rate limit's retryAfterSeconds.
    if (firstFailure) throw withErrorDetails(firstFailure, { ...firstFailure.details, results });
    return results;
  }

  uninstall(name: string): PluginUninstallResult {
    assertPluginName(name);
    return this.store.update(name, (installed) => {
      const stored = installed.find((s) => nameOf(s) === name);
      if (stored === undefined) throw notInstalled(name);
      const held = new Set(this.env.storedCredentials);
      const left =
        stored.state === "installed"
          ? stored.plugin.credentials.map((c) => c.key).filter((key) => held.has(key))
          : [];
      return {
        change: { kind: "remove" },
        result: {
          name,
          ...(stored.state === "installed" ? { version: stored.plugin.version } : {}),
          uninstalled: true as const,
          ...(left.length === 0 ? {} : { credentialsLeft: left }),
        },
      };
    });
  }

  async #updateOne(current: InstalledPlugin, check: DispatchCheck): Promise<PluginUpdateResult> {
    const { spec, registry } = current.source;
    const parsed = parseRegistrySpec(spec);
    if (isPinned(parsed)) {
      return { name: current.name, status: "unchanged", version: current.version };
    }
    if (!REGISTRY_URL_RULE.accepts(registry)) {
      throw new UsageError(
        "invalid_value",
        errorMessage`plugin ${current.name} was installed from ${registry}, which is not ${REGISTRY_URL_RULE.description}; nothing was fetched. Set pluginRegistry with wallet-cli config pluginRegistry <url>, then uninstall ${current.name} and install it again`,
      );
    }
    const valid = this.#validate(await this.source.fromRegistry(registry, parsed, check));
    if (valid.manifest.name !== current.name) {
      throw pluginConflict(
        `the source of plugin ${current.name} now holds plugin ${valid.manifest.name}; uninstall ${current.name} and install the new package`,
      );
    }
    const record = this.#record(valid);
    const updated: UpdatedResult = {
      name: current.name,
      status: "updated",
      from: current.version,
      to: record.version,
    };
    try {
      return this.store.update<PluginUpdateResult>(current.name, (installed) => {
        const stored = installed.find((s) => nameOf(s) === current.name);
        if (stored === undefined) {
          throw pluginConflict(
            `plugin ${current.name} was uninstalled while it was being updated; run plugin install to install it again`,
          );
        }
        // The fetch was based on `current`; a plugin replaced meanwhile is not overwritten.
        if (stored.state !== "installed" || !sameInstallation(stored.plugin, current)) {
          throw pluginConflict(
            `plugin ${current.name} changed while it was being updated; run plugin update ${current.name} again`,
          );
        }
        if (sameContent(stored.plugin, record)) {
          return {
            change: { kind: "none" },
            result: { name: current.name, status: "unchanged", version: current.version },
          };
        }
        assertGroupsFree(valid.manifest, installed);
        return { change: { kind: "publish", plugin: record, entry: valid.entry }, result: updated };
      });
    } catch (error) {
      const failure = classifyError(error);
      if (isCommitted(failure)) throw new CommittedUpdate(updated, failure);
      throw error;
    }
  }

  // Checks the package on its own, before the store is touched.
  #validate(pkg: PluginPackage): ValidPackage {
    const manifest = parsePluginManifest(pkg.packageJson);
    const compatibility = pluginCompatibility(manifest.sdkVersion);
    if (!compatibility.compatible) throw incompatiblePlugin(manifest.name, compatibility);
    for (const group of manifest.groups) {
      if (this.env.reservedWords.has(group.name)) {
        throw pluginConflict(
          `command group "${group.name}" of plugin ${manifest.name} is reserved by wallet-cli`,
        );
      }
    }
    const entry = pkg.file(manifest.entry);
    if (entry === undefined) {
      throw new ExecutionError(
        "plugin_invalid",
        `invalid plugin package: entry file ${manifest.entry} is missing`,
      );
    }
    return { manifest, entry, pkg };
  }

  #record({ manifest, entry, pkg }: ValidPackage): Omit<InstalledPlugin, "entryPath"> {
    return {
      name: manifest.name,
      version: manifest.version,
      sdkVersion: manifest.sdkVersion,
      groups: manifest.groups,
      credentials: manifest.credentials,
      source: pkg.source,
      integrity: pkg.integrity,
      entrySha256: digest(entry),
      installedAt: new Date(this.clock()).toISOString(),
    };
  }
}

// An update that was published although a later step failed.
type UpdatedResult = Extract<PluginUpdateResult, { status: "updated" }>;

class CommittedUpdate {
  constructor(
    readonly result: UpdatedResult,
    readonly error: CliError,
  ) {}
}

// The store marks a failure after its commit point with `committed: true`.
function isCommitted(error: CliError): boolean {
  const details = error.details as { committed?: boolean } | undefined;
  return details?.committed === true;
}

type PluginContent = Pick<
  InstalledPlugin,
  "name" | "version" | "sdkVersion" | "groups" | "credentials" | "entrySha256"
>;

// The manifest's description and the entry bytes; where and when the plugin was installed is left out.
function sameContent(a: PluginContent, b: PluginContent): boolean {
  return JSON.stringify(contentKey(a)) === JSON.stringify(contentKey(b));
}

function contentKey(p: PluginContent): readonly unknown[] {
  return [
    p.name,
    p.version,
    p.sdkVersion,
    p.entrySha256,
    p.groups.map((g) => [g.name, g.summary, g.description ?? null, [...g.families]]),
    p.credentials.map((c) => [c.key, c.summary]),
  ];
}

function sameInstallation(a: InstalledPlugin, b: InstalledPlugin): boolean {
  return sameContent(a, b) && JSON.stringify(a.source) === JSON.stringify(b.source);
}

function nameOf(stored: StoredPlugin): string {
  return stored.state === "installed" ? stored.plugin.name : stored.name;
}

function notInstalled(name: string): UsageError {
  return new UsageError(
    "plugin_not_installed",
    `no installed plugin named ${name}; run plugin list to see the installed plugins`,
  );
}

// Another installed plugin's group may not be claimed; the plugin being replaced is left out.
function assertGroupsFree(manifest: PluginManifest, installed: readonly StoredPlugin[]): void {
  for (const stored of installed) {
    if (stored.state !== "installed" || stored.plugin.name === manifest.name) continue;
    const taken = stored.plugin.groups.find((g: PluginGroupManifest) =>
      manifest.groups.some((own) => own.name === g.name),
    );
    if (taken) {
      throw pluginConflict(
        `command group "${taken.name}" is already provided by the installed plugin ${stored.plugin.name}`,
      );
    }
  }
}
