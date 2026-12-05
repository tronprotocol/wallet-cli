import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import tron from "./fixtures/falcon512-bc.json" with { type: "json" };
// Signatures from pqSign that BouncyCastle accepted under java-tron's FNDSA512.verify rules.
import noble from "./fixtures/falcon512-noble.json" with { type: "json" };
import {
  pqAddress,
  pqGenerateKeyPair,
  pqKeyPairFromPersisted,
  pqKeyPairFromSecretHex,
  pqPersistedKey,
  pqWitnessMaxBytes,
  encodePqAuthSigFields,
  PQ_SCHEME_SPECS,
  pqPublicKey,
  pqSign,
  pqVerify,
  PQ_SCHEMES,
} from "./index.js";

// The fixture is TRON's FNDSA512 code run on BouncyCastle (it reproduces java-tron's FNDSA512KatTest
// vectors): keys, address and a signature exactly as a TRON node or the Java CLI produces them.
const tronPk = hexToBytes(tron.publicKeyHex);
const tronSk = hexToBytes(tron.privateKeyHex);
const txid = hexToBytes(tron.txIdHex);
const tronSig = hexToBytes(tron.signatureHex);

describe("FN_DSA_512 interop with java-tron", () => {
  it("derives java-tron's address", () => {
    expect(pqAddress("FN_DSA_512", tronPk)).toBe(tron.addressBase58);
  });

  it("verifies a java-tron signature", () => {
    expect(pqVerify("FN_DSA_512", tronPk, txid, tronSig)).toBe(true);
  });

  it("recomputes java-tron's public key from its secret key", () => {
    expect(bytesToHex(pqPublicKey("FN_DSA_512", tronSk))).toBe(tron.publicKeyHex);
  });

  it("loads the Java CLI's persisted f ‖ g ‖ F ‖ h key", () => {
    const key = pqKeyPairFromPersisted("FN_DSA_512", concatBytes(tronSk, tronPk));
    expect(bytesToHex(key.publicKey)).toBe(tron.publicKeyHex);
    expect(bytesToHex(pqPersistedKey(key))).toBe(tron.privateKeyHex + tron.publicKeyHex);
  });

  it("refuses a persisted key whose stored public key belongs to another key", () => {
    const other = pqGenerateKeyPair("FN_DSA_512").publicKey;
    expect(() => pqKeyPairFromPersisted("FN_DSA_512", concatBytes(tronSk, other))).toThrow(
      expect.objectContaining({ code: "invalid_private_key" }),
    );
  });

  it("signs with java-tron's key under the node's length and header rules", () => {
    const key = { scheme: "FN_DSA_512" as const, publicKey: tronPk, secretKey: tronSk };
    for (let i = 0; i < 32; i++) {
      const sig = pqSign(key, txid);
      expect(sig[0]).toBe(0x39);
      expect(sig.length).toBeGreaterThanOrEqual(617);
      expect(sig.length).toBeLessThanOrEqual(667);
      expect(pqVerify("FN_DSA_512", tronPk, txid, sig)).toBe(true);
    }
  });

  it("keeps verifying signatures that java-tron accepted from this signer", () => {
    for (const sig of noble.signaturesHex) {
      expect(pqVerify("FN_DSA_512", tronPk, txid, hexToBytes(sig))).toBe(true);
    }
  });

  it("rejects non-compressed Falcon encodings that the node rejects", () => {
    const padded = tronSig.slice();
    padded[0] = 0x59;
    expect(pqVerify("FN_DSA_512", tronPk, txid, padded)).toBe(false);
  });
});

describe.each(PQ_SCHEMES)("%s", (scheme) => {
  const key = pqGenerateKeyPair(scheme);

  it("round-trips sign and verify and rejects another message", () => {
    const sig = pqSign(key, txid);
    expect(pqVerify(scheme, key.publicKey, txid, sig)).toBe(true);
    const other = txid.slice();
    other[0]! ^= 1;
    expect(pqVerify(scheme, key.publicKey, other, sig)).toBe(false);
  });

  it("round-trips the persisted form", () => {
    const loaded = pqKeyPairFromPersisted(scheme, pqPersistedKey(key));
    expect(loaded.publicKey).toEqual(key.publicKey);
    expect(loaded.secretKey).toEqual(key.secretKey);
  });

  it("refuses key material of the wrong length", () => {
    expect(() => pqKeyPairFromPersisted(scheme, new Uint8Array(32))).toThrow(
      expect.objectContaining({ code: "invalid_private_key" }),
    );
    expect(() => pqAddress(scheme, new Uint8Array(33))).toThrow(
      expect.objectContaining({ code: "encoding_error" }),
    );
  });
});

describe("pqKeyPairFromSecretHex", () => {
  it("imports java-tron's Falcon key as the bare secret key or the persisted bytes", () => {
    const persisted = bytesToHex(concatBytes(tronSk, tronPk));
    for (const hex of [
      tron.privateKeyHex,
      persisted,
      `0x${persisted}`,
      ` ${persisted.toUpperCase()} `,
    ]) {
      const key = pqKeyPairFromSecretHex("FN_DSA_512", hex);
      expect(pqAddress("FN_DSA_512", key.publicKey)).toBe(tron.addressBase58);
    }
  });

  it.each(PQ_SCHEMES)("round-trips a %s key through its persisted hex", (scheme) => {
    const key = pqGenerateKeyPair(scheme);
    const back = pqKeyPairFromSecretHex(scheme, bytesToHex(pqPersistedKey(key)));
    expect(bytesToHex(back.publicKey)).toBe(bytesToHex(key.publicKey));
  });

  it.each([
    ["not hex", "zz"],
    ["an odd number of digits", "abc"],
    ["the wrong length", "00".repeat(32)],
  ])("refuses %s with invalid_private_key", (_label, hex) => {
    expect(() => pqKeyPairFromSecretHex("FN_DSA_512", hex)).toThrow(
      expect.objectContaining({ code: "invalid_private_key" }),
    );
  });
});

describe("pqWitnessMaxBytes", () => {
  it.each(PQ_SCHEMES)(
    "is the encoded size of a %s witness with the longest signature",
    (scheme) => {
      const spec = PQ_SCHEME_SPECS[scheme];
      const encoded = encodePqAuthSigFields([
        {
          scheme,
          publicKey: new Uint8Array(spec.publicKeyLength),
          signature: new Uint8Array(spec.signatureMaxLength),
        },
      ]);
      expect(pqWitnessMaxBytes(scheme)).toBe(encoded.length);
    },
  );
});
