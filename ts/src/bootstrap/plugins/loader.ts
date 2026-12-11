// Loads installed plugins: manifests always, code only for the commands that need it.
import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { InstalledPlugin, PluginStore } from "../../application/ports/plugin-store.js";
import type { PluginLoadState } from "../../application/use-cases/plugin-service.js";
import { errorMessage, ExecutionError, type CliError } from "../../domain/errors/index.js";
import {
  incompatiblePlugin,
  incompatibleReason,
  pluginCompatibility,
} from "../../domain/plugins/index.js";
import { publishPluginSdk } from "./sdk-object.js";
import { registerPlugin, type PluginRegisterFunction, type PluginTargets } from "./host.js";
import { pluginImporter, type PluginImporter } from "./import-plugin.js";
import { registerPluginSdkImports } from "./sdk-imports.js";
import type { ExecutionDeadline } from "../../application/contracts/deadline.js";
import { untilDeadline } from "../../application/services/command-deadline.js";

// Which installed plugins this command imports.
export interface LoadScope {
  // --json-schema, full help and plugin list describe every command.
  readonly all: boolean;
  // The first command word; the plugin that owns it is imported.
  readonly word?: string;
}

interface Entry {
  readonly name: string;
  readonly plugin?: InstalledPlugin;
  state: PluginLoadState;
  failure?: CliError;
  // Groups this plugin holds; empty when it holds none.
  claims: readonly string[];
}

function broken(name: string, reason: string): ExecutionError {
  return new ExecutionError(
    "plugin_load_failed",
    errorMessage`plugin ${name} could not be loaded: ${reason}; run plugin list for details, or reinstall it`,
    { plugin: name },
  );
}

export class PluginLoader {
  #entries: Entry[] = [];

  constructor(
    private readonly store: Pick<PluginStore, "list">,
    private readonly targets: PluginTargets,
    private readonly importer: PluginImporter = pluginImporter(),
  ) {}

  // Each plugin is handled on its own: a failure marks that plugin and the loader goes on. An
  // expired deadline is not a plugin failure: it fails the load with DeadlineExpiredError and
  // registers nothing more, while an import still pending runs on unobserved.
  async load(
    scope: LoadScope,
    warn: (message: string) => void,
    deadline: ExecutionDeadline,
  ): Promise<void> {
    let stored;
    try {
      stored = this.store.list().sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    } catch (error) {
      warn(`installed plugins could not be read: ${messageOf(error)}`);
      return;
    }
    const taken = this.targets.commands.topLevelWords();
    for (const item of stored) {
      if (item.state === "unreadable") {
        this.#entries.push({
          name: item.name,
          state: { state: "broken", reason: item.reason },
          failure: broken(item.name, item.reason),
          claims: [],
        });
        continue;
      }
      const plugin = item.plugin;
      const entry: Entry = { name: plugin.name, plugin, state: { state: "ok" }, claims: [] };
      this.#entries.push(entry);
      const clash = plugin.groups.find((g) => taken.has(g.name));
      if (clash) {
        this.#fail(entry, `its command group "${clash.name}" is already taken`);
        continue;
      }
      entry.claims = plugin.groups.map((g) => g.name);
      for (const word of entry.claims) taken.add(word);
      const compatibility = pluginCompatibility(plugin.sdkVersion);
      if (!compatibility.compatible) {
        entry.state = {
          state: "incompatible",
          reason: incompatibleReason(plugin.name, compatibility),
        };
        entry.failure = incompatiblePlugin(plugin.name, compatibility);
        continue;
      }
      if (!existsSync(plugin.entryPath)) this.#fail(entry, "its entry file is missing");
    }

    for (const entry of this.#entries) {
      if (entry.state.state !== "ok" || entry.plugin === undefined) continue;
      if (scope.all || (scope.word !== undefined && entry.claims.includes(scope.word))) {
        await this.#import(entry, entry.plugin, deadline);
      }
    }
    // Nothing a plugin registered is dispatched once the deadline has passed.
    if (this.#imported.size > 0) deadline.assertActive();
    // Groups of plugins that were not imported are listed from their manifests.
    for (const entry of this.#entries) {
      if (entry.plugin === undefined || this.#imported.has(entry.name)) continue;
      if (entry.claims.length === 0 || scope.all) continue;
      for (const group of entry.plugin.groups) this.targets.commands.addGroup(group);
    }
    if (scope.all) {
      for (const entry of this.#entries) {
        if (entry.state.state !== "ok") {
          warn(`plugin ${entry.name} is ${entry.state.state}: ${entry.state.reason}`);
        }
      }
    }
  }

  #imported = new Set<string>();

  async #import(entry: Entry, plugin: InstalledPlugin, deadline: ExecutionDeadline): Promise<void> {
    deadline.assertActive();
    publishPluginSdk();
    registerPluginSdkImports();
    let register: unknown;
    try {
      const imported = this.importer(pathToFileURL(plugin.entryPath).href);
      register = (await untilDeadline(imported, deadline)).register;
    } catch (error) {
      // Synchronous module code can outlast the deadline before the timer fires; a late failure
      // is the deadline's, not the plugin's.
      deadline.assertActive();
      this.#fail(entry, `its entry file failed to load (${messageOf(error)})`);
      return;
    }
    deadline.assertActive();
    if (typeof register !== "function") {
      this.#fail(entry, "its entry file does not export a register function");
      return;
    }
    const registration = registerPlugin(
      plugin,
      register as PluginRegisterFunction,
      this.targets,
      () => deadline.assertActive(),
    );
    if (!registration.ok) {
      deadline.assertActive();
      this.#fail(entry, `its registration failed (${registration.reason})`);
      return;
    }
    this.#imported.add(entry.name);
  }

  #fail(entry: Entry, reason: string): void {
    entry.state = { state: "broken", reason };
    entry.failure = broken(entry.name, reason);
  }

  state(name: string): PluginLoadState | undefined {
    return this.#entries.find((e) => e.name === name)?.state;
  }

  // The installed plugin that holds a command word, and why it cannot serve it.
  owner(word: string): { name: string; version: string; failure?: CliError } | undefined {
    const entry = this.#entries.find((e) => e.claims.includes(word));
    if (entry?.plugin === undefined) return undefined;
    return {
      name: entry.name,
      version: entry.plugin.version,
      ...(entry.failure === undefined ? {} : { failure: entry.failure }),
    };
  }
}

function nameOf(stored: { state: string; name?: string; plugin?: { name: string } }): string {
  return stored.plugin?.name ?? stored.name ?? "";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
