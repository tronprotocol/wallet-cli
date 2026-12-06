import { falcon512 } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { ExecutionError } from "../errors/index.js";
import type { Bytes, PqKeyMaterial } from "../types/tx.js";
import { PQ_SCHEME_SPECS, type PqSchemeName } from "./schemes.js";

/** Keys in TRON's encoding: no header byte. */
export type PqKeyPair = PqKeyMaterial;

// noble prefixes Falcon-512 keys with one header byte (0x00 + logn, 0x50 + logn); TRON omits it.
const FALCON_PK_HEADER = 0x09;
const FALCON_SK_HEADER = 0x59;
const FALCON_SIG_HEADER = 0x39;
// Nodes reject Falcon signatures above signatureMaxLength, which noble can exceed, so oversized ones are resampled.
const FALCON_SIGN_ATTEMPTS = 16;

const FALCON = PQ_SCHEME_SPECS.FN_DSA_512;

function invalidKey(message: string): ExecutionError {
  return new ExecutionError("invalid_private_key", message);
}

function prefixed(header: number, body: Bytes): Bytes {
  const out = new Uint8Array(body.length + 1);
  out[0] = header;
  out.set(body, 1);
  return out;
}

function unprefixed(header: number, bytes: Bytes, bodyLength: number): Bytes {
  if (bytes.length !== bodyLength + 1 || bytes[0] !== header) {
    throw new ExecutionError("encoding_error", "unexpected Falcon-512 key encoding from noble");
  }
  return bytes.slice(1);
}

function assertSecretKey(scheme: PqSchemeName, secretKey: Bytes): void {
  const { secretKeyLength } = PQ_SCHEME_SPECS[scheme];
  if (secretKey.length !== secretKeyLength) {
    throw invalidKey(`a ${scheme} secret key is ${secretKeyLength} bytes, got ${secretKey.length}`);
  }
}

export function pqGenerateKeyPair(scheme: PqSchemeName): PqKeyPair {
  if (scheme === "FN_DSA_512") {
    const k = falcon512.keygen();
    return {
      scheme,
      publicKey: unprefixed(FALCON_PK_HEADER, k.publicKey, FALCON.publicKeyLength),
      secretKey: unprefixed(FALCON_SK_HEADER, k.secretKey, FALCON.secretKeyLength),
    };
  }
  const k = ml_dsa44.keygen();
  return { scheme, publicKey: k.publicKey, secretKey: k.secretKey };
}

export function pqPublicKey(scheme: PqSchemeName, secretKey: Bytes): Bytes {
  assertSecretKey(scheme, secretKey);
  try {
    if (scheme === "ML_DSA_44") return ml_dsa44.getPublicKey(secretKey);
    const pk = falcon512.getPublicKey(prefixed(FALCON_SK_HEADER, secretKey));
    return unprefixed(FALCON_PK_HEADER, pk, FALCON.publicKeyLength);
  } catch (e) {
    if (e instanceof ExecutionError) throw e;
    throw invalidKey(`not a valid ${scheme} secret key`);
  }
}

/**
 * Key pair from the bytes the Java CLI persists: FN_DSA_512 f ‖ g ‖ F ‖ h, ML_DSA_44 sk.
 * The public key is recomputed from the secret key, so a stored h that does not match is refused.
 */
export function pqKeyPairFromPersisted(scheme: PqSchemeName, persisted: Bytes): PqKeyPair {
  const spec = PQ_SCHEME_SPECS[scheme];
  if (persisted.length !== spec.persistedKeyLength) {
    throw invalidKey(
      `a persisted ${scheme} key is ${spec.persistedKeyLength} bytes, got ${persisted.length}`,
    );
  }
  const secretKey = persisted.slice(0, spec.secretKeyLength);
  const publicKey = pqPublicKey(scheme, secretKey);
  const stored = persisted.subarray(spec.secretKeyLength);
  if (stored.length > 0 && bytesToHex(stored) !== bytesToHex(publicKey)) {
    throw invalidKey(`the ${scheme} public key does not belong to its secret key`);
  }
  return { scheme, publicKey, secretKey };
}

/**
 * Key pair from an imported secret: the bare secret key, or the Java CLI's persisted bytes.
 * Hex may carry a 0x prefix.
 */
export function pqKeyPairFromSecretHex(scheme: PqSchemeName, hex: string): PqKeyPair {
  const spec = PQ_SCHEME_SPECS[scheme];
  const body = hex.trim().replace(/^0x/i, "");
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(body)) {
    throw invalidKey(`a ${scheme} secret key must be hex, with or without a 0x prefix`);
  }
  const bytes = hexToBytes(body);
  try {
    if (bytes.length === spec.persistedKeyLength) return pqKeyPairFromPersisted(scheme, bytes);
    if (bytes.length === spec.secretKeyLength) {
      return { scheme, publicKey: pqPublicKey(scheme, bytes), secretKey: bytes.slice() };
    }
    throw invalidKey(
      `a ${scheme} secret key is ${spec.secretKeyLength} bytes, or ${spec.persistedKeyLength} as the Java CLI saves it; got ${bytes.length}`,
    );
  } finally {
    bytes.fill(0);
  }
}

/** Bytes the Java CLI persists for this key pair. */
export function pqPersistedKey(key: PqKeyPair): Bytes {
  if (key.scheme === "ML_DSA_44") return key.secretKey.slice();
  const out = new Uint8Array(FALCON.persistedKeyLength);
  out.set(key.secretKey);
  out.set(key.publicKey, FALCON.secretKeyLength);
  return out;
}

export function pqSign(key: PqKeyPair, message: Bytes): Bytes {
  assertSecretKey(key.scheme, key.secretKey);
  if (key.scheme === "ML_DSA_44") return ml_dsa44.sign(message, key.secretKey);
  const sk = prefixed(FALCON_SK_HEADER, key.secretKey);
  try {
    for (let attempt = 0; attempt < FALCON_SIGN_ATTEMPTS; attempt++) {
      const sig = falcon512.sign(message, sk);
      if (sig.length <= FALCON.signatureMaxLength && sig[0] === FALCON_SIG_HEADER) return sig;
    }
  } finally {
    sk.fill(0);
  }
  throw new ExecutionError(
    "encoding_error",
    `no FN_DSA_512 signature within ${FALCON.signatureMaxLength} bytes after ${FALCON_SIGN_ATTEMPTS} attempts`,
  );
}

/** Applies the node's acceptance rules: length band, Falcon compressed header, then the signature. */
export function pqVerify(
  scheme: PqSchemeName,
  publicKey: Bytes,
  message: Bytes,
  signature: Bytes,
): boolean {
  const spec = PQ_SCHEME_SPECS[scheme];
  if (publicKey.length !== spec.publicKeyLength) return false;
  if (signature.length < spec.signatureMinLength || signature.length > spec.signatureMaxLength) {
    return false;
  }
  try {
    if (scheme === "ML_DSA_44") return ml_dsa44.verify(signature, message, publicKey);
    if (signature[0] !== FALCON_SIG_HEADER) return false;
    return falcon512.verify(signature, message, prefixed(FALCON_PK_HEADER, publicKey));
  } catch {
    return false;
  }
}
