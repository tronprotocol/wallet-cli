// A plugin package read from a registry tarball, as the plugin-source port returns it.
import type { PluginPackage } from "../../../application/ports/plugin-source.js";
import { ExecutionError } from "../../../domain/errors/index.js";
import { isPackagePath, type PluginSourceRecord } from "../../../domain/plugins/index.js";
import type { JsonValue } from "../../../domain/types/index.js";
import { readPackageTarball } from "./tar.js";

const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

function packageJson(bytes: Uint8Array | undefined): JsonValue {
  if (bytes === undefined) {
    throw new ExecutionError("plugin_invalid", "invalid plugin package: package.json is missing");
  }
  if (bytes.byteLength > MAX_PACKAGE_JSON_BYTES) {
    throw new ExecutionError("plugin_invalid", "invalid plugin package: package.json is too large");
  }
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8")) as JsonValue;
  } catch {
    throw new ExecutionError("plugin_invalid", "invalid plugin package: package.json is not JSON");
  }
}

export function archivePackage(
  archive: Uint8Array,
  origin: { source: PluginSourceRecord; integrity: string },
): PluginPackage {
  const files = readPackageTarball(archive);
  return {
    packageJson: packageJson(files.get("package.json")),
    file: (path) => (isPackagePath(path) ? files.get(path) : undefined),
    source: origin.source,
    integrity: origin.integrity,
  };
}
