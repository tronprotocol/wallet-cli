// Plugin packages: the manifest a package declares, SDK compatibility, and install sources.
import satisfies from "semver/functions/satisfies.js";
import gtr from "semver/ranges/gtr.js";
import ltr from "semver/ranges/ltr.js";
import validRange from "semver/ranges/valid.js";
import { ExecutionError, UsageError } from "../errors/index.js";
import type { ChainFamily } from "../family/chain-family.js";
import type { JsonValue } from "../types/network.js";
import { CORE_CONFIG_KEYS, PLUGIN_CREDENTIAL_KEY } from "../config/index.js";

// The plugin SDK this wallet-cli provides; plugin-sdk/package.json carries the same version.
export const PLUGIN_SDK_VERSION = "1.1.0";

// Plugin names and command group words; a name is also the install directory name.
export const PLUGIN_WORD = /^[a-z0-9][a-z0-9-]{0,63}$/;

// The name `plugin update` and `plugin uninstall` take: the installed name, not a path or a package.
export function assertPluginName(name: string): void {
  if (!PLUGIN_WORD.test(name)) {
    throw new UsageError(
      "invalid_value",
      `"${name}" is not a plugin name; give the installed name that plugin list shows`,
    );
  }
}

// semver.org 2.0.0: no leading zero in a numeric identifier, no empty identifier.
const NUMERIC = "(?:0|[1-9]\\d*)";
const PRERELEASE_ID = `(?:${NUMERIC}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const BUILD_ID = "[0-9A-Za-z-]+";
const SEMVER = new RegExp(
  `^${NUMERIC}\\.${NUMERIC}\\.${NUMERIC}` +
    `(?:-${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*)?(?:\\+${BUILD_ID}(?:\\.${BUILD_ID})*)?$`,
);
const FAMILIES: readonly ChainFamily[] = ["tron", "evm"];
const MAX_TEXT = 2000;

export interface PluginGroupManifest {
  readonly name: string;
  readonly summary: string;
  readonly description?: string;
  readonly families: readonly ChainFamily[];
}

// A top-level config.yaml key the plugin reads as a credential.
export interface PluginCredentialManifest {
  readonly key: string;
  // One line in the help of the config command.
  readonly summary: string;
}

// `walletCli.plugin` of the package's package.json, with the package version.
export interface PluginManifest {
  readonly name: string;
  readonly version: string;
  // The semver range of plugin SDK versions the plugin works with, as declared.
  readonly sdkVersion: string;
  // Relative to the package root.
  readonly entry: string;
  readonly groups: readonly PluginGroupManifest[];
  // Empty when the manifest lists none.
  readonly credentials: readonly PluginCredentialManifest[];
}

export interface PluginSourceRecord {
  readonly type: "registry";
  readonly spec: string;
  readonly registry: string;
}

function invalid(message: string): ExecutionError {
  return new ExecutionError("plugin_invalid", `invalid plugin package: ${message}`);
}

function isRecord(value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: JsonValue | undefined, field: string, optional = false): string | undefined {
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string" || value.trim() === "" || value.length > MAX_TEXT) {
    throw invalid(`${field} must be a non-empty string of at most ${MAX_TEXT} characters`);
  }
  return value;
}

function semver(value: JsonValue | undefined, field: string): string {
  const version = text(value, field)!;
  if (!SEMVER.test(version)) throw invalid(`${field} "${version}" is not a semantic version`);
  return version;
}

// `text` comes first: the library reads a blank range as "*".
function semverRange(value: JsonValue | undefined, field: string): string {
  const range = text(value, field)!;
  if (validRange(range) === null) throw invalid(`${field} "${range}" is not a semver range`);
  return range;
}

// A normalized relative path inside the package: no `..`, `.`, empty or absolute segments.
export function isPackagePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/.test(path)) {
    return false;
  }
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export const MAX_PLUGIN_FILE_PATH_LENGTH = 255;
export const MAX_PLUGIN_FILE_PATH_SEGMENTS = 32;
const PLUGIN_FILE_SEGMENT = /^[A-Za-z0-9._@+-]+$/;
// Windows opens a device for these names, with any extension.
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

// A path inside a plugin package. Stricter than npm's extraction, so a path that extraction or a
// file system could write under another name is refused rather than read differently.
export function isPluginFilePath(path: string): boolean {
  if (path.length > MAX_PLUGIN_FILE_PATH_LENGTH) return false;
  const segments = path.split("/");
  return (
    segments.length <= MAX_PLUGIN_FILE_PATH_SEGMENTS &&
    segments.every(
      // Windows drops a trailing dot, so `a.mjs.` would be written as `a.mjs`.
      (s) => PLUGIN_FILE_SEGMENT.test(s) && !s.endsWith(".") && !WINDOWS_DEVICE_NAME.test(s),
    )
  );
}

// The first path that, ignoring case, equals another path or one of its parent directories but is
// spelled differently. A case-insensitive file system would write both to one place.
export function findCaseCollision(paths: Iterable<string>): string | undefined {
  // With a trailing "/", every path that shares a directory follows it, so neighbours suffice.
  const sorted = [...paths]
    .map((path) => `${path}/`)
    .sort((a, b) => {
      const [x, y] = [a.toLowerCase(), b.toLowerCase()];
      return x < y ? -1 : x > y ? 1 : 0;
    });
  for (let i = 1; i < sorted.length; i++) {
    const [a, b] = [sorted[i - 1]!, sorted[i]!];
    const [x, y] = [a.toLowerCase(), b.toLowerCase()];
    let shared = 0;
    for (let at = 0; at < x.length && x[at] === y[at]; at++) if (x[at] === "/") shared = at;
    if (a.slice(0, shared) !== b.slice(0, shared)) return b.slice(0, shared);
  }
  return undefined;
}

function group(value: JsonValue, index: number): PluginGroupManifest {
  if (!isRecord(value)) throw invalid(`groups[${index}] must be an object`);
  const name = text(value.name, `groups[${index}].name`)!;
  if (!PLUGIN_WORD.test(name)) throw invalid(`group name "${name}" is not a valid command word`);
  const families = value.families;
  if (
    !Array.isArray(families) ||
    !families.every((f) => typeof f === "string" && (FAMILIES as string[]).includes(f))
  ) {
    throw invalid(`groups[${index}].families must list chain families (${FAMILIES.join(", ")})`);
  }
  const description = text(value.description, `groups[${index}].description`, true);
  return {
    name,
    summary: text(value.summary, `groups[${index}].summary`)!,
    ...(description === undefined ? {} : { description }),
    families: families as ChainFamily[],
  };
}

function credential(value: JsonValue, index: number): PluginCredentialManifest {
  if (!isRecord(value)) throw invalid(`credentials[${index}] must be an object`);
  const key = value.key;
  if (typeof key !== "string" || !PLUGIN_CREDENTIAL_KEY.test(key)) {
    throw invalid(
      `credentials[${index}].key must be one word of letters and digits that starts with a lower-case letter`,
    );
  }
  if (CORE_CONFIG_KEYS.has(key))
    throw invalid(`credential key "${key}" is a core configuration key`);
  const summary = text(value.summary, `credentials[${index}].summary`)!;
  if (/[\r\n]/.test(summary)) throw invalid(`credentials[${index}].summary must be one line`);
  return { key, summary };
}

// The credential keys a plugin declares, in the manifest or in its definition; absent means none.
export function parsePluginCredentials(value: JsonValue | undefined): PluginCredentialManifest[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid("walletCli.plugin.credentials must be a list");
  const parsed = value.map(credential);
  const keys = parsed.map((c) => c.key);
  if (new Set(keys).size !== keys.length) throw invalid("a credential key is listed twice");
  return parsed;
}

// One entry per key: the first declaration in the given order keeps its summary.
export function mergeCredentials(
  declarations: readonly (readonly PluginCredentialManifest[])[],
): PluginCredentialManifest[] {
  const merged = new Map<string, PluginCredentialManifest>();
  for (const list of declarations) {
    for (const c of list) if (!merged.has(c.key)) merged.set(c.key, c);
  }
  return [...merged.values()];
}

// Reads the plugin manifest of a package.json; a package without one is not a plugin.
export function parsePluginManifest(packageJson: JsonValue): PluginManifest {
  if (!isRecord(packageJson)) throw invalid("package.json is not an object");
  const walletCli = packageJson.walletCli;
  const plugin = isRecord(walletCli) ? walletCli.plugin : undefined;
  if (!isRecord(plugin)) throw invalid("package.json has no walletCli.plugin manifest");
  const name = text(plugin.name, "walletCli.plugin.name")!;
  if (!PLUGIN_WORD.test(name)) throw invalid(`plugin name "${name}" is not valid`);
  const version = semver(packageJson.version, "version");
  const entry = text(plugin.entry, "walletCli.plugin.entry")!;
  if (!isPackagePath(entry) || !/\.m?js$/.test(entry)) {
    throw invalid(`entry "${entry}" must be a .mjs or .js path inside the package`);
  }
  const groups = plugin.groups;
  if (!Array.isArray(groups) || groups.length === 0) {
    throw invalid("walletCli.plugin.groups must list at least one command group");
  }
  const parsed = groups.map(group);
  const names = parsed.map((g) => g.name);
  if (new Set(names).size !== names.length) throw invalid("a command group is listed twice");
  return {
    name,
    version,
    sdkVersion: semverRange(plugin.sdkVersion, "walletCli.plugin.sdkVersion"),
    entry,
    groups: parsed,
    credentials: parsePluginCredentials(plugin.credentials),
  };
}

export type PluginCompatibility =
  | { readonly compatible: true }
  | {
      readonly compatible: false;
      // Which side must be updated so the two match; absent when neither update is sure to help.
      readonly update?: "wallet-cli" | "plugin";
      readonly reason: string;
    };

// Compatible when this wallet-cli's plugin SDK version satisfies the plugin's declared range.
export function pluginCompatibility(sdkVersion: string): PluginCompatibility {
  if (satisfies(PLUGIN_SDK_VERSION, sdkVersion)) return { compatible: true };
  const reason = `it needs plugin SDK ${sdkVersion}; this wallet-cli provides plugin SDK ${PLUGIN_SDK_VERSION}`;
  if (gtr(PLUGIN_SDK_VERSION, sdkVersion)) return { compatible: false, update: "plugin", reason };
  if (ltr(PLUGIN_SDK_VERSION, sdkVersion)) {
    return { compatible: false, update: "wallet-cli", reason };
  }
  return { compatible: false, reason };
}

// The declared range, this wallet-cli's SDK version, and the side to update when one is known.
export function incompatibleReason(
  name: string,
  compatibility: Extract<PluginCompatibility, { compatible: false }>,
): string {
  if (compatibility.update === undefined) return compatibility.reason;
  const fix =
    compatibility.update === "wallet-cli"
      ? "update wallet-cli to use it"
      : `update the plugin ${name} to a build for this wallet-cli`;
  return `${compatibility.reason}; ${fix}`;
}

export function incompatiblePlugin(
  name: string,
  compatibility: Extract<PluginCompatibility, { compatible: false }>,
): ExecutionError {
  return new ExecutionError(
    "plugin_incompatible",
    `plugin ${name} is incompatible: ${incompatibleReason(name, compatibility)}`,
    {
      plugin: name,
      ...(compatibility.update === undefined ? {} : { update: compatibility.update }),
    },
  );
}

export function pluginConflict(message: string): UsageError {
  return new UsageError("plugin_conflict", message);
}

// A registry package, by name and an exact version or dist-tag.
export interface RegistrySpec {
  readonly name: string;
  readonly version: string;
}

// The dist-tag a package name without a version resolves to, as npm resolves it.
export const DEFAULT_DIST_TAG = "latest";

// npm's rules for a new package name: lower case, URL-safe, an optional scope, neither part
// starting with "." or "_", and the special characters ~'!()* only in the scope.
const PACKAGE_SCOPE = /^@[a-z0-9~'!()*-][a-z0-9._~'!()*-]*$/;
const PACKAGE_PART = /^[a-z0-9-][a-z0-9._-]*$/;
const EXCLUDED_PACKAGE_NAMES = new Set(["node_modules", "favicon.ico"]);

function isPackageName(name: string): boolean {
  if (name.length > 214 || EXCLUDED_PACKAGE_NAMES.has(name)) return false;
  const slash = name.indexOf("/");
  if (slash === -1) return !name.startsWith("-") && PACKAGE_PART.test(name);
  return PACKAGE_SCOPE.test(name.slice(0, slash)) && PACKAGE_PART.test(name.slice(slash + 1));
}
const DIST_TAG = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

// An npm package name as npm spells it, with an optional exact version or dist-tag: `pkg`,
// `@scope/pkg`, `pkg@1.2.3`, `@scope/pkg@beta`; version ranges are refused. No version means the
// default dist-tag.
export function parseRegistrySpec(text: string): RegistrySpec {
  const at = text.lastIndexOf("@");
  const hasVersion = at > 0;
  const name = hasVersion ? text.slice(0, at) : text;
  const version = hasVersion ? text.slice(at + 1) : undefined;
  // Input that ends in .tgz or .tar.gz names a packed archive, although npm accepts demo-1.0.0.tgz as a
  // package name; with a version or dist-tag after it, such a name is a registry package.
  if (!isPackageName(name) || /\.(tgz|tar\.gz)$/i.test(text)) {
    throw new UsageError(
      "invalid_value",
      `"${text}" is not an npm package name; a plugin is installed by its npm package name, such as @example/wallet-cli-plugin`,
    );
  }
  if (version !== undefined && !SEMVER.test(version) && !DIST_TAG.test(version)) {
    throw new UsageError(
      "invalid_value",
      `"${version}" is not an exact version or a dist-tag; version ranges are not supported`,
    );
  }
  return { name, version: version ?? DEFAULT_DIST_TAG };
}

// Parses back to the same spec.
export function formatRegistrySpec(spec: RegistrySpec): string {
  return `${spec.name}@${spec.version}`;
}

// An exact version stays where it is on update; a dist-tag moves.
export function isPinned(spec: RegistrySpec): boolean {
  return SEMVER.test(spec.version);
}
