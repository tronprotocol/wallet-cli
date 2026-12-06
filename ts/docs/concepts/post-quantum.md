# Post-quantum accounts

A post-quantum (PQ) account signs TRON transactions with a lattice-based signature scheme instead of ECDSA. TRON nodes that run the PQ1 build accept these signatures for the schemes the network has enabled.

## Schemes

| `--scheme` | Algorithm | Standard | Public key | Signature |
|---|---|---|---|---|
| `fn-dsa-512` | Falcon-512 | FIPS 206 (draft) | 896 B | 617–667 B |
| `ml-dsa-44` | Dilithium2 | FIPS 204 | 1312 B | 2420 B |

A network accepts a scheme only while its chain parameter is `1`: `getAllowFnDsa512` for `fn-dsa-512`, `getAllowMlDsa44` for `ml-dsa-44`. Check with [`wallet-cli chain params`](../commands/chain/params.md). Nile enables `fn-dsa-512`. Signing on a network where the parameter is not `1` fails with `pq_unsupported` before the key is used.

## What a PQ account is

- **One random key.** [`create --scheme`](../commands/create.md) generates it; [`import pq-key`](../commands/import/pq-key.md) imports one. Nothing is derived from it, and it has no recovery phrase.
- **One TRON address.** The address is `0x41 ‖ Keccak-256(publicKey)[12..32]`, Base58Check-encoded: the same rule as an ECDSA address, applied to the PQ public key. The account has no EVM address.
- **Its backup is its only copy.** [`backup`](../commands/backup.md) writes the key in the layout the Java wallet-cli saves, which `import pq-key` reads back. Run it before funding the account. `backup --keystore` refuses a PQ account, because a Web3 keystore holds only an ECDSA key.
- **TRON transactions only.** Messages, typed data, EVM transactions, and the flows built on them (x402 payments, GasFree transfers, SunSwap permits) fail with `pq_unsupported`.

## How a transaction is signed and sent

The signature covers the transaction ID, `sha256(raw_data)`, the same bytes an ECDSA signature covers. It travels in a separate field of the transaction, `pq_auth_sig` (protocol field 6), together with the public key, so the node can derive the signing address. Commands that build, sign and send in one step submit the result to `/wallet/broadcasthex`, because the JSON broadcast endpoint's client drops that field.

With `--offline` or `--transaction`, [`tx sign`](../commands/tx/sign.md) signs without contacting a node, and warns `pq_scheme_not_verified` because no node was asked whether the scheme is enabled.

## Multi-signature

A PQ address can be a key in an account's permission group, next to ECDSA keys. The node credits each PQ signature to the address derived from its public key and adds its weight to the ECDSA signers' weight, so one transaction can carry both kinds and pass a single threshold. The co-signing commands work unchanged: [`tx sign`](../commands/tx/sign.md) adds a PQ signature to a partly signed transaction, and [`tx approvals`](../commands/tx/approvals.md) and [`tx broadcast`](../commands/tx/broadcast.md) count it, because they send the whole transaction, PQ signatures included, to the node's permission check.

To protect an existing account with a PQ key, add the PQ address to its permissions with [`permission update`](../commands/permission/update.md), and lower the ECDSA keys' weight so that no set of ECDSA keys alone meets the threshold. A PQ key that sits beside an ECDSA key strong enough to sign alone adds no protection.

Each PQ signer adds its public key and signature to the transaction, about 1.6 KB per Falcon-512 signer, so a multi-signature transaction with several PQ signers uses much more bandwidth than an ECDSA one.

## Size and fees

A PQ signature and its public key add about 1.6 KB (Falcon-512) or 3.7 KB (Dilithium2) to a transaction, against 65 B for ECDSA. A signed TRX transfer is about 1.7 KB or 4 KB, so it uses that much more bandwidth. The fee estimate of a TRX transfer from a PQ account (`bandwidthBurnSunIfNoFreeze`) adds the largest witness of its scheme at the node's current bandwidth price. See [Energy and bandwidth](energy-bandwidth.md).

## See also

[Accounts and HD wallets](accounts-and-hd.md) · [`create`](../commands/create.md) · [`import pq-key`](../commands/import/pq-key.md) · [`backup`](../commands/backup.md)
