# wallet-cli tx approvals

Show the sign-weight and approved-signer list of a transaction hex.

## Synopsis

```
wallet-cli tx approvals (--hex <hex> | --file <path>) [options]
```

## Description

> **TRON only.** An EVM transaction carries exactly one signature, so there is no threshold to reach and nothing to collect; this command fails on an EVM network with `family_mismatch`.

A read-only view of a transaction hex's co-signing progress: the permission group and threshold it uses, the accumulated weight so far, the list of signers who have already approved, how much weight is still missing, and the expiration. It's the "look before you sign" companion to [`tx sign`](sign.md) — same information, no signature, no account or password needed.

It needs a node (`--network`), because approval state — which signatures count, and for how much weight — is the chain's answer, not something derivable from the artifact alone. The transaction must be for that network: its reference block is checked first, and one the node does not hold is `chain_id_mismatch` (one newer than the node's head is `rpc_error`; retry once the node has caught up), so no other chain's permissions are reported. Files are read with a size cap of just over 1 MiB and must be regular files, not symlinks.

An expired transaction is still queryable (no error): the text `Expires` line shows the time followed by ` [EXPIRED]`, with a `!` hint to re-initiate, and the JSON `expired` field is `true`.

## Options

| Option | Description |
|---|---|
| `--hex <hex>` | **Required** (one of). Transaction hex string |
| `--file <path>` | **Required** (one of). File containing the transaction hex |

Plus the [global options](../index.md#global-options-every-command) (`--network`).

## Examples

```bash
wallet-cli tx approvals --file tx.hex --network nile
```

```console
Transaction
  TxID        9c1...
  Type        Transfer TRX — 1,000 TRX
  From        TP2Zs9qKScTMs8jDYV3SAHQ5pqgKY1NQ5V
  To          TF9yB7bAL2oBbonYaMvGTqoXxExS14x73c
  Permission  active "finance" (id 2)  threshold 2
  Expires     2026-07-18 15:32 (in ~22h)

Progress  1 / 2 — 1 more weight needed
| Approved signer                    | Weight |
| ---------------------------------- | ------ |
| TP2Zs9qKScTMs8jDYV3SAHQ5pqgKY1NQ5V | 1      |
```

```bash
wallet-cli tx approvals --file tx.hex --network nile -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"tx.approvals","data":{"txId":"9c1...","contractType":"TransferContract","operation":"Transfer TRX","from":"TP2Zs9qKScTMs8jDYV3SAHQ5pqgKY1NQ5V","to":"TF9yB7bAL2oBbonYaMvGTqoXxExS14x73c","rawAmount":"1000000000","permission":{"id":2,"name":"finance","threshold":2},"currentWeight":1,"missingWeight":1,"thresholdReached":false,"approved":[{"address":"TP2Zs9qKScTMs8jDYV3SAHQ5pqgKY1NQ5V","weight":1}],"expiration":1784388720000,"expired":false,"signatures":1},"meta":{"durationMs":45,"warnings":[]},"chain":{"family":"tron","network":"tron:3448148188","chainId":"3448148188"}}
```

## Output

| Field | Type | Meaning |
|---|---|---|
| `txId` | string | Transaction id |
| `contractType` | string | Raw contract-type enum (e.g. `TransferContract`) |
| `from` / `to` | string | Sender / recipient |
| `rawAmount` | string | Raw integer amount; units follow the contract type (SUN for TRX, token base units for TRC20/TRC10) |
| `operation` | string | Human operation name, e.g. `Transfer TRX` |
| `signatures` | number | How many signatures the artifact currently carries, ECDSA and post-quantum together |
| `permission` | object | The signing group: `{id, name, threshold}` |
| `currentWeight` / `missingWeight` | number | Accumulated weight so far / weight still needed |
| `thresholdReached` | boolean | Whether the threshold is met |
| `approved[]` | array | Signers who have approved: `{address, weight}` |
| `expiration` | number | Expiry (epoch ms) |
| `expired` | boolean | Whether it has already expired |

## Exit status

`0` success · `1` execution failure (`invalid_transaction`, `chain_id_mismatch`, `rpc_error`) · `2` usage error (`invalid_value` — malformed values; `invalid_option` — missing or conflicting input sources).

## See also

[`tx sign`](sign.md) · [`tx broadcast`](broadcast.md) · [`permission show`](../permission/show.md)
