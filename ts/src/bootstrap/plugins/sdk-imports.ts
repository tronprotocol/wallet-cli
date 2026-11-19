// Serves a plugin's import of the SDK runtime entries from the SDK object this process publishes.
import { registerHooks } from "node:module";
import { PLUGIN_SDK_GLOBAL, pluginSdkExportNames, type PluginSdkEntry } from "./sdk-object.js";

// The package root holds types only, so a built plugin imports nothing else from the SDK.
const RUNTIME_ENTRIES = [
  "domain",
  "application",
  "cli",
  "http",
] as const satisfies PluginSdkEntry[];

const URL_OF_SPECIFIER = new Map<string, string>(
  RUNTIME_ENTRIES.map((entry) => [
    `@tron-walletcli/plugin-sdk/${entry}`,
    `wallet-cli:plugin-sdk/${entry}`,
  ]),
);
const ENTRY_OF_URL = new Map<string, PluginSdkEntry>(
  RUNTIME_ENTRIES.map((entry) => [`wallet-cli:plugin-sdk/${entry}`, entry]),
);

let registered = false;

// Once per process, before the first plugin entry is imported; the SDK object must be published first.
export function registerPluginSdkImports(): void {
  if (registered) return;
  registered = true;
  registerHooks({
    // Runs for every import and require of the process: any other specifier goes on unchanged.
    resolve(specifier, context, nextResolve) {
      const url = URL_OF_SPECIFIER.get(specifier);
      if (url === undefined) return nextResolve(specifier, context);
      return { url, format: "module", shortCircuit: true };
    },
    load(url, context, nextLoad) {
      const entry = ENTRY_OF_URL.get(url);
      if (entry === undefined) return nextLoad(url, context);
      return { format: "module", source: pluginSdkSource(entry), shortCircuit: true };
    },
  });
}

export function pluginSdkSource(entry: PluginSdkEntry): string {
  const key = JSON.stringify(PLUGIN_SDK_GLOBAL.description);
  return [
    `const sdk = globalThis[Symbol.for(${key})].${entry};`,
    ...pluginSdkExportNames(entry).map((name) => `export const ${name} = sdk.${name};`),
    "",
  ].join("\n");
}
