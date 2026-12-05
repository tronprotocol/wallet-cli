// Protobuf for the fields a PQ-signed transaction adds (Tron.proto):
//   message PQAuthSig   { PQScheme scheme = 1; bytes public_key = 2; bytes signature = 3; }
//   message Transaction { raw raw_data = 1; repeated bytes signature = 2; repeated PQAuthSig pq_auth_sig = 6; }
// TronWeb's bundled protobuf has no field 6, so its encoder would drop the witness.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { ChainError } from "../errors/index.js";
import type { Bytes, TronPqAuthSig } from "../types/tx.js";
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

/** The witness as the node's JSON carries it in `pq_auth_sig`. */
export function pqAuthSigJson(w: PqWitness): TronPqAuthSig {
  return {
    scheme: w.scheme,
    public_key: bytesToHex(w.publicKey),
    signature: bytesToHex(w.signature),
  };
}

/** Undefined when the JSON names an unknown scheme or carries malformed hex. */
export function pqWitnessFromJson(sig: TronPqAuthSig): PqWitness | undefined {
  const hex = /^(?:[0-9a-fA-F]{2})*$/;
  if (!PQ_SCHEMES.includes(sig.scheme)) return undefined;
  if (typeof sig.public_key !== "string" || typeof sig.signature !== "string") return undefined;
  if (!hex.test(sig.public_key) || !hex.test(sig.signature)) return undefined;
  return {
    scheme: sig.scheme,
    publicKey: hexToBytes(sig.public_key),
    signature: hexToBytes(sig.signature),
  };
}

/** Protobuf bytes of `Transaction.pq_auth_sig` (field 6), to append after the other fields. */
export function encodePqAuthSigFields(witnesses: readonly PqWitness[]): Bytes {
  return concatBytes(...witnesses.map((w) => bytesField(6, encodePqWitness(w))));
}

function readVarint(bytes: Bytes, at: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (let i = at; i < bytes.length && i < at + 10; i++) {
    const b = bytes[i]!;
    value += (b & 0x7f) * scale;
    if (!Number.isSafeInteger(value)) break;
    if ((b & 0x80) === 0) return [value, i + 1];
    scale *= 128;
  }
  throw new ChainError("invalid_transaction", "transaction protobuf has a malformed varint");
}

// Wire types 0 (varint), 1 (64-bit), 2 (length-delimited) and 5 (32-bit); groups are not used by TRON.
function nextField(
  bytes: Bytes,
  at: number,
): { field: number; wire: number; body: Bytes; end: number } {
  const [tag, afterTag] = readVarint(bytes, at);
  const field = Math.floor(tag / 8);
  const wire = tag % 8;
  let start = afterTag;
  let end: number;
  if (wire === VARINT) end = readVarint(bytes, afterTag)[1];
  else if (wire === 1) end = afterTag + 8;
  else if (wire === 5) end = afterTag + 4;
  else if (wire === LENGTH_DELIMITED) {
    const [length, afterLength] = readVarint(bytes, afterTag);
    start = afterLength;
    end = afterLength + length;
  } else throw new ChainError("invalid_transaction", `transaction protobuf uses wire type ${wire}`);
  if (end > bytes.length) {
    throw new ChainError("invalid_transaction", "transaction protobuf is truncated");
  }
  return { field, wire, body: bytes.subarray(start, end), end };
}

function decodePqWitness(body: Bytes): PqWitness {
  let scheme: PqSchemeName | undefined;
  let publicKey: Bytes | undefined;
  let signature: Bytes | undefined;
  for (let at = 0; at < body.length;) {
    const f = nextField(body, at);
    if (f.field === 1 && f.wire === VARINT) {
      const wireValue = readVarint(f.body, 0)[0];
      scheme = PQ_SCHEMES.find((name) => PQ_SCHEME_SPECS[name].wireValue === wireValue);
    } else if (f.field === 2 && f.wire === LENGTH_DELIMITED) publicKey = f.body.slice();
    else if (f.field === 3 && f.wire === LENGTH_DELIMITED) signature = f.body.slice();
    at = f.end;
  }
  if (!scheme || !publicKey || !signature) {
    throw new ChainError(
      "invalid_transaction",
      "pq_auth_sig entry lacks a known scheme, key or signature",
    );
  }
  return { scheme, publicKey, signature };
}

/**
 * Splits serialized `Transaction` bytes into the PQ witnesses (field 6) and every other field, in order.
 * Codecs without field 6 can then decode the rest.
 */
export function splitPqAuthSigFields(tx: Bytes): { rest: Bytes; witnesses: PqWitness[] } {
  const kept: Bytes[] = [];
  const witnesses: PqWitness[] = [];
  for (let at = 0; at < tx.length;) {
    const f = nextField(tx, at);
    if (f.field === 6 && f.wire === LENGTH_DELIMITED) witnesses.push(decodePqWitness(f.body));
    else kept.push(tx.subarray(at, f.end));
    at = f.end;
  }
  return { rest: concatBytes(...kept), witnesses };
}

function varintLength(value: number): number {
  return varint(value).length;
}

/** Largest serialized `pq_auth_sig` entry (tag, length and body) a key of this scheme adds to a transaction. */
export function pqWitnessMaxBytes(scheme: PqSchemeName): number {
  const { publicKeyLength, signatureMaxLength, wireValue } = PQ_SCHEME_SPECS[scheme];
  const body =
    1 +
    varintLength(wireValue) +
    (1 + varintLength(publicKeyLength) + publicKeyLength) +
    (1 + varintLength(signatureMaxLength) + signatureMaxLength);
  return 1 + varintLength(body) + body;
}
