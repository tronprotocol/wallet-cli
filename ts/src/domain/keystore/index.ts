// V3 files hold one raw private key; encryption uses scrypt, decryption also accepts PBKDF2.
import { randomUUID } from "node:crypto";
import { scrypt } from "@noble/hashes/scrypt.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { ctr } from "@noble/ciphers/aes.js";
import {
  randomBytes,
  bytesToHex,
  hexToBytes,
  utf8ToBytes,
  concatBytes,
} from "@noble/hashes/utils.js";
import type { Bytes } from "../types/index.js";
import { ExecutionError, UsageError } from "../errors/index.js";

// Export work factor, compatible with Java N_STANDARD.
export const SCRYPT_STANDARD = { n: 262144, r: 8, p: 1, dklen: 32 } as const;

const PRIVATE_KEY_BYTES = 32;

// Bound imported KDF work before authentication: the KDF is synchronous, so a command deadline
// cannot stop it. The library bounds scrypt memory only, not its CPU work of 128·r·n·p.
// Allow padded derived keys while bounding allocation.
const MAX_DKLEN = 1024;
const MAX_SCRYPT_N = 2 ** 20;
const MAX_SCRYPT_R = 8;
const MAX_SCRYPT_P = 16;
const MAX_SCRYPT_WORK = 128 * MAX_SCRYPT_R * MAX_SCRYPT_N;
// SHA-256 block iterations, about the time of scrypt at MAX_SCRYPT_WORK. PBKDF2 runs every
// iteration once per 32-byte block of the derived key, so the bound covers c·ceil(dklen/32).
const MAX_PBKDF2_WORK = 4_000_000;

// Returns why the scrypt parameters exceed the supported work, or undefined when they are within it.
export function scryptWorkProblem(params: {
  n: unknown;
  r: unknown;
  p: unknown;
}): string | undefined {
  const { n, r, p } = params;
  if (
    typeof n !== "number" ||
    !Number.isSafeInteger(n) ||
    n < 2 ||
    n > MAX_SCRYPT_N ||
    (n & (n - 1)) !== 0
  )
    return `crypto.kdfparams.n must be a power of two from 2 to ${MAX_SCRYPT_N}, got ${String(n)}`;
  if (typeof r !== "number" || !Number.isSafeInteger(r) || r < 1 || r > MAX_SCRYPT_R)
    return `crypto.kdfparams.r must be an integer from 1 to ${MAX_SCRYPT_R}, got ${String(r)}`;
  if (typeof p !== "number" || !Number.isSafeInteger(p) || p < 1 || p > MAX_SCRYPT_P)
    return `crypto.kdfparams.p must be an integer from 1 to ${MAX_SCRYPT_P}, got ${String(p)}`;
  if (128 * r * n * p > MAX_SCRYPT_WORK)
    return `crypto.kdfparams n·r·p is ${n * r * p}, above the supported ${MAX_SCRYPT_WORK / 128}: deriving the key would take longer than any import should`;
  return undefined;
}

export const Web3Crypto = {
  scryptKey(
    password: string,
    salt: Bytes,
    p: { n: number; r: number; p: number; dklen: number },
  ): Bytes {
    return scrypt(utf8ToBytes(password), salt, { N: p.n, r: p.r, p: p.p, dkLen: p.dklen });
  },

  // The Web3 MAC uses derived-key bytes 16..31.
  mac(dk: Bytes, ciphertext: Bytes): Bytes {
    return keccak_256(concatBytes(dk.slice(16, 32), ciphertext));
  },

  // AES-CTR uses the same operation for encryption and decryption.
  crypt(dk: Bytes, iv: Bytes, data: Bytes): Bytes {
    return ctr(dk.slice(0, 16), iv).encrypt(data);
  },
};

// Display address: TRON uses 41-prefixed hex; EVM uses 0x-prefixed hex.
export interface KeystoreV3File {
  version: 3;
  id: string;
  address: string;
  crypto: {
    cipher: "aes-128-ctr";
    ciphertext: string;
    cipherparams: { iv: string };
    kdf: "scrypt";
    kdfparams: { n: number; r: number; p: number; dklen: number; salt: string };
    mac: string;
  };
}

const invalid = (why: string) =>
  new UsageError("invalid_keystore", `not a valid V3 keystore: ${why}`);

export const KeystoreV3 = {
  // hexAddress is display metadata, not authenticated identity.
  encrypt(privateKey: Bytes, password: string, hexAddress: string): KeystoreV3File {
    if (privateKey.length !== PRIVATE_KEY_BYTES) {
      throw new ExecutionError(
        "encoding_error",
        `a keystore holds a ${PRIVATE_KEY_BYTES}-byte private key, got ${privateKey.length}`,
      );
    }
    const salt = randomBytes(32);
    const iv = randomBytes(16);
    const dk = Web3Crypto.scryptKey(password, salt, SCRYPT_STANDARD);
    const ciphertext = Web3Crypto.crypt(dk, iv, privateKey);
    return {
      version: 3,
      id: randomUUID(),
      address: hexAddress,
      crypto: {
        cipher: "aes-128-ctr",
        ciphertext: bytesToHex(ciphertext),
        cipherparams: { iv: bytesToHex(iv) },
        kdf: "scrypt",
        kdfparams: { ...SCRYPT_STANDARD, salt: bytesToHex(salt) },
        mac: bytesToHex(Web3Crypto.mac(dk, ciphertext)),
      },
    };
  },

  // Ignores the stored address; callers must derive identity from the decrypted key.
  decrypt(file: unknown, password: string): Bytes {
    const f = asRecord(file, "not a JSON object");
    if (f.version !== 3) throw invalid(`version must be 3, got ${JSON.stringify(f.version)}`);
    const c = asRecord(f.crypto, "missing crypto section");
    if (c.cipher !== "aes-128-ctr") throw invalid(`unsupported cipher ${JSON.stringify(c.cipher)}`);

    const ciphertext = hexField(c.ciphertext, "crypto.ciphertext");
    const iv = hexField(
      asRecord(c.cipherparams, "missing crypto.cipherparams").iv,
      "crypto.cipherparams.iv",
    );
    const dk = deriveKey(c, password);

    // Compare decoded MAC bytes so hex case does not affect password validation.
    const mac = hexField(c.mac, "crypto.mac");
    if (!equalBytes(Web3Crypto.mac(dk, ciphertext), mac)) {
      throw new ExecutionError("wrong_keystore_password", "incorrect keystore file password");
    }
    const plaintext = Web3Crypto.crypt(dk, iv, ciphertext);
    // A valid MAC does not guarantee the payload is a private key.
    if (plaintext.length !== PRIVATE_KEY_BYTES) {
      throw invalid(
        `decrypted payload is ${plaintext.length} bytes, expected a ${PRIVATE_KEY_BYTES}-byte private key`,
      );
    }
    return plaintext;
  },
};

function deriveKey(c: Record<string, unknown>, password: string): Bytes {
  const p = asRecord(c.kdfparams, "missing crypto.kdfparams");
  const salt = hexField(p.salt, "crypto.kdfparams.salt");
  const dklen = intField(p.dklen, "crypto.kdfparams.dklen");
  // Require all 16 MAC key bytes at dk[16:32]; dklen <= 16 makes the MAC password-independent.
  if (dklen < PRIVATE_KEY_BYTES) {
    throw invalid(
      `crypto.kdfparams.dklen must be at least ${PRIVATE_KEY_BYTES}, got ${dklen}: a shorter derived key cannot bind the MAC to the password`,
    );
  }
  // Bound allocation before either KDF runs.
  if (dklen > MAX_DKLEN) {
    throw invalid(
      `crypto.kdfparams.dklen must be at most ${MAX_DKLEN}, got ${dklen}: no keystore needs a derived key that long`,
    );
  }
  if (c.kdf === "scrypt") {
    const params = {
      n: intField(p.n, "crypto.kdfparams.n"),
      r: intField(p.r, "crypto.kdfparams.r"),
      p: intField(p.p, "crypto.kdfparams.p"),
    };
    const problem = scryptWorkProblem(params);
    if (problem !== undefined) throw invalid(problem);
    // Convert library parameter refusals into invalid-keystore errors.
    return derived(() => Web3Crypto.scryptKey(password, salt, { ...params, dklen }));
  }
  if (c.kdf === "pbkdf2") {
    if (p.prf !== undefined && p.prf !== "hmac-sha256")
      throw invalid(`unsupported pbkdf2 prf ${JSON.stringify(p.prf)}`);
    const c = intField(p.c, "crypto.kdfparams.c");
    // Bound PBKDF2 work before running the KDF.
    const blocks = Math.ceil(dklen / 32);
    if (c * blocks > MAX_PBKDF2_WORK) {
      throw invalid(
        `crypto.kdfparams.c times the ${blocks} derived 32-byte blocks must be at most ${MAX_PBKDF2_WORK}, got ${c * blocks}: deriving the key would take longer than any import should`,
      );
    }
    return derived(() => pbkdf2(sha256, utf8ToBytes(password), salt, { c, dkLen: dklen }));
  }
  throw invalid(`unsupported kdf ${JSON.stringify(c.kdf)}`);
}

// Report imported KDF parameter failures as invalid keystores.
function derived(kdf: () => Bytes): Bytes {
  try {
    return kdf();
  } catch (e) {
    throw invalid(`crypto.kdfparams could not derive a key: ${(e as Error).message}`);
  }
}

function asRecord(value: unknown, why: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(why);
  return value as Record<string, unknown>;
}

function equalBytes(a: Bytes, b: Bytes): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function hexField(value: unknown, field: string): Bytes {
  if (typeof value !== "string" || !/^[0-9a-fA-F]*$/.test(value) || value.length % 2 !== 0) {
    throw invalid(`${field} is not a hex string`);
  }
  return hexToBytes(value);
}

function intField(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0)
    throw invalid(`${field} is not a positive integer`);
  return value;
}
