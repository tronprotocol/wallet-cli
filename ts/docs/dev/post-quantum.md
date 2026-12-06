# Post-quantum signatures (`domain/pq`)

How `ts/src/domain/pq` matches the post-quantum (PQ) signatures that java-tron's PQ1 build accepts. This page
covers the domain primitives only. No command, keystore entry or signer uses them yet.

## Schemes

| Scheme | Wire value | Public key | Secret key (signer) | Persisted by the Java CLI | Signature | Chain parameter |
|---|---|---|---|---|---|---|
| `FN_DSA_512` (Falcon-512) | 1 | 896 B | 1280 B | 2176 B (`f ‖ g ‖ F ‖ h`) | 617–667 B, compressed | `getAllowFnDsa512` |
| `ML_DSA_44` (Dilithium2) | 2 | 1312 B | 2560 B | 2560 B | 2420 B | `getAllowMlDsa44` |

A node accepts a scheme only while its chain parameter is `1`. Check with
`wallet-cli chain params --network nile`. `PQ_SCHEME_SPECS` in `schemes.ts` is the single source for these
values. Wire value `0` is reserved and never valid.

## Encodings

**Keys.** TRON carries Falcon-512 keys without a header byte. `@noble/post-quantum` adds one (`0x09` on the
public key, `0x59` on the secret key). `keys.ts` strips the header on the way out and restores it on the way in,
so every key that leaves `domain/pq` is in TRON's encoding. ML-DSA-44 keys are identical in both.

**Persisted keys.** The Java CLI stores a Falcon key as `f ‖ g ‖ F ‖ h` because BouncyCastle cannot derive `h`
from the secret key. `pqKeyPairFromPersisted` recomputes the public key from the secret key and refuses the key
with `invalid_private_key` when a stored `h` does not match.

**Address.** `0x41 ‖ Keccak-256(publicKey)[12..32]`, Base58Check-encoded. This is the same rule as an ECDSA
address, applied to the raw PQ public key.

**Signed message.** The transaction ID, `sha256(raw_data)`. `pqWitness` recomputes it from `raw_data_hex` and
refuses to sign with `tx_integrity` when it differs from the `txID` the node returned.

**Falcon signatures.** Nodes accept only the compressed format (header `0x39`) and at most 667 bytes. noble can
produce longer signatures, so `pqSign` signs again until one fits, up to 16 attempts. `pqVerify` applies the
same length and header checks as the node before it verifies the signature itself.

**Transaction.** A PQ signature travels in the new repeated field 6 of `Transaction`:

```proto
message PQAuthSig   { PQScheme scheme = 1; bytes public_key = 2; bytes signature = 3; }
message Transaction { raw raw_data = 1; repeated bytes signature = 2; repeated PQAuthSig pq_auth_sig = 6; }
```

TronWeb's bundled protobuf has no field 6 and drops it on re-encoding. `encodePqTransaction` therefore writes the
serialized transaction itself, keeping any ECDSA signatures in field 2. Send the result with
`/wallet/broadcasthex`, not `/wallet/broadcasttransaction`.

## Usage

Sign a transaction that the node built, then check what the node will see:

```ts
import {
  encodePqTransaction,
  pqAddress,
  pqGenerateKeyPair,
  pqWitness,
  pqWitnessSigner,
} from "../domain/pq/index.js";

const key = pqGenerateKeyPair("FN_DSA_512");
const owner = pqAddress(key.scheme, key.publicKey); // T… address to fund and use as owner_address

// tx: the unsigned transaction from the node, built with owner_address = owner.
const witness = pqWitness(key, tx.raw_data_hex, tx.txID);
pqWitnessSigner(witness, tx.raw_data_hex, tx.txID); // === owner, or undefined if the node would reject it

const hex = encodePqTransaction(tx.raw_data_hex, tx.signature ?? [], [witness]);
// POST { transaction: hex } to /wallet/broadcasthex
```

Load a key that the Java CLI saved, and write one back in the same format:

```ts
import { pqKeyPairFromPersisted, pqPersistedKey } from "../domain/pq/index.js";

const key = pqKeyPairFromPersisted("FN_DSA_512", persistedBytes); // throws invalid_private_key on mismatch
const bytes = pqPersistedKey(key); // f ‖ g ‖ F ‖ h, as the Java CLI stores it
```

All functions are pure and synchronous. They take and return `Uint8Array`, except the transaction functions,
which take and return hex like the node's JSON API.

## Interop tests

The tests check against java-tron in both directions, so a change to the noble adapter cannot silently drift.

| Fixture | Produced by | Proves |
|---|---|---|
| `fixtures/falcon512-bc.json` | java-tron's `FNDSA512` logic on BouncyCastle 1.78.1, which reproduces java-tron's `FNDSA512KatTest` vectors | `domain/pq` derives TRON's address, recomputes TRON's public key, loads the Java CLI's persisted key, and verifies a TRON-made signature |
| `fixtures/falcon512-noble.json` | `pqSign` with the key above | 20 signatures that java-tron's `FNDSA512.verify` rules accepted, and rejected once the transaction ID changed |

ML-DSA-44 has round-trip tests only. It has no java-tron fixture yet, because Nile does not enable it.

Run the tests from `ts/`:

```bash
npx vitest run src/domain/pq
```
