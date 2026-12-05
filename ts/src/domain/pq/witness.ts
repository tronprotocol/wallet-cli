// Protobuf for the fields a PQ-signed transaction adds (Tron.proto):
//   message PQAuthSig   { PQScheme scheme = 1; bytes public_key = 2; bytes signature = 3; }
//   message Transaction { raw raw_data = 1; repeated bytes signature = 2; repeated PQAuthSig pq_auth_sig = 6; }
// TronWeb's bundled protobuf has no field 6, so its encoder would drop the witness.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { ChainError } from "../errors/index.js";
import type { Bytes } from "../types/tx.js";
import { pqAddress } from "./address.js";
import { pqSign, pqVerify, type PqKeyPair } from "./keys.js";
import { PQ_SCHEME_SPECS, PQ_SCHEMES, type PqSchemeName } from "./schemes.js";

export interface PqWitness {
  readonly scheme: PqSchemeName;
  readonly publicKey: Bytes;
  readonly signature: Bytes;
}

const VARINT = 0;
const LENGTH_DELIMITED = 2;

function varint(value: number): Bytes {
  const out: number[] = [];
  let v = value;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Uint8Array.from(out);
}

function key(field: number, wireType: number): Bytes {
  return varint((field << 3) | wireType);
}

function bytesField(field: number, body: Bytes): Bytes {
  return concatBytes(key(field, LENGTH_DELIMITED), varint(body.length), body);
}

export function encodePqWitness(w: PqWitness): Bytes {
  return concatBytes(
    key(1, VARINT),
    varint(PQ_SCHEME_SPECS[w.scheme].wireValue),
    bytesField(2, w.publicKey),
    bytesField(3, w.signature),
  );
}

/**
 * Serialized `Transaction` for /wallet/broadcasthex: raw_data, ECDSA signatures, then PQ witnesses.
 * `rawDataHex` must be the exact bytes the transaction ID was computed over.
 */
export function encodePqTransaction(
  rawDataHex: string,
  ecdsaSignaturesHex: readonly string[],
  witnesses: readonly PqWitness[],
): string {
  return bytesToHex(
    concatBytes(
      bytesField(1, hexToBytes(rawDataHex)),
      ...ecdsaSignaturesHex.map((s) => bytesField(2, hexToBytes(s))),
      ...witnesses.map((w) => bytesField(6, encodePqWitness(w))),
    ),
  );
}

/** Nodes verify PQ witnesses over sha256(raw_data); a txID that disagrees is refused rather than signed. */
export function pqTransactionDigest(rawDataHex: string, txID: string): Bytes {
  const digest = sha256(hexToBytes(rawDataHex));
  if (bytesToHex(digest) !== txID.toLowerCase()) {
    throw new ChainError("tx_integrity", "transaction ID does not match sha256(raw_data_hex)");
  }
  return digest;
}

export function pqWitness(key: PqKeyPair, rawDataHex: string, txID: string): PqWitness {
  const signature = pqSign(key, pqTransactionDigest(rawDataHex, txID));
  return { scheme: key.scheme, publicKey: key.publicKey, signature };
}

/** Address the node will credit the witness to, or undefined when the witness would be rejected. */
export function pqWitnessSigner(
  w: PqWitness,
  rawDataHex: string,
  txID: string,
): string | undefined {
  if (!PQ_SCHEMES.includes(w.scheme)) return undefined;
  const digest = pqTransactionDigest(rawDataHex, txID);
  return pqVerify(w.scheme, w.publicKey, digest, w.signature)
    ? pqAddress(w.scheme, w.publicKey)
    : undefined;
}
