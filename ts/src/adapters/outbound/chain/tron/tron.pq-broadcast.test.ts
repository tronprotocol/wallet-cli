import { describe, it, expect, vi } from "vitest";
import { utils as tronUtils } from "tronweb";
import {
  CommandDeadline,
  requestDispatchCheck,
} from "../../../../application/services/command-deadline.js";
import { processBroadcastGuard } from "../../../../application/services/broadcast-guard.js";
import { pqAddress, pqGenerateKeyPair } from "../../../../domain/pq/index.js";
import type { TronTransactionArtifact } from "../../../../domain/types/index.js";
import { TronRpcClient } from "./tron.js";
import { tronPqSignStrategy } from "./pq-signing-strategy.js";
import { encodeTransactionHex } from "./transaction-codec.js";
import { withTronWeb } from "./__test-support__/tronweb.js";

const NO_CHECK = requestDispatchCheck(new CommandDeadline(0));

async function pqSignedTransfer(): Promise<TronTransactionArtifact> {
  const key = pqGenerateKeyPair("FN_DSA_512");
  const raw_data = {
    contract: [
      {
        parameter: {
          value: {
            amount: 1,
            owner_address: tronUtils.address.toHex(pqAddress("FN_DSA_512", key.publicKey)),
            to_address: "41e552f6487585c2b58bc2c9bb4492bc1f17132cd0",
          },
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
  const pb = tronUtils.transaction.txJsonToPb({ raw_data } as never);
  const tx = {
    raw_data,
    raw_data_hex: tronUtils.transaction.txPbToRawDataHex(pb).toLowerCase(),
    txID: tronUtils.transaction.txPbToTxID(pb).replace(/^0x/, ""),
  };
  return tronPqSignStrategy.sign(key, tx);
}

describe("TronRpcClient.broadcast with a PQ witness", () => {
  it("sends the protobuf hex with the witness to /wallet/broadcasthex, not the JSON endpoint", async () => {
    const signed = await pqSignedTransfer();
    const { client, tronweb } = withTronWeb(
      () => new TronRpcClient("http://localhost:1", undefined, processBroadcastGuard),
    );
    const sendHex = vi.fn(async () => ({ result: true, txid: signed.txID }));
    const sendRaw = vi.fn();
    tronweb.trx.sendHexTransaction = sendHex as never;
    tronweb.trx.sendRawTransaction = sendRaw as never;

    await expect(client.broadcast(signed, NO_CHECK)).resolves.toMatchObject({ txId: signed.txID });
    expect(sendRaw).not.toHaveBeenCalled();
    expect(sendHex).toHaveBeenCalledWith(encodeTransactionHex(signed));
  });
});
