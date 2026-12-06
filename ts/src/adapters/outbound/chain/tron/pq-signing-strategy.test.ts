import { describe, it, expect } from "vitest";
import { utils as tronUtils } from "tronweb";
import {
  encodePqTransaction,
  PQ_SCHEMES,
  pqAddress,
  pqGenerateKeyPair,
  pqWitnessFromJson,
  pqWitnessSigner,
} from "../../../../domain/pq/index.js";
import type { TronTransactionArtifact } from "../../../../domain/types/index.js";
import { tronPqSignStrategy } from "./pq-signing-strategy.js";
import { decodeTransactionHex, encodeTransactionHex } from "./transaction-codec.js";

const TO = "41e552f6487585c2b58bc2c9bb4492bc1f17132cd0";

function buildTx(ownerHex: string): TronTransactionArtifact {
  const raw_data = {
    contract: [
      {
        parameter: {
          value: { amount: 1_000_000, owner_address: ownerHex, to_address: TO },
          type_url: "type.googleapis.com/protocol.TransferContract",
        },
        type: "TransferContract",
      },
    ],
    ref_block_bytes: "0a1b",
    ref_block_hash: "c1e5f0a1d2b3c4d5",
    expiration: 1753180800000,
    timestamp: 1753180740000,
  };
  const shell = { visible: false, raw_data, raw_data_hex: "", txID: "" };
  const pb = tronUtils.transaction.txJsonToPb(shell as never);
  return {
    ...shell,
    raw_data_hex: tronUtils.transaction.txPbToRawDataHex(pb).toLowerCase(),
    txID: tronUtils.transaction.txPbToTxID(pb).replace(/^0x/, ""),
  };
}

describe.each(PQ_SCHEMES)("tronPqSignStrategy %s", (scheme) => {
  const key = pqGenerateKeyPair(scheme);
  const owner = pqAddress(scheme, key.publicKey);
  const ownerHex = tronUtils.address.toHex(owner);

  it("adds a witness the node credits to the key's address, leaving the input untouched", async () => {
    const tx = buildTx(ownerHex);
    const signed = await tronPqSignStrategy.sign(key, tx);
    expect(tx.pq_auth_sig).toBeUndefined();
    expect(signed.txID).toBe(tx.txID);
    expect(signed.pq_auth_sig).toHaveLength(1);
    const witness = pqWitnessFromJson(signed.pq_auth_sig![0]!)!;
    expect(pqWitnessSigner(witness, tx.raw_data_hex, tx.txID)).toBe(owner);
  });

  it("encodes the witness as protobuf field 6 for /wallet/broadcasthex", async () => {
    const signed = await tronPqSignStrategy.sign(key, buildTx(ownerHex));
    const witness = pqWitnessFromJson(signed.pq_auth_sig![0]!)!;
    expect(encodeTransactionHex(signed)).toBe(
      encodePqTransaction(signed.raw_data_hex, [], [witness]),
    );
  });

  it("decodes its own hex back to the same witness, so tx sign and tx broadcast accept it", async () => {
    const signed = await tronPqSignStrategy.sign(key, buildTx(ownerHex));
    const decoded = decodeTransactionHex(encodeTransactionHex(signed));
    expect(decoded.txID).toBe(signed.txID);
    expect(decoded.pq_auth_sig).toEqual(signed.pq_auth_sig);
    expect(decoded.signature).toBeUndefined();
  });

  it("refuses a transaction whose raw_data does not match raw_data_hex", async () => {
    const tx = buildTx(ownerHex);
    const tampered = structuredClone(tx);
    (tampered.raw_data.contract[0]!.parameter!.value as { amount: number }).amount = 2;
    await expect(tronPqSignStrategy.sign(key, tampered)).rejects.toMatchObject({
      code: "tx_integrity",
    });
  });
});

describe("encodeTransactionHex with pq_auth_sig", () => {
  it("refuses a witness with an unknown scheme", () => {
    const key = pqGenerateKeyPair("FN_DSA_512");
    const tx = buildTx(tronUtils.address.toHex(pqAddress("FN_DSA_512", key.publicKey)));
    const bad = { ...tx, pq_auth_sig: [{ scheme: "RSA", public_key: "00", signature: "00" }] };
    expect(() => encodeTransactionHex(bad)).toThrow(
      expect.objectContaining({ code: "invalid_transaction" }),
    );
  });
});
