// The contract between the core and a plugin. Every export is part of the plugin SDK (rule 9.7); this
// root holds types only.
import type { ChainFamily } from "../domain/types/index.js";
import type { ErrorCodeEntry } from "../domain/errors/codes.js";
import type { CapabilityPredicate } from "../application/services/capability/predicates.js";
import type { HostServices } from "./host-services.js";
import type { PluginChainSpec, PluginCommand, PluginFamilyBinding } from "./command.js";

// A plugin's entry module exports one function, `register(host: PluginHost): void`: synchronous, it
// declares only and performs no I/O. Name, version, SDK version, groups and credentials come from the
// plugin's manifest.
export interface PluginHost {
  readonly services: HostServices;
  command(definition: PluginCommand): void;
  chainCommand(spec: PluginChainSpec, family: ChainFamily, binding: PluginFamilyBinding): void;
  errorCodes(codes: Readonly<Record<string, ErrorCodeEntry>>): void;
  // Keys start with the plugin's name or one of its group names, followed by a dot.
  capabilities(predicates: Readonly<Record<string, CapabilityPredicate>>): void;
}
