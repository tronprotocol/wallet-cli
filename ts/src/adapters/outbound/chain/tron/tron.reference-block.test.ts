import { afterEach, describe, expect, it, vi } from "vitest";
import { TronRpcClient } from "./tron.js";
import { createHash } from "node:crypto";
import type { Signer, TronTransactionArtifact } from "../../../../domain/types/index.js";
import { SigningService } from "../../../../application/services/signing/signing-service.js";
import { CommandDeadline } from "../../../../application/services/command-deadline.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const HEAD_TIME = 1_800_000_000_000;
const NILE = { id: "tron:3448148188", family: "tron", chainId: "3448148188" } as never;

// A block id whose bytes 8..16 (hex 16..32) encode the height, so each height has its own hash.
const blockId = (height: number) =>
  `${height.toString(16).padStart(16, "0")}${height.toString(16).padStart(16, "a")}${"0".repeat(32)}`;
const refHash = (height: number) => blockId(height).slice(16, 32);
const refBytes = (height: number) => (height & 0xffff).toString(16).padStart(4, "0");

const block = (height: number) => ({
  blockID: blockId(height),
  block_header: { raw_data: { number: height, timestamp: HEAD_TIME } },
});

function nodeAt(head: number) {
  const requested: Array<number | "head"> = [];
  const fetch = vi.fn(async (url: string, init: { body: string }) => {
    const height = url.endsWith("/wallet/getnowblock")
      ? "head"
      : (JSON.parse(init.body) as { num: number }).num;
    requested.push(height);
    return Response.json(block(height === "head" ? head : height));
  });
  vi.stubGlobal("fetch", fetch);
  return { client: new TronRpcClient("https://node.invalid"), requested };
}

interface RawProto {
  setRefBlockBytes(value: Uint8Array): void;
  setRefBlockHash(value: Uint8Array): void;
  setTimestamp(value: number): void;
  serializeBinary(): Uint8Array;
}
const RawData = (
  globalThis as unknown as { TronWebProto: { Transaction: { raw: new () => RawProto } } }
).TronWebProto.Transaction.raw;

type Ref = { bytes: string; hash: string };

function rawDataHex(ref: Ref, timestamp: number): string {
  const raw = new RawData();
  raw.setRefBlockBytes(Buffer.from(ref.bytes, "hex"));
  raw.setRefBlockHash(Buffer.from(ref.hash, "hex"));
  raw.setTimestamp(timestamp);
  return Buffer.from(raw.serializeBinary()).toString("hex");
}

// raw_data mirrors the signed bytes unless `json` names another reference.
const transaction = (ref: Ref, timestamp = HEAD_TIME - 60_000, json: Ref = ref) =>
  ({
    txID: "ab",
    raw_data: { ref_block_bytes: json.bytes, ref_block_hash: json.hash, timestamp },
    raw_data_hex: rawDataHex(ref, timestamp),
  }) as unknown as TronTransactionArtifact;

describe("TronRpcClient.referenceBlockStatus", () => {
  it("holds a reference block below the head", async () => {
    const { client, requested } = nodeAt(1_000_000);
    const ref = { bytes: refBytes(999_980), hash: refHash(999_980) };
    await expect(client.referenceBlockStatus(transaction(ref))).resolves.toBe("held");
    expect(requested).toEqual(["head", 999_980]);
  });

  it("holds the head block itself without a second read", async () => {
    const { client, requested } = nodeAt(1_000_000);
    const ref = { bytes: refBytes(1_000_000), hash: refHash(1_000_000) };
    await expect(client.referenceBlockStatus(transaction(ref))).resolves.toBe("held");
    expect(requested).toEqual(["head"]);
  });

  it("finds the reference block across a 16-bit wrap of ref_block_bytes", async () => {
    // 0x10002 wraps to bytes 0002; the referenced 0x0fff0 has bytes fff0.
    const { client, requested } = nodeAt(0x10002);
    const ref = { bytes: refBytes(0x0fff0), hash: refHash(0x0fff0) };
    await expect(client.referenceBlockStatus(transaction(ref))).resolves.toBe("held");
    expect(requested).toEqual(["head", 0x0fff0]);
  });

  it("reports a block at that height with another hash as a different chain", async () => {
    const { client } = nodeAt(1_000_000);
    const ref = { bytes: refBytes(999_980), hash: "1234567890abcdef" };
    await expect(client.referenceBlockStatus(transaction(ref))).resolves.toBe("different");
  });

  it("reports a reference block newer than the node's head as not reached", async () => {
    const { client } = nodeAt(1_000_000);
    const ref = { bytes: refBytes(1_000_005), hash: refHash(1_000_005) };
    await expect(client.referenceBlockStatus(transaction(ref, HEAD_TIME + 15_000))).resolves.toBe(
      "not-reached",
    );
  });

  it("reports an unknown reference block older than the head as a different chain", async () => {
    const { client } = nodeAt(1_000_000);
    const ref = { bytes: refBytes(1_000_005), hash: refHash(1_000_005) };
    await expect(client.referenceBlockStatus(transaction(ref))).resolves.toBe("different");
  });

  it("reads the reference from the signed bytes, not from raw_data", async () => {
    const { client } = nodeAt(1_000_000);
    const held = { bytes: refBytes(999_980), hash: refHash(999_980) };
    const foreign = { bytes: refBytes(999_980), hash: "1234567890abcdef" };
    await expect(client.referenceBlockStatus(transaction(foreign, undefined, held))).resolves.toBe(
      "different",
    );
    await expect(client.referenceBlockStatus(transaction(held, undefined, foreign))).resolves.toBe(
      "held",
    );
  });

  it.each([
    [
      "a past signed timestamp beside a future JSON one",
      HEAD_TIME - 60_000,
      HEAD_TIME + 15_000,
      "different",
    ],
    [
      "a future signed timestamp beside a past JSON one",
      HEAD_TIME + 15_000,
      HEAD_TIME - 60_000,
      "not-reached",
    ],
  ])("judges an unheld reference by %s", async (_label, signedTime, jsonTime, status) => {
    const { client } = nodeAt(1_000_000);
    const ref = { bytes: refBytes(1_000_005), hash: refHash(1_000_005) };
    const tx = {
      txID: "ab",
      raw_data: { ref_block_bytes: ref.bytes, ref_block_hash: ref.hash, timestamp: jsonTime },
      raw_data_hex: rawDataHex(ref, signedTime),
    } as unknown as TronTransactionArtifact;
    await expect(client.referenceBlockStatus(tx)).resolves.toBe(status);
  });

  it.each([
    [
      "a one-byte ref_block_bytes",
      { raw_data_hex: rawDataHex({ bytes: "12", hash: refHash(1) }, 1) },
    ],
    ["a short ref_block_hash", { raw_data_hex: rawDataHex({ bytes: "0001", hash: "abcd" }, 1) }],
    ["undecodable raw_data_hex", { raw_data_hex: "zz" }],
    ["valid hex that is not a protobuf", { raw_data_hex: "ff" }],
    [
      "no raw_data_hex",
      { raw_data: { ref_block_bytes: refBytes(1), ref_block_hash: refHash(1), timestamp: 1 } },
    ],
  ])("refuses %s without reading the node", async (_label, tx) => {
    const { client, requested } = nodeAt(1_000_000);
    await expect(
      client.referenceBlockStatus({ txID: "ab", ...tx } as unknown as TronTransactionArtifact),
    ).rejects.toMatchObject({ code: "invalid_transaction" });
    expect(requested).toEqual([]);
  });
});

describe("service signing of a contract type TronWeb cannot re-encode", () => {
  const HELD = { bytes: refBytes(999_980), hash: refHash(999_980) };
  const FOREIGN = { bytes: refBytes(999_980), hash: "1234567890abcdef" };

  function marketTx(signed: Ref | undefined, json: Ref) {
    const P = (globalThis as unknown as { TronWebProto: any }).TronWebProto;
    const contract = new P.Transaction.Contract();
    contract.setType(52);
    const raw = new P.Transaction.raw();
    raw.addContract(contract);
    if (signed) {
      raw.setRefBlockBytes(Buffer.from(signed.bytes, "hex"));
      raw.setRefBlockHash(Buffer.from(signed.hash, "hex"));
    }
    raw.setTimestamp(HEAD_TIME - 60_000);
    const hex = Buffer.from(raw.serializeBinary()).toString("hex");
    return {
      visible: false,
      txID: createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex"),
      raw_data: {
        contract: [{ type: "MarketSellAssetContract", parameter: { value: {} } }],
        ref_block_bytes: json.bytes,
        ref_block_hash: json.hash,
        timestamp: HEAD_TIME - 60_000,
      },
      raw_data_hex: hex,
    } as unknown as TronTransactionArtifact;
  }

  function signWith(transaction: TronTransactionArtifact) {
    const { client } = nodeAt(1_000_000);
    const sign = vi.fn(async (tx: unknown) => tx);
    const signer = { kind: "software", address: "T1", sign } as unknown as Signer;
    const result = new SigningService({ get: () => client } as never).sign(
      { deadline: new CommandDeadline(5_000), emit: () => {} },
      {
        network: NILE,
        origin: "service",
        signer,
        payload: { kind: "transaction", transaction },
      },
    );
    return { result, sign };
  }

  it("signs when the signed bytes reference a block the node holds", async () => {
    const { result, sign } = signWith(marketTx(HELD, FOREIGN));
    await expect(result).resolves.toBeDefined();
    expect(sign).toHaveBeenCalledOnce();
  });

  it.each([
    ["a foreign reference", FOREIGN, "chain_id_mismatch"],
    ["no reference", undefined, "invalid_transaction"],
  ])("never reaches the signer when the signed bytes carry %s", async (_label, signed, code) => {
    const { result, sign } = signWith(marketTx(signed, HELD));
    await expect(result).rejects.toMatchObject({ code });
    expect(sign).not.toHaveBeenCalled();
  });
});
