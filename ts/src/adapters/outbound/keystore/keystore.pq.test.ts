import { describe, it, expect, vi } from "vitest";

vi.mock(
  "@noble/hashes/scrypt.js",
  async () => import("../persistence/crypto/__test-support__/cheap-scrypt.js"),
);
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Keystore, walletAddress } from "./index.js";
import { AtomicFileStore } from "../persistence/fs/index.js";
import {
  PQ_SCHEMES,
  pqAddress,
  pqGenerateKeyPair,
  pqPersistedKey,
} from "../../../domain/pq/index.js";

function freshKeystore() {
  const root = mkdtempSync(join(tmpdir(), "ks-pq-"));
  let password = "masterpw123A!";
  const ks = new Keystore(root, new AtomicFileStore(), () => password);
  return { ks, root, setPassword: (pw: string) => (password = pw) };
}

function keyFiles(root: string): string[] {
  return existsSync(join(root, "keys")) ? readdirSync(join(root, "keys")) : [];
}

describe.each(PQ_SCHEMES)("Keystore PQ accounts (%s)", (scheme) => {
  it("stores the key under its PQ address and decrypts it back", () => {
    const { ks, root } = freshKeystore();
    const key = pqGenerateKeyPair(scheme);
    const { accountId, created } = ks.importPq({ key, label: "pq" });
    expect(created).toBe(true);

    const d = ks.describe(accountId);
    expect(d).toMatchObject({ type: "pq", scheme, family: "tron", index: null, active: true });
    expect(d.addresses).toEqual({ tron: pqAddress(scheme, key.publicKey) });

    const { wallet } = ks.resolveAccount(accountId, "tron");
    expect(walletAddress(wallet, "tron")).toBe(pqAddress(scheme, key.publicKey));
    expect(walletAddress(wallet, "evm")).toBeUndefined();
    if (wallet.source.type !== "pq") throw new Error("expected a pq source");

    const back = ks.decryptPqKey(wallet.source.keyId, scheme);
    expect(bytesToHex(back.secretKey)).toBe(bytesToHex(key.secretKey));
    expect(bytesToHex(back.publicKey)).toBe(bytesToHex(key.publicKey));

    const blob = JSON.parse(
      readFileSync(join(root, "keys", `${wallet.source.keyId}.json`), "utf8"),
    );
    expect(blob.type).toBe("pq-privkey");
    expect(readFileSync(join(root, "keys", `${wallet.source.keyId}.json`), "utf8")).not.toContain(
      bytesToHex(pqPersistedKey(key)).slice(0, 64),
    );
  });

  it("keeps a repeated import of the same key idempotent", () => {
    const { ks, root } = freshKeystore();
    const key = pqGenerateKeyPair(scheme);
    const first = ks.importPq({ key });
    const again = ks.importPq({ key });
    expect(again).toEqual({ accountId: first.accountId, created: false });
    expect(keyFiles(root)).toHaveLength(1);
  });

  it("never hands a PQ key to the ECDSA path, or an ECDSA key to the PQ path", () => {
    const { ks } = freshKeystore();
    const { accountId } = ks.importPq({ key: pqGenerateKeyPair(scheme) });
    const { wallet } = ks.resolveAccount(accountId);
    if (wallet.source.type !== "pq") throw new Error("expected a pq source");
    const pqKeyId = wallet.source.keyId;
    expect(() => ks.decryptKey(pqKeyId)).toThrow(/pq-privkey/);

    const ecdsa = ks.import({ secret: "11".repeat(32), type: "privateKey" });
    const ecdsaWallet = ks.resolveAccount(ecdsa.accountId).wallet;
    if (ecdsaWallet.source.type !== "privateKey") throw new Error("expected a privateKey source");
    const ecdsaKeyId = ecdsaWallet.source.keyId;
    expect(() => ks.decryptPqKey(ecdsaKeyId, scheme)).toThrow(/raw-privkey/);
  });

  it("re-encrypts the PQ key on a password change", () => {
    const { ks, setPassword } = freshKeystore();
    const key = pqGenerateKeyPair(scheme);
    const { accountId } = ks.importPq({ key, label: "pq" });
    const { wallet } = ks.resolveAccount(accountId);
    if (wallet.source.type !== "pq") throw new Error("expected a pq source");

    expect(ks.changePassword("masterpw123A!", "newMasterPw456B!")).toEqual({
      wallets: ["pq"],
      count: 1,
    });
    setPassword("newMasterPw456B!");
    expect(bytesToHex(ks.decryptPqKey(wallet.source.keyId, scheme).secretKey)).toBe(
      bytesToHex(key.secretKey),
    );
  });

  it("removes the key file when the account is deleted", () => {
    const { ks, root } = freshKeystore();
    const { accountId } = ks.importPq({ key: pqGenerateKeyPair(scheme) });
    expect(ks.delete(accountId)).toMatchObject({ scope: "wallet", secretRemoved: true });
    expect(keyFiles(root)).toEqual([]);
  });
});
