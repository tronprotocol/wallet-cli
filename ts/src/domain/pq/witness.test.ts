import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import {
  encodePqTransaction,
  encodePqWitness,
  pqAddress,
  pqGenerateKeyPair,
  pqTransactionDigest,
  pqWitness,
  pqWitnessSigner,
} from "./index.js";

type Field = { field: number; value: number | Uint8Array };

// A reader written independently of the encoder, so one mistake cannot hide in both.
function readFields(buf: Uint8Array): Field[] {
  const out: Field[] = [];
  let i = 0;
  const readVarint = (): number => {
    let result = 0;
    for (let mul = 1; ; mul *= 128) {
      const b = buf[i++]!;
      result += (b & 0x7f) * mul;
      if (b < 0x80) return result;
    }
  };
  while (i < buf.length) {
    const k = readVarint();
    if ((k & 7) === 0) out.push({ field: k >>> 3, value: readVarint() });
    else {
      const len = readVarint();
      out.push({ field: k >>> 3, value: buf.subarray(i, i + len) });
      i += len;
    }
  }
  return out;
}

const raw = new TextEncoder().encode("raw_data as the node built it");
const rawDataHex = bytesToHex(raw);
const txID = bytesToHex(sha256(raw));

describe("PQ witness encoding", () => {
  it("lays out PQAuthSig as scheme = 1, public_key = 2, signature = 3", () => {
    const w = {
      scheme: "FN_DSA_512" as const,
      publicKey: new Uint8Array(896).fill(7),
      signature: new Uint8Array(657).fill(9),
    };
    const f = readFields(encodePqWitness(w));
    expect(f.map((x) => x.field)).toEqual([1, 2, 3]);
    expect(f[0]!.value).toBe(1);
    expect(f[1]!.value).toEqual(w.publicKey);
    expect(f[2]!.value).toEqual(w.signature);
  });

  it("writes ML_DSA_44 as wire value 2", () => {
    const w = {
      scheme: "ML_DSA_44" as const,
      publicKey: new Uint8Array(1312),
      signature: new Uint8Array(2420),
    };
    expect(readFields(encodePqWitness(w))[0]!.value).toBe(2);
  });

  it("orders raw_data, ECDSA signatures, then witnesses", () => {
    const w = pqWitness(pqGenerateKeyPair("FN_DSA_512"), rawDataHex, txID);
    const ecdsa = "ab".repeat(65);
    const f = readFields(hexToBytes(encodePqTransaction(rawDataHex, [ecdsa], [w])));
    expect(f.map((x) => x.field)).toEqual([1, 2, 6]);
    expect(f[0]!.value).toEqual(raw);
    expect(bytesToHex(f[1]!.value as Uint8Array)).toBe(ecdsa);
    expect(f[2]!.value).toEqual(encodePqWitness(w));
  });
});

describe("PQ transaction signing", () => {
  it("signs sha256(raw_data) and credits the key's address", () => {
    const key = pqGenerateKeyPair("FN_DSA_512");
    const w = pqWitness(key, rawDataHex, txID);
    expect(pqWitnessSigner(w, rawDataHex, txID)).toBe(pqAddress("FN_DSA_512", key.publicKey));
  });

  it("refuses to sign when the transaction ID does not match raw_data", () => {
    expect(() => pqTransactionDigest(rawDataHex, "00".repeat(32))).toThrow(
      expect.objectContaining({ code: "tx_integrity" }),
    );
  });

  it("credits no one for a witness over another transaction", () => {
    const other = new TextEncoder().encode("another transaction");
    const w = pqWitness(
      pqGenerateKeyPair("ML_DSA_44"),
      bytesToHex(other),
      bytesToHex(sha256(other)),
    );
    expect(pqWitnessSigner(w, rawDataHex, txID)).toBeUndefined();
  });
});
