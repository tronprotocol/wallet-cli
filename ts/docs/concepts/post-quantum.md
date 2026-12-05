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

Two commands refuse a PQ transaction with `pq_unsupported`, because they check approvals with the node's sign-weight API, which counts ECDSA signatures only:

- [`tx broadcast`](../commands/tx/broadcast.md) refuses an imported transaction that carries a PQ signature;
- [`tx sign`](../commands/tx/sign.md) without `--offline` refuses to sign with a PQ account. With `--offline` or `--transaction` it signs, and warns `pq_scheme_not_verified` because no node was asked whether the scheme is enabled.

## Size and fees

A PQ signature and its public key add about 1.6 KB (Falcon-512) or 3.7 KB (Dilithium2) to a transaction, against 65 B for ECDSA. A signed TRX transfer is about 1.7 KB or 4 KB, so it uses that much more bandwidth. The fee estimate of a TRX transfer from a PQ account (`bandwidthBurnSunIfNoFreeze`) adds the largest witness of its scheme at the node's current bandwidth price. See [Energy and bandwidth](energy-bandwidth.md).

## See also

[Accounts and HD wallets](accounts-and-hd.md) · [`create`](../commands/create.md) · [`import pq-key`](../commands/import/pq-key.md) · [`backup`](../commands/backup.md) · [Post-quantum signatures (developer notes)](../dev/post-quantum.md)
