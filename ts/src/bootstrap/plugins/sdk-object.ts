// The one copy of the plugin SDK an installed plugin uses; the SDK's runtime modules read it.
import * as domain from "../../plugin-sdk/domain.js";
import * as application from "../../plugin-sdk/application.js";
import * as cli from "../../plugin-sdk/cli.js";
import * as http from "../../plugin-sdk/http.js";

export const PLUGIN_SDK_GLOBAL = Symbol.for("wallet-cli.plugin-sdk");

// Every runtime export of the four runtime entries, by entry name; the SDK root holds types only.
export const PLUGIN_SDK_OBJECT = Object.freeze({
  domain: Object.freeze({ ...domain }),
  application: Object.freeze({ ...application }),
  cli: Object.freeze({ ...cli }),
  http: Object.freeze({ ...http }),
});

export type PluginSdkEntry = keyof typeof PLUGIN_SDK_OBJECT;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// The export names of one entry, sorted; each is written into generated module source.
export function pluginSdkExportNames(entry: PluginSdkEntry): string[] {
  const names = Object.keys(PLUGIN_SDK_OBJECT[entry]).sort();
  for (const name of names) {
    if (!IDENTIFIER.test(name) || name === "default") throw new Error(`cannot export ${name}`);
  }
  return names;
}

// Before the first import of an installed plugin.
export function publishPluginSdk(): void {
  if (Object.hasOwn(globalThis, PLUGIN_SDK_GLOBAL)) return;
  Object.defineProperty(globalThis, PLUGIN_SDK_GLOBAL, {
    value: PLUGIN_SDK_OBJECT,
    enumerable: false,
    writable: false,
    configurable: false,
  });
}
