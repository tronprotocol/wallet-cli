import { z } from "zod";
import type { CommandDefinition } from "../contracts/index.js";
import type { CommandRegistry } from "../registry/index.js";
import {
  PLUGIN_TRUST_NOTICE,
  type PluginInstallResult,
  type PluginListEntry,
  type PluginService,
  type PluginUninstallResult,
  type PluginUpdateResult,
} from "../../../../application/use-cases/plugin-service.js";
import type { PluginSourceRecord } from "../../../../domain/plugins/index.js";
import { sanitizeText } from "../render/scalars.js";

// One format for install and list: the source type, then the package spec.
function sourceText(source: PluginSourceRecord | undefined): string {
  if (source === undefined) return "-";
  return `${source.type} ${source.spec}`;
}

function formatInstall(result: PluginInstallResult): string {
  return [
    `installed ${result.name} ${result.version}`,
    `  groups: ${result.groups.join(", ")}`,
    `  source: ${sourceText(result.source)}`,
    ...(result.integrity ? [`  integrity: ${result.integrity}`] : []),
    "",
    result.notice,
  ]
    .map(sanitizeText)
    .join("\n");
}

function formatList(entries: PluginListEntry[]): string {
  const rows = entries.map((e) => [e.name, e.version ?? "-", e.state, sourceText(e.source)]);
  const head = ["NAME", "VERSION", "STATE", "SOURCE"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) =>
    cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ");
  const notes = entries.filter((e) => e.reason !== undefined).map((e) => `${e.name}: ${e.reason}`);
  return [line(head), ...rows.map(line), ...(notes.length ? ["", ...notes] : [])]
    .map(sanitizeText)
    .join("\n");
}

function formatUpdate(results: PluginUpdateResult[]): string {
  if (results.length === 0) return "no installed plugins";
  return results
    .map((r) => {
      switch (r.status) {
        case "updated":
          return `${r.name}: updated ${r.from} -> ${r.to}${r.incomplete ? `; ${r.incomplete}` : ""}`;
        case "unchanged":
          return `${r.name}: unchanged at ${r.version}`;
        case "failed":
          return `${r.name}: failed [${r.code}] ${r.message}`;
      }
    })
    .map(sanitizeText)
    .join("\n");
}

function formatUninstall(result: PluginUninstallResult): string {
  return sanitizeText(`uninstalled ${result.name}${result.version ? ` ${result.version}` : ""}`);
}

const SOURCES =
  "<package> is an npm package name as npm spells it (@scope/name or name), with an optional exact version or dist-tag (@scope/name@1.2.0, name@beta). Without one, the latest dist-tag is installed and recorded, as name@latest, so plugin update moves it. The package comes from the pluginRegistry config key and must match the registry's SHA-512 integrity value; npm is never run.";

export function registerPluginCommands(registry: CommandRegistry, service: PluginService): void {
  const installFields = z.object({
    spec: z
      .string()
      .min(1)
      .describe("npm package name of the plugin, with an optional version or dist-tag"),
  });
  registry.add({
    path: ["plugin", "install"],
    network: "none",
    wallet: "none",
    auth: "none",
    positionals: [{ field: "spec", placeholder: "package" }],
    summary: "Install a plugin",
    description: `Install a plugin and its command groups. ${SOURCES}\n\n${PLUGIN_TRUST_NOTICE}`,
    fields: installFields,
    input: installFields,
    examples: [
      { cmd: "wallet-cli plugin install @example/wallet-cli-plugin" },
      { cmd: "wallet-cli plugin install @example/wallet-cli-plugin@1.2.0" },
    ],
    formatText: formatInstall,
    run: async (ctx, _network, input) =>
      service.install(input.spec, ctx.config.pluginRegistry, ctx.deadline),
  } satisfies CommandDefinition<z.infer<typeof installFields>, PluginInstallResult>);

  const empty = z.object({});
  registry.add({
    path: ["plugin", "list"],
    network: "none",
    wallet: "none",
    auth: "none",
    summary: "List installed plugins",
    description:
      "List the installed plugins with their versions, state and sources. The state is ok, incompatible (with the side that needs an update) or broken (with the reason). An installation that cannot be read is listed as broken and may lack its version and source.",
    fields: empty,
    input: empty,
    examples: [{ cmd: "wallet-cli plugin list" }],
    formatText: formatList,
    run: async () => service.list(),
  } satisfies CommandDefinition<z.infer<typeof empty>, PluginListEntry[]>);

  const updateFields = z.object({
    name: z
      .string()
      .min(1)
      .optional()
      .describe(
        "installed name of the plugin to update, as plugin list shows it; omit to update all",
      ),
  });
  registry.add({
    path: ["plugin", "update"],
    network: "none",
    wallet: "none",
    auth: "none",
    positionals: [{ field: "name" }],
    summary: "Update installed plugins from the registry",
    description:
      "Fetch each installed plugin again from the registry it was installed from. A plugin installed with an exact version stays unchanged; one installed without a version or with a dist-tag moves to the version the registry now gives. Without a name every installed plugin is updated, and one failure does not stop the others. A failed update, with or without a name, carries every result in error.details.results, including an update that was installed before the failure.",
    fields: updateFields,
    input: updateFields,
    examples: [{ cmd: "wallet-cli plugin update" }, { cmd: "wallet-cli plugin update example" }],
    formatText: formatUpdate,
    run: async (ctx, _network, input) => service.update(input.name, ctx.deadline),
  } satisfies CommandDefinition<z.infer<typeof updateFields>, PluginUpdateResult[]>);

  const uninstallFields = z.object({
    name: z
      .string()
      .min(1)
      .describe("installed name of the plugin to uninstall, as plugin list shows it"),
  });
  registry.add({
    path: ["plugin", "uninstall"],
    network: "none",
    wallet: "none",
    auth: "none",
    positionals: [{ field: "name" }],
    summary: "Uninstall a plugin",
    description:
      "Uninstall a plugin and its command groups. The result of uninstalling an installation that cannot be read has no version.",
    fields: uninstallFields,
    input: uninstallFields,
    examples: [{ cmd: "wallet-cli plugin uninstall example" }],
    formatText: formatUninstall,
    run: async (ctx, _network, input) => {
      const result = service.uninstall(input.name);
      if (result.credentialsLeft) {
        ctx.warn(
          `config.yaml still holds credentials of plugin ${result.name}: ${result.credentialsLeft.join(", ")}; installing it again uses them; remove one with wallet-cli config <key> --unset`,
        );
      }
      return result;
    },
  } satisfies CommandDefinition<z.infer<typeof uninstallFields>, PluginUninstallResult>);
}
