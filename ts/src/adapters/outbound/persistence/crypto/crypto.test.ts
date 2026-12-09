import { describe, it, expect } from "vitest";
import { utf8ToBytes, bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { CryptoEnvelope } from "./index.js";

describe("CryptoEnvelope", () => {
  const secret = utf8ToBytes("a very secret seed phrase entropy");

  it("round-trips plaintext with the correct password", () => {
    const blob = CryptoEnvelope.encrypt(secret, "pw123A", "vlt_1", "bip39-seed");
    const out = CryptoEnvelope.decrypt(blob, "pw123A");
    expect(bytesToHex(out)).toBe(bytesToHex(secret));
  });

  it("produces a self-describing blob with salt+iv+mac", () => {
    const blob = CryptoEnvelope.encrypt(secret, "pw", "vlt_2", "raw-privkey");
    expect(blob.crypto.cipher).toBe("aes-128-ctr");
    expect(blob.crypto.kdf).toBe("scrypt");
    expect(blob.crypto.kdfparams.salt).toMatch(/^[0-9a-f]+$/);
    expect(blob.crypto.cipherparams.iv).toMatch(/^[0-9a-f]+$/);
    expect(blob.crypto.mac).toMatch(/^[0-9a-f]+$/);
    expect(blob.type).toBe("raw-privkey");
  });

  it("rejects a wrong password with auth_failed", () => {
    const blob = CryptoEnvelope.encrypt(secret, "right", "vlt_3", "bip39-seed");
    expect(() => CryptoEnvelope.decrypt(blob, "wrong")).toThrowError(/auth_failed|incorrect/);
  });

  it.each([16, 64])("refuses a file declaring dklen %i before checking the password", (dklen) => {
    const blob = CryptoEnvelope.encrypt(secret, "right", "vlt_4", "bip39-seed");
    const tampered = structuredClone(blob);
    tampered.crypto.kdfparams = { ...tampered.crypto.kdfparams, n: 2, dklen };
    // With dklen 16 the MAC key slice dk[16:32] is empty, so this MAC matches any password.
    tampered.crypto.mac = bytesToHex(keccak_256(hexToBytes(tampered.crypto.ciphertext)));
    expect(() => CryptoEnvelope.decrypt(tampered, "any wrong password")).toThrowError(
      expect.objectContaining({ code: "encoding_error" }),
    );
  });

  it("refuses scrypt work beyond the supported ceiling before deriving a key", () => {
    const blob = CryptoEnvelope.encrypt(secret, "right", "vlt_5", "bip39-seed");
    const tampered = structuredClone(blob);
    tampered.crypto.kdfparams = { ...tampered.crypto.kdfparams, n: 1024, r: 1, p: 2 ** 20 };
    const started = performance.now();
    expect(() => CryptoEnvelope.decrypt(tampered, "right")).toThrowError(
      expect.objectContaining({ code: "encoding_error" }),
    );
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("uses a fresh salt+iv per encryption", () => {
    const a = CryptoEnvelope.encrypt(secret, "pw", "id", "bip39-seed");
    const b = CryptoEnvelope.encrypt(secret, "pw", "id", "bip39-seed");
    expect(a.crypto.kdfparams.salt).not.toBe(b.crypto.kdfparams.salt);
    expect(a.crypto.ciphertext).not.toBe(b.crypto.ciphertext);
  });
});
