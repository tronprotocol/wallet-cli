# wallet-cli import pq-key

Import a post-quantum (FN-DSA-512 / ML-DSA-44) TRON key. **Interactive-only.**

> **Note**: there are no `--pq-key-stdin` / `--password-stdin` flags. The key and master password are entered **only** via hidden TTY prompts, as for [`import private-key`](private-key.md).

## Synopsis

```
wallet-cli import pq-key --scheme <scheme> [--label <name>]
```

## Description

Imports a post-quantum secret key as a TRON account and stores it encrypted under your master password. Paste the key as hex, with or without `0x`, in either form:

- the bare secret key: 1280 bytes for FN-DSA-512, 2560 bytes for ML-DSA-44;
- the bytes the Java wallet-cli saves, which is also what a `pqKey` [`backup`](../backup.md) holds: for FN-DSA-512 the secret key followed by its 896-byte public key (2176 bytes), for ML-DSA-44 the secret key itself.

The public key is always recomputed from the secret key; a saved public key that does not match is refused. The account has a TRON address only, has no recovery phrase, and signs TRON transactions only, on networks that enable its scheme. See [`create --scheme`](../create.md) and [Post-quantum accounts](../../concepts/post-quantum.md).

Without a TTY the command fails with `tty_required`.

## Options

| Option | Description |
|---|---|
| `--scheme <scheme>` | Required. `fn-dsa-512` (Falcon-512) or `ml-dsa-44` (Dilithium2) |
| `--label <string>` | Human-friendly unique account label, 1–64 chars; omit to auto-generate |

Plus the [global options](../index.md#global-options-every-command).

## Examples

```bash
wallet-cli import pq-key --scheme fn-dsa-512 --label pq
```

```console
? Set master password (hidden):
? Confirm master password:
? Paste post-quantum secret key hex (hidden):
✅ Imported wallet "pq"
  Account ID    wlt_5m2k8q1d
  Type          post-quantum
  TRON address  TXPs3GTBnMZcYZdT4mtvM4vD4vQenaGdoN
  Active        yes

⚠️ Post-quantum key was read from hidden input and was not printed.
```

## Output

`data` carries the imported account, never any secret. Local command — no `chain` block.

| Field | Type | Meaning |
|---|---|---|
| `status` | string | `"created"`, or `"existing"` when the same key was already present (that account is selected) |
| `accountId` | string | Stable account id |
| `label` | string | Account label |
| `type` | string | `"pq"` |
| `index` | null | Non-HD account, always `null` |
| `active` | boolean | Became the active account |
| `addresses` | object | `tron` (base58) only |
| `family` | string | `"tron"` |
| `scheme` | string | `"FN_DSA_512"` or `"ML_DSA_44"` |
| `derivationPath` | null | A post-quantum key has no derivation path |

## Exit status

`0` imported · `1` execution failure (`aborted`, `auth_failed`, `invalid_private_key` — storage validation rejected the key, `io_error`) · `2` usage error (`tty_required`, `invalid_value`). A malformed key entered at the prompt is rejected there and asked again.

## See also

[Post-quantum accounts](../../concepts/post-quantum.md) · [`create`](../create.md) · [`backup`](../backup.md) · [`import private-key`](private-key.md)
