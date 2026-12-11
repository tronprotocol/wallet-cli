import { describe, it, expect, vi } from "vitest";
import { ConfigService } from "./config-service.js";
import type { ConfigDocumentRepository } from "../ports/config-document-repository.js";
import type { NetworkRegistry } from "../ports/network-registry.js";
import type { Config } from "../../domain/types/index.js";
import { PLUGIN_CREDENTIALS } from "../../domain/plugins/__test-support__/credentials.js";

const effective = { timeoutMs: 180_000, networks: {}, credentials: new Map() } as unknown as Config;

// A plugin credential lives in `credentials`; a core one is a field of its own.
function configuredWith(key: string, value: string): Config {
  return key.startsWith("tronlink")
    ? ({ ...effective, [key]: value } as Config)
    : { ...effective, credentials: new Map([[key, value]]) };
}
const networks = {} as NetworkRegistry;

function service(): { svc: ConfigService; update: ReturnType<typeof vi.fn> } {
  const update = vi.fn(
    (fn: (c: unknown) => { document: unknown; result: unknown }) => fn({}).result,
  );
  const docs = { update } as unknown as ConfigDocumentRepository;
  return { svc: new ConfigService(docs, PLUGIN_CREDENTIALS), update };
}

describe("ConfigService timeoutMs validation", () => {
  it.each(["-5", "1.5", "", "1e3", "abc", "2147483648"])("rejects %j", (value) => {
    const { svc, update } = service();
    expect(() => svc.execute({ key: "timeoutMs", value }, effective, networks)).toThrow(
      /timeoutMs must be an integer from 0 to 2147483647/,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["0", 0],
    ["5000", 5000],
    ["2147483647", 2147483647],
  ])("accepts %s", (value, stored) => {
    const { svc } = service();
    expect(svc.execute({ key: "timeoutMs", value }, effective, networks)).toMatchObject({
      key: "timeoutMs",
      value: stored,
    });
  });
});

describe("ConfigService pluginRegistry", () => {
  it.each(["http://registry.example.com", "http://192.168.1.10:4873", "ftp://127.0.0.1"])(
    "rejects %s",
    (value) => {
      const { svc, update } = service();
      expect(() => svc.execute({ key: "pluginRegistry", value }, effective, networks)).toThrow(
        /pluginRegistry must be an absolute https URL, or http for 127.0.0.1, \[::1\] or localhost/,
      );
      expect(update).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["https://registry.example.com/", "https://registry.example.com"],
    ["http://127.0.0.1:4873", "http://127.0.0.1:4873"],
    ["http://[::1]:4873", "http://[::1]:4873"],
    ["http://localhost:4873/", "http://localhost:4873"],
  ])("accepts %s", (value, stored) => {
    const { svc } = service();
    expect(svc.execute({ key: "pluginRegistry", value }, effective, networks)).toMatchObject({
      key: "pluginRegistry",
      value: stored,
    });
  });
});

describe("ConfigService waitTimeoutMs", () => {
  it("is an unknown key for reads and writes", () => {
    const { svc, update } = service();
    expect(svc.execute({}, effective, networks)).not.toHaveProperty("waitTimeoutMs");
    expect(() => svc.execute({ key: "waitTimeoutMs" }, effective, networks)).toThrow();
    expect(() => svc.execute({ key: "waitTimeoutMs", value: "0" }, effective, networks)).toThrow();
    expect(update).not.toHaveBeenCalled();
  });
});

describe("ConfigService unknown key message", () => {
  const hint =
    "; run 'wallet-cli plugin list' to see the installed plugins; if a plugin provides it, add it with 'wallet-cli plugin install <package>'";

  it("points to the plugins for a key a plugin could declare", () => {
    const { svc } = service();
    expect(() => svc.assertKnownKey("gasfreeApiKey")).toThrow(
      expect.objectContaining({
        code: "invalid_value",
        message: `unknown config key: gasfreeApiKey${hint}`,
      }),
    );
  });

  it.each(["foo.bar", "Foo", "price"])("keeps the plain message for %j", (key) => {
    const { svc } = service();
    expect(() => svc.assertKnownKey(key)).toThrow(
      expect.objectContaining({ code: "invalid_value", message: `unknown config key: ${key}` }),
    );
  });
});

describe("ConfigService TronLink credentials", () => {
  it("validates the exact public config keys and masks the secret key", () => {
    const { svc } = service();
    expect(
      svc.execute({ key: "tronlinkSecretId", value: "TEST" }, effective, networks),
    ).toMatchObject({ key: "tronlinkSecretId", value: "********" });
    expect(
      svc.execute({ key: "tronlinkSecretKey", value: "TESTTESTTEST" }, effective, networks),
    ).toMatchObject({ key: "tronlinkSecretKey", value: "********" });
  });

  it("never returns an effective secret key in config views", () => {
    const configured = { ...effective, tronlinkSecretKey: "secret" };
    const { svc } = service();
    expect(svc.execute({}, configured, networks)).toMatchObject({ tronlinkSecretKey: "********" });
    expect(svc.execute({ key: "tronlinkSecretKey" }, configured, networks)).toEqual({
      key: "tronlinkSecretKey",
      value: "********",
    });
  });

  it("rejects empty, oversized, and control-character credentials", () => {
    const { svc, update } = service();
    for (const value of ["", "x".repeat(257), "bad\nvalue"]) {
      expect(() => svc.execute({ key: "tronlinkChannel", value }, effective, networks)).toThrow();
    }
    expect(update).not.toHaveBeenCalled();
  });
});

describe("ConfigService plugin credentials", () => {
  it("writes the documented flat keys and masks the API secret", () => {
    const { svc } = service();
    expect(svc.execute({ key: "demoApiKey", value: "TEST" }, effective, networks)).toMatchObject({
      key: "demoApiKey",
      value: "********",
    });
    expect(
      svc.execute({ key: "demoApiSecret", value: "TESTTESTTEST" }, effective, networks),
    ).toMatchObject({ key: "demoApiSecret", value: "********" });
  });

  it("never returns an effective API secret in config views", () => {
    const configured = configuredWith("demoApiSecret", "secret");
    const { svc } = service();
    expect(svc.execute({}, configured, networks)).toMatchObject({ demoApiSecret: "********" });
    expect(svc.execute({ key: "demoApiSecret" }, configured, networks)).toEqual({
      key: "demoApiSecret",
      value: "********",
    });
  });
});

describe("ConfigService configuration of a second plugin key", () => {
  it("masks the API key in write and read receipts", () => {
    const { svc } = service();
    expect(
      svc.execute({ key: "otherApiKey", value: "other_test_secret" }, effective, networks),
    ).toMatchObject({ key: "otherApiKey", value: "********", input: "********" });

    const configured = configuredWith("otherApiKey", "other_test_secret");
    expect(svc.execute({}, configured, networks)).toMatchObject({ otherApiKey: "********" });
    expect(svc.execute({ key: "otherApiKey" }, configured, networks)).toEqual({
      key: "otherApiKey",
      value: "********",
    });
  });
});

const twoNetworks = {
  credentials: new Map(),
  timeoutMs: 60_000,
  waitTimeoutMs: 60_000,
  aliases: { nile: "tron:3448148188", sepolia: "eip155:11155111" },
  networks: {
    "tron:3448148188": { id: "tron:3448148188", httpEndpoint: "https://nile.trongrid.io" },
    "eip155:11155111": { id: "eip155:11155111", httpEndpoint: "https://sepolia.example/abc123" },
  },
} as unknown as Config;

const registry = {
  resolve: (id: string) => {
    const key = { nile: "tron:3448148188", sepolia: "eip155:11155111" }[id] ?? id;
    const net = (twoNetworks.networks as Record<string, unknown>)[key];
    if (!net) throw new Error(`unknown network: ${id}`);
    return net;
  },
} as unknown as NetworkRegistry;

describe("ConfigService networks view", () => {
  it("maps each canonical id to its configurable fields, endpoint trimmed to the host", () => {
    const { svc } = service();
    expect(svc.execute({ key: "networks" }, twoNetworks, registry)).toMatchObject({
      key: "networks",
      value: {
        "tron:3448148188": { httpEndpoint: "nile.trongrid.io" },
        "eip155:11155111": { httpEndpoint: "sepolia.example" },
      },
    });
  });
});

describe("ConfigService networks.<id>.httpEndpoint", () => {
  it("writes an endpoint addressed by canonical id", () => {
    const { svc, update } = service();
    const result = svc.execute(
      { key: "networks.eip155:11155111.httpEndpoint", value: "https://my-node.example/key" },
      twoNetworks,
      registry,
    );

    expect(result).toMatchObject({ key: "networks.eip155:11155111.httpEndpoint" });
    expect(update).toHaveBeenCalled();
  });

  it("normalises an alias in the key to the canonical id", () => {
    const { svc, update } = service();
    svc.execute(
      { key: "networks.sepolia.httpEndpoint", value: "https://my-node.example" },
      twoNetworks,
      registry,
    );

    const document = update.mock.calls[0]![0]({}).document as Record<string, any>;
    expect(Object.keys(document.networks)).toEqual(["eip155:11155111"]);
  });

  it("folds an alias-keyed entry into the canonical id instead of adding a second one", () => {
    const { svc, update } = service();
    svc.execute(
      { key: "networks.eip155:11155111.httpEndpoint", value: "https://new.example" },
      twoNetworks,
      registry,
    );

    const document = update.mock.calls[0]![0]({
      networks: { sepolia: { httpEndpoint: "https://old.example", apiKeyHeader: "X-Key" } },
    }).document as Record<string, any>;
    expect(Object.keys(document.networks)).toEqual(["eip155:11155111"]);
    expect(document.networks["eip155:11155111"]).toEqual({
      httpEndpoint: "https://new.example/",
      apiKeyHeader: "X-Key",
    });
  });

  it("rejects an unknown network in the key", () => {
    const { svc } = service();
    expect(() =>
      svc.execute(
        { key: "networks.dogechain.httpEndpoint", value: "https://x" },
        twoNetworks,
        registry,
      ),
    ).toThrow(/dogechain/);
  });

  it("rejects a non-https endpoint", () => {
    const { svc } = service();
    expect(() =>
      svc.execute(
        { key: "networks.nile.httpEndpoint", value: "ftp://nope" },
        twoNetworks,
        registry,
      ),
    ).toThrow();
  });

  it("rejects a networks sub-key other than httpEndpoint", () => {
    const { svc } = service();
    expect(() =>
      svc.execute({ key: "networks.nile.chainId", value: "9" }, twoNetworks, registry),
    ).toThrow(/httpEndpoint/);
  });
});

describe("ConfigService alias book view", () => {
  it("exposes the book as a read-only key", () => {
    const { svc } = service();
    expect(svc.execute({ key: "aliases" }, twoNetworks, registry)).toMatchObject({
      key: "aliases",
      value: { nile: "tron:3448148188", sepolia: "eip155:11155111" },
    });
  });

  it("includes the book in the whole-config view", () => {
    const { svc } = service();
    expect(svc.execute({}, twoNetworks, registry)).toMatchObject({
      aliases: { nile: "tron:3448148188" },
    });
  });

  it("refuses to write it", () => {
    const { svc, update } = service();
    expect(() => svc.execute({ key: "aliases", value: "x" }, twoNetworks, registry)).toThrow(
      /read-only/,
    );
    expect(update).not.toHaveBeenCalled();
  });
});

describe("ConfigService reads a nested network key", () => {
  it("returns the endpoint instead of demanding a value", () => {
    const { svc } = service();
    expect(
      svc.execute({ key: "networks.eip155:11155111.httpEndpoint" }, twoNetworks, registry),
    ).toEqual({
      key: "networks.eip155:11155111.httpEndpoint",
      value: "https://sepolia.example/abc123",
    });
  });

  it("resolves an alias in the key when reading, exactly as when writing", () => {
    const { svc } = service();
    expect(
      svc.execute({ key: "networks.sepolia.httpEndpoint" }, twoNetworks, registry),
    ).toMatchObject({ key: "networks.eip155:11155111.httpEndpoint" });
  });

  it("reads back what was just written", () => {
    const { svc } = service();
    expect(svc.execute({ key: "networks.nile.httpEndpoint" }, twoNetworks, registry)).toMatchObject(
      { value: "https://nile.trongrid.io" },
    );
  });

  it("still rejects an unwritable sub-key when reading", () => {
    const { svc } = service();
    expect(() => svc.execute({ key: "networks.nile.chainId" }, twoNetworks, registry)).toThrow(
      /httpEndpoint/,
    );
  });
});

const keyedNetworks = {
  credentials: new Map(),
  timeoutMs: 60_000,
  waitTimeoutMs: 60_000,
  aliases: { nile: "tron:3448148188", sepolia: "eip155:11155111" },
  networks: {
    "tron:3448148188": {
      id: "tron:3448148188",
      httpEndpoint: "https://nile.trongrid.io",
      apiKeyHeader: "TRON-PRO-API-KEY",
      apiKey: "topsecret",
    },
    "eip155:11155111": { id: "eip155:11155111", httpEndpoint: "https://sepolia.example/abc123" },
  },
} as unknown as Config;

const keyedRegistry = {
  resolve: (id: string) => {
    const key = { nile: "tron:3448148188", sepolia: "eip155:11155111" }[id] ?? id;
    const net = (keyedNetworks.networks as Record<string, unknown>)[key];
    if (!net) throw new Error(`unknown network: ${id}`);
    return net;
  },
} as unknown as NetworkRegistry;

describe("ConfigService network subtree read", () => {
  it("reads one network as its configurable fields", () => {
    const { svc } = service();
    expect(svc.execute({ key: "networks.tron:3448148188" }, keyedNetworks, keyedRegistry)).toEqual({
      key: "networks.tron:3448148188",
      value: {
        httpEndpoint: "https://nile.trongrid.io",
        apiKeyHeader: "TRON-PRO-API-KEY",
        apiKey: "********",
      },
    });
  });

  it("gives the full endpoint URL when a single network is named", () => {
    const { svc } = service();
    expect(
      svc.execute({ key: "networks.eip155:11155111" }, keyedNetworks, keyedRegistry),
    ).toMatchObject({ value: { httpEndpoint: "https://sepolia.example/abc123" } });
  });

  it("resolves an alias to the canonical id, exactly as the leaf read does", () => {
    const { svc } = service();
    expect(svc.execute({ key: "networks.sepolia" }, keyedNetworks, keyedRegistry)).toMatchObject({
      key: "networks.eip155:11155111",
    });
  });

  it("omits fields the network has not configured", () => {
    const { svc } = service();
    const value = (
      svc.execute({ key: "networks.eip155:11155111" }, keyedNetworks, keyedRegistry) as {
        value: Record<string, unknown>;
      }
    ).value;
    expect(Object.keys(value)).toEqual(["httpEndpoint"]);
  });

  it("rejects an unknown network", () => {
    const { svc } = service();
    expect(() => svc.execute({ key: "networks.dogechain" }, keyedNetworks, keyedRegistry)).toThrow(
      /dogechain/,
    );
  });
});

describe("ConfigService network listings keep endpoints host-only", () => {
  it("nests each network under its id in the networks view", () => {
    const { svc } = service();
    expect(svc.execute({ key: "networks" }, keyedNetworks, keyedRegistry)).toMatchObject({
      key: "networks",
      value: {
        "tron:3448148188": {
          httpEndpoint: "nile.trongrid.io",
          apiKeyHeader: "TRON-PRO-API-KEY",
          apiKey: "********",
        },
        "eip155:11155111": { httpEndpoint: "sepolia.example" },
      },
    });
  });

  it("nests them the same way in the whole-config view", () => {
    const { svc } = service();
    expect(svc.execute({}, keyedNetworks, keyedRegistry)).toMatchObject({
      networks: { "tron:3448148188": { httpEndpoint: "nile.trongrid.io" } },
    });
  });
});

describe("ConfigService apiKey is write-only", () => {
  it("masks it in the leaf read", () => {
    const { svc } = service();
    expect(svc.execute({ key: "networks.nile.apiKey" }, keyedNetworks, keyedRegistry)).toEqual({
      key: "networks.tron:3448148188.apiKey",
      value: "********",
    });
  });

  it("masks it when the whole config is dumped", () => {
    const { svc } = service();
    expect(JSON.stringify(svc.execute({}, keyedNetworks, keyedRegistry))).not.toContain(
      "topsecret",
    );
  });
});

describe("ConfigService writes the API-key pair", () => {
  it("writes apiKeyHeader under the canonical id", () => {
    const { svc, update } = service();
    expect(
      svc.execute(
        { key: "networks.nile.apiKeyHeader", value: "TRON-PRO-API-KEY" },
        keyedNetworks,
        keyedRegistry,
      ),
    ).toMatchObject({ key: "networks.tron:3448148188.apiKeyHeader", value: "TRON-PRO-API-KEY" });
    const document = update.mock.calls[0]![0]({}).document as Record<string, any>;
    expect(document.networks["tron:3448148188"]).toEqual({ apiKeyHeader: "TRON-PRO-API-KEY" });
  });

  it("never echoes the apiKey it just wrote", () => {
    const { svc, update } = service();
    expect(
      svc.execute(
        { key: "networks.nile.apiKey", value: "topsecret" },
        keyedNetworks,
        keyedRegistry,
      ),
    ).toMatchObject({
      key: "networks.tron:3448148188.apiKey",
      value: "********",
      input: "********",
    });
    const document = update.mock.calls[0]![0]({}).document as Record<string, any>;
    expect(document.networks["tron:3448148188"].apiKey).toBe("topsecret");
  });

  it("rejects a header name that is not an HTTP token", () => {
    const { svc, update } = service();
    for (const bad of ["X-Key: injected", "X-Key\nHost: evil", "", "X Key"]) {
      expect(() =>
        svc.execute(
          { key: "networks.nile.apiKeyHeader", value: bad },
          keyedNetworks,
          keyedRegistry,
        ),
      ).toThrow();
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("rejects an apiKey with control characters", () => {
    const { svc } = service();
    expect(() =>
      svc.execute({ key: "networks.nile.apiKey", value: "abc\ndef" }, keyedNetworks, keyedRegistry),
    ).toThrow();
  });

  it("still rejects a sub-key outside the configurable set", () => {
    const { svc } = service();
    expect(() =>
      svc.execute({ key: "networks.nile.chainId", value: "9" }, keyedNetworks, keyedRegistry),
    ).toThrow(/apiKeyHeader/);
  });
});

it.each(["tronlinkSecretId", "tronlinkSecretKey", "demoApiKey", "demoApiSecret", "otherApiKey"])(
  "never echoes %s in config outputs",
  (key) => {
    const { svc } = service();
    const value = "sentinel-secret-123";
    const configured = configuredWith(key, value);
    for (const result of [
      svc.execute({}, configured, networks),
      svc.execute({ key }, configured, networks),
      svc.execute({ key, value }, configured, networks),
    ]) {
      expect(JSON.stringify(result)).not.toContain(value);
    }
  },
);

describe("ConfigService plugin credentials no plugin declares", () => {
  const stored = configuredWith("goneApiKey", "orphan-secret");
  function orphanService(document: Record<string, unknown> = { goneApiKey: "orphan-secret" }) {
    const update = vi.fn(
      (fn: (c: Record<string, unknown>) => { document: unknown; result: unknown }) => {
        const { document: written, result } = fn(document);
        return { written, result };
      },
    );
    const docs = {
      update: (fn: never) => update(fn).result,
    } as unknown as ConfigDocumentRepository;
    return {
      svc: new ConfigService(docs, PLUGIN_CREDENTIALS, ["goneApiKey"]),
      written: () => update.mock.results.at(-1)!.value.written as Record<string, unknown>,
    };
  }

  it("lists, reads and writes one masked, and accepts it only from stdin", () => {
    const { svc } = orphanService();
    expect(svc.execute({}, stored, networks)).toMatchObject({ goneApiKey: "********" });
    expect(svc.execute({ key: "goneApiKey" }, stored, networks)).toEqual({
      key: "goneApiKey",
      value: "********",
    });
    expect(svc.isCredentialKey("goneApiKey")).toBe(true);
    expect(svc.execute({ key: "goneApiKey", value: "new" }, stored, networks)).toEqual({
      key: "goneApiKey",
      value: "********",
      input: "********",
    });
  });

  it("unsets one, keeping the other keys", () => {
    const { svc, written } = orphanService({ goneApiKey: "orphan-secret", timeoutMs: 5 });
    expect(svc.execute({ key: "goneApiKey", unset: true }, stored, networks)).toEqual({
      key: "goneApiKey",
      removed: true,
    });
    expect(written()).toEqual({ timeoutMs: 5 });
  });
});

describe("ConfigService --unset", () => {
  it("removes a writable core key and reports an absent one as not removed", () => {
    const { svc } = service();
    expect(svc.execute({ key: "tronlinkSecretKey", unset: true }, effective, networks)).toEqual({
      key: "tronlinkSecretKey",
      removed: false,
    });
  });

  it.each(["networks", "aliases", "networks.tron:728126428.apiKey"])("refuses %s", (key) => {
    const { svc } = service();
    expect(() => svc.execute({ key, unset: true }, effective, networks)).toThrowError(
      expect.objectContaining({ code: "invalid_value" }),
    );
  });

  it("refuses a key config.yaml does not hold and no plugin declares", () => {
    const { svc } = service();
    expect(() => svc.execute({ key: "goneApiKey", unset: true }, effective, networks)).toThrowError(
      /unknown config key/,
    );
  });
});
