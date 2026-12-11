// Validity of configuration values; loading, `config set`, and flags apply the same rules.
import type { OutputMode } from "../types/index.js";

export interface ValueRule<T> {
  accepts(value: unknown): value is T;
  // Completes "must be ...".
  description: string;
}

// The largest delay a Node timer accepts; 0 means no deadline.
export const MAX_TIMEOUT_MS = 2_147_483_647;

export const TIMEOUT_MS_RULE: ValueRule<number> = {
  accepts: (value): value is number =>
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_TIMEOUT_MS,
  description: `an integer from 0 to ${MAX_TIMEOUT_MS}`,
};

// Decimal digits only, so "", "1e3", and "0x10" do not pass as numbers; NaN fails the rule.
export function timeoutMsFromText(text: string): number {
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

export const OUTPUT_MODES = ["text", "json"] as const satisfies readonly OutputMode[];

export function isOutputMode(value: unknown): value is OutputMode {
  return OUTPUT_MODES.includes(value as OutputMode);
}

// The core's service credentials, read only from stdin and stored with mode 0600; networks.<id>.apiKey
// is the third. Plugins declare their own credential keys, which the core handles the same way.
export const CREDENTIAL_CONFIG_KEYS = ["tronlinkSecretId", "tronlinkSecretKey"] as const;
export type CredentialConfigKey = (typeof CREDENTIAL_CONFIG_KEYS)[number];
export const NETWORK_CREDENTIAL_FIELD = "apiKey";

// Every top-level key the core reads from config.yaml; a plugin may not declare one as a credential.
export const CORE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "defaultNetwork",
  "defaultOutput",
  "timeoutMs",
  "pluginRegistry",
  "networks",
  "aliases",
  "price",
  "tronlinkSecretId",
  "tronlinkSecretKey",
  "tronlinkChannel",
]);

// A plugin credential key: one word of letters and digits that starts with a lower-case letter.
export const PLUGIN_CREDENTIAL_KEY = /^[a-z][A-Za-z0-9]{0,63}$/;

export function isCredentialConfigKey(key: string): key is CredentialConfigKey {
  return (CREDENTIAL_CONFIG_KEYS as readonly string[]).includes(key);
}

// Credentials and the TronLink channel share this shape.
export const CREDENTIAL_VALUE_RULE: ValueRule<string> = {
  accepts: (value): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(value),
  description: "1 to 256 characters without control characters",
};

// A top-level config.yaml entry that a plugin credential write can have made. It is protected and
// masked whether or not a plugin that declares the key is installed or readable now.
export function isStoredPluginCredential(key: string, value: unknown): value is string {
  return (
    PLUGIN_CREDENTIAL_KEY.test(key) &&
    !CORE_CONFIG_KEYS.has(key) &&
    CREDENTIAL_VALUE_RULE.accepts(value)
  );
}

// HTTP token syntax excludes separators and control characters that permit header injection.
export const HEADER_NAME_RULE: ValueRule<string> = {
  accepts: (value): value is string =>
    typeof value === "string" && /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(value.trim()),
  description: "an HTTP header name: 1 to 64 characters, no spaces, colons or control characters",
};

// Without a trailing slash, so `<registry>/<package>` is one join.
export function normalizeRegistryUrl(value: string): string {
  return new URL(value.trim()).toString().replace(/\/+$/, "");
}

export const HTTP_URL_RULE: ValueRule<string> = {
  accepts: (value): value is string => {
    if (typeof value !== "string") return false;
    try {
      const protocol = new URL(value.trim()).protocol;
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  },
  description: "an absolute http(s) URL",
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

// Plugin code runs in the wallet process and its integrity comes from the same response as the
// package, so only TLS or a loopback host keeps a network attacker from swapping both.
export const REGISTRY_URL_RULE: ValueRule<string> = {
  accepts: (value): value is string => {
    if (typeof value !== "string") return false;
    try {
      const url = new URL(value.trim());
      return (
        url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
      );
    } catch {
      return false;
    }
  },
  description: "an absolute https URL, or http for 127.0.0.1, [::1] or localhost",
};

/**
 * Sets one field of a network's configuration, keyed by its canonical id. Entries that name the
 * same network by an alias are folded into it first: two keys for one network are invalid.
 */
export function withNetworkField<V>(
  entries: Readonly<Record<string, Readonly<Record<string, V>>>>,
  id: string,
  sameNetwork: (key: string) => boolean,
  field: string,
  value: V,
): Record<string, Record<string, V>> {
  const kept: Record<string, Record<string, V>> = {};
  let folded: Record<string, V> = {};
  for (const [key, fields] of Object.entries(entries)) {
    if (sameNetwork(key)) folded = { ...folded, ...fields };
    else kept[key] = { ...fields };
  }
  return { ...kept, [id]: { ...folded, [field]: value } };
}
