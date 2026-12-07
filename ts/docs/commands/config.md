# wallet-cli config

Show / get / set configuration values.

## Synopsis

```
wallet-cli config [<key>] [<value>] [options]
```

## Arguments

- `key` — config key to read or set; omit to show the whole effective config
- `value` — new value; omit to read the key

## Options

| Option | Description |
|---|---|
| `--api-key-stdin` | Read a credential value from stdin (fd 0). Accepted only with a credential key: `tronlinkSecretId`, `tronlinkSecretKey`, a plugin credential key, `networks.<id>.apiKey` |
| `--unset` | Remove `<key>` from `config.yaml`. Takes a key and no value, and is not combined with `--api-key-stdin`; that combination fails with `invalid_option` before stdin is read. Accepted for `defaultNetwork`, `defaultOutput`, `timeoutMs`, `pluginRegistry`, `tronlinkSecretId`, `tronlinkSecretKey`, `tronlinkChannel` and a plugin credential key; any other key, including `networks.<id>.…`, is `invalid_value`. The result is `{key, removed}`; `removed` is `false` when `config.yaml` did not hold the key |

Plus [global options](index.md).

## Notes

Known keys:

| Key | Values | Built-in default | Meaning |
|---|---|---|---|
| `defaultNetwork` | network id | `tron:728126428` | Network used when `--network` is omitted |
| `defaultOutput` | `text` \| `json` | `text` | Output format when `-o` is omitted |
| `timeoutMs` | integer ms, 0–2147483647 | `180000` | Default deadline for the whole command; `0` = no limit (`--timeout` overrides). A value in `config.yaml` outside this range is ignored and the built-in default applies |
| `pluginRegistry` | https URL; http only for `127.0.0.1`, `[::1]` or `localhost` | `https://registry.npmjs.org` | The npm registry that [`plugin install`](plugin/install.md) and [`plugin update`](plugin/update.md) fetch packages from. A value in `config.yaml` that breaks this rule is kept, not replaced by the default: `plugin install` then fails with `invalid_value` and fetches nothing |
| `tronlinkSecretId` | string | (unset) | TronLink multi-sig service secretId ([`tx multisig`](tx/multisig.md)). **Secret** — set only through `--api-key-stdin` |
| `tronlinkSecretKey` | string | (unset) | TronLink multi-sig service secretKey. **Secret** — set only through `--api-key-stdin` |
| `tronlinkChannel` | string | (unset) | TronLink multi-sig service channel |
| `aliases` | — | — | Short name → canonical id map (read-only) |
| `networks` | — | — | Known networks and their configurable fields (read-only as a whole) |
| `networks.<id>` | — | — | One network's configurable fields; `<id>` may be a canonical id or an alias |
| `networks.<id>.httpEndpoint` | absolute HTTP(S) URL | per network | The node/RPC endpoint to use; invalid values fail with `invalid_value` |
| `networks.<id>.apiKeyHeader` | header name | (unset) | HTTP header name, 1–64 letters, digits or ``!#$%&'*+-.^_`\|~``; surrounding whitespace is trimmed, e.g. `TRON-PRO-API-KEY` |
| `networks.<id>.apiKey` | string | (unset) | Credential sent in that header. **Secret** — masked in output (see below), set only through `--api-key-stdin` |

Plugin credentials — keys a plugin declares. Each plugin documents its own keys; `config --help` lists the keys of the plugins present.

A plugin credential is a **secret** under the same rules as the core's (below): set only through `--api-key-stdin`, masked in every output (see below), and a `config.yaml` that holds one must have mode `0600`. `config` lists, reads and writes a plugin credential while a plugin that declares it is installed with a readable manifest, also when that plugin cannot be loaded. `config --help` names the declared keys with each plugin's summary, and `--json-schema` names the keys only; a key several plugins declare is listed once.

A credential stays protected and masked when no installed plugin declares its key: after `plugin uninstall`, after an update that drops the key, before the plugin is installed, or while its manifest cannot be read. wallet-cli treats a top-level entry of `config.yaml` as a stored plugin credential when its key is a plugin credential key (one word of letters and digits that starts with a lower-case letter, at most 64 characters), is not a key the core reads (the keys in the table above, and `price`), and its value is a credential value (1–256 characters without control characters). These are the entries `config <key> --api-key-stdin` can write. `config` lists such a key masked, reads it masked, writes it only from `--api-key-stdin`, and removes it with `--unset`; a plugin that declares the key uses the value again once it is installed. A hand-written entry of that shape is treated the same way, so a misspelled `defaultNetwrok: nile` is masked wherever `nile` appears in output and needs mode `0600`; `config` lists it masked. To fix it, first make `config.yaml` pass the permission check (`chmod 600 config.yaml`, or replace a symbolic link with the file itself): until then every command, `--unset` included, fails with `insecure_config`. Then `wallet-cli config defaultNetwrok --unset` removes the entry. Any other key that no installed plugin declares is unknown (`invalid_value`).

`networks` and `aliases` are read-only as a whole; the writable network settings are the three `networks.<id>.…` leaves. Any other sub-key is `invalid_value`, and the error names the ones that are supported.

Precedence for a value that has both a flag and a config key (highest first): command-line flag > config value > built-in default — e.g. `--timeout` > config `timeoutMs` > built-in 180000.

**Secrets are masked in output.** `tronlinkSecretId`, `tronlinkSecretKey`, `networks.<id>.apiKey` and every stored plugin credential come back as `********` from every read, and setting one echoes `value` and `input` as `"********"` too. Any other output that repeats a configured value — a result, an error from a node or service, a warning, a progress line or a log line — shows `********` in its place.

- **JSON output** is masked inside string values only. Member names, numbers, `true`, `false` and `null` are never changed, so the output keeps its structure and every field its type.
- **Text output** is masked as text: the value is replaced wherever it appears in the printed text, including where a number or label shown there equals it.

One exception, for the artifact you asked for: in the JSON result of a wallet-cli command (not a plugin's), these fields are written as they are, even when a configured value occurs in them by chance — `hex` with `--build-only` or `--sign-only`, and from `tx sign` and `tx multisig`; with `--build-only`, `tx.txID` and `tx.raw_data_hex` on TRON and the unsigned `tx` on EVM; with `--sign-only` and from `tx sign`, `signed.txID`, `signed.raw_data_hex` and `signed.signature` on TRON, and `signed.raw` and `signed.hash` on EVM; `signature` and `digest` from `message sign` and `typed-data sign`; and `privateKey` from `address generate --print-secret`. In text output the one exception is the bare transaction hex that `--build-only` or `--sign-only` writes when stdout is not a terminal. Everything else is masked, including the receipt `txId`, every text receipt, and all of `encoding convert`. That includes `raw_data` and the other members of `data.signed` from `tx sign --transaction`, so with a configured credential that object may no longer be a replayable transaction; the replayable artifact is the hex, from `tx sign --hex` / `--file` or `--sign-only`.

**Secrets are read only from stdin.** None of them is accepted as a command-line value — `config tronlinkSecretKey <key>` fails with `invalid_option` — so a credential never lands in shell history or a process listing. Pipe it in with `--api-key-stdin`, one key per run. A `config.yaml` that holds any of them must be a regular file with mode `0600`, or every command fails with `insecure_config`.

**Endpoints are trimmed in listings, full in named reads.** `config` and `config networks` show `httpEndpoint` as a host only, because a commercial endpoint may carry its key in the URL path. Naming one network (`config networks.tron:3448148188`) or its leaf (`config networks.tron:3448148188.httpEndpoint`) is the deliberate act that reveals the whole URL.

An unset field is **absent** from the view rather than present and empty — the view says what *is* configured. Reading an unset key by name returns only `key` (text: `<key>  Not configured`).

The TronLink credentials (`tronlinkSecretId` / `tronlinkSecretKey` / `tronlinkChannel`) are **per-environment**: they must match the service environment of the current `--network` (mainnet vs testnet); a mismatch fails with `provider_error`, so swap them when you switch environments. When they are unset, [`tx multisig`](tx/multisig.md) fails with `tronlink_credentials_missing`.

An invalid value returns `invalid_value` (exit 2). Credential values must contain 1–256 characters without control characters. Network endpoints, header names and credentials are validated on load as well as on set.

## Examples

Show the whole effective config:

```bash
wallet-cli config
```

```console
defaultNetwork     tron:728126428
defaultOutput      text
timeoutMs          180000
pluginRegistry     https://registry.npmjs.org
networks
  tron:728126428
    httpEndpoint  api.trongrid.io
    apiKeyHeader  TRON-PRO-API-KEY
    apiKey        ********
  tron:3448148188
    httpEndpoint  nile.trongrid.io
  tron:2494104990
    httpEndpoint  api.shasta.trongrid.io
  eip155:1
    httpEndpoint  ethereum-rpc.publicnode.com
  eip155:11155111
    httpEndpoint  ethereum-sepolia-rpc.publicnode.com
  eip155:56
    httpEndpoint  bsc-dataseed.bnbchain.org
  eip155:97
    httpEndpoint  bsc-testnet-dataseed.bnbchain.org
  eip155:8453
    httpEndpoint  mainnet.base.org
  eip155:84532
    httpEndpoint  sepolia.base.org
aliases
  tron          tron:728126428
  tron:mainnet  tron:728126428
  nile          tron:3448148188
  tron:nile     tron:3448148188
  shasta        tron:2494104990
  tron:shasta   tron:2494104990
  ethereum      eip155:1
  sepolia       eip155:11155111
  bsc           eip155:56
  bsc-testnet   eip155:97
  base          eip155:8453
  base-sepolia  eip155:84532
tronlinkSecretId   ********
tronlinkSecretKey  ********
tronlinkChannel    test
```

Read one key, then set it:

```bash
wallet-cli config timeoutMs
```

```console
timeoutMs  180000
```

```bash
wallet-cli config timeoutMs 120000
```

```console
✅ Set config
  Key    timeoutMs
  Value  120000
```

```bash
wallet-cli config timeoutMs 120000 -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"config","data":{"key":"timeoutMs","value":120000,"input":"120000"},"meta":{"durationMs":3,"warnings":[]}}
```

Point a network at your own node, or at a commercial endpoint that authenticates by header:

```bash
wallet-cli config networks.tron:3448148188.httpEndpoint http://127.0.0.1:8090
```

```bash
wallet-cli config networks.tron:728126428.apiKeyHeader TRON-PRO-API-KEY
```

```bash
printf '%s\n' "$TRONGRID_KEY" | wallet-cli config networks.tron:728126428.apiKey --api-key-stdin
```

Reading one network gives the endpoint in full, unlike the listing above:

```bash
wallet-cli config networks.tron:3448148188
```

```console
networks.tron:3448148188
  httpEndpoint  https://nile.trongrid.io
```

```bash
wallet-cli config networks.tron:3448148188 -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"config","data":{"key":"networks.tron:3448148188","value":{"httpEndpoint":"https://nile.trongrid.io"}},"meta":{"durationMs":14,"warnings":[]}}
```

## Output

`data` varies by mode. Local command — no `chain` block.

| Mode | `data` fields |
|---|---|
| show all (no args) | one field per key: `defaultNetwork`, `defaultOutput`, `timeoutMs`, `pluginRegistry`, `networks` (id → `{httpEndpoint, apiKeyHeader?, apiKey?}`, endpoints trimmed to hosts), `aliases` (alias → id), `tronlinkSecretId`, `tronlinkSecretKey`, `tronlinkChannel`, then each credential a plugin declares and each stored plugin credential no plugin declares — each only when set, secrets masked |
| read (`<key>`) | `key`, `value`; only `key` when the key is unset |
| set (`<key> <value>`) | `key`, `value`, `input` (the raw string as typed); both `"********"` when the key is a secret |
| unset (`<key> --unset`) | `key`, `removed` (`false` when `config.yaml` did not hold the key) |

## Exit status

`0` success · `1` execution failure (`io_error` — an atomic config write failed) · `2` usage error (`invalid_config` — `config.yaml` is unreadable or not valid YAML; `insecure_config` — it holds service credentials but is a symlink or group/world-readable, so `chmod 600` it; `invalid_value` — unknown key (including a plugin credential key that no present plugin declares and `config.yaml` does not hold), a read-only key given a value or `--unset`, or an unsupported `networks.<id>.<field>`; `invalid_option` — a credential key given a command-line value, `--api-key-stdin` with a key that is not a credential, or `--unset` without a key or with a value or `--api-key-stdin`). See [machine-interface](../machine-interface.md).

## See also

[Networks](../concepts/networks.md) · [machine-interface](../machine-interface.md)
