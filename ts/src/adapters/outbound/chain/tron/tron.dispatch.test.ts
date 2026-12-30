import { describe, it, expect } from "vitest";
import { processBroadcastGuard } from "../../../../application/services/broadcast-guard.js";
import { submitWithTxId } from "../../../../application/services/broadcast-identity.js";
import {
  DeadlineExpiredError,
  type DispatchCheck,
} from "../../../../application/contracts/deadline.js";
import { sunAmount } from "../../../../domain/amounts/index.js";
import { TronRpcClient } from "./tron.js";
import { tronSignStrategy } from "./signing-strategy.js";
import { withTronWeb } from "./__test-support__/tronweb.js";
import { expiredCheck } from "../../http/__test-support__/dispatch.js";

const TX_ID = "0d10b8f45a67f953034721ec7108721d17964a83a60a501c45db868816762431";
const SIGNED = {
  txID: TX_ID,
  signature: ["sig"],
  raw_data: { contract: [{}] },
  raw_data_hex: "00",
} as never;

// A node whose broadcast endpoint counts requests and never answers.
function silentNode() {
  const { client, tronweb } = withTronWeb(
    () => new TronRpcClient("http://localhost:1", undefined, processBroadcastGuard),
  );
  const sent: string[] = [];
  tronweb.fullNode.instance.request = ((config: { url?: string }) => {
    sent.push(String(config.url));
    return new Promise(() => {});
  }) as never;
  return { client, sent };
}

describe("TronRpcClient broadcast dispatch", () => {
  it("refuses an expired submit before sending, so no txId is attached", async () => {
    const { client, sent } = silentNode();
    const error = await submitWithTxId(TX_ID, () => client.broadcast(SIGNED, expiredCheck())).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DeadlineExpiredError);
    expect(error).not.toHaveProperty("details.txId");
    expect(sent).toEqual([]);
  });

  it("reports a sent broadcast whose reply is lost as timeout with the txId", async () => {
    const { client, sent } = silentNode();
    const controller = new AbortController();
    const check: DispatchCheck = { signal: controller.signal, assertDispatchable: () => {} };
    const pending = submitWithTxId(TX_ID, () => client.broadcast(SIGNED, check)).catch(
      (e: unknown) => e,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent).toHaveLength(1);
    controller.abort(new DeadlineExpiredError());
    expect(await pending).toMatchObject({ code: "timeout", details: { txId: TX_ID } });
  });

  it("runs the submit check after a queue delay and refuses when too little time is left", async () => {
    const { client, sent } = silentNode();
    let admitted = true;
    const check: DispatchCheck = {
      signal: new AbortController().signal,
      assertDispatchable: () => {
        if (!admitted) throw new DeadlineExpiredError("too little time is left to submit");
      },
    };
    // Two reads hold both permits, so the broadcast waits in the queue.
    void client.getAccount("T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb").catch(() => {});
    void client.getAccount("T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb").catch(() => {});
    admitted = false;
    const error = await Promise.race([
      client.broadcast(SIGNED, check).catch((e: unknown) => e),
      new Promise((resolve) => setTimeout(() => resolve("still queued"), 50)),
    ]);
    expect(error).toBe("still queued");
    expect(sent.filter((url) => url.includes("broadcast"))).toEqual([]);
  });

  describe("a signed deploy near TronWeb's 64-level copy limit", () => {
    const CHECK: DispatchCheck = {
      signal: new AbortController().signal,
      assertDispatchable: () => {},
    };

    async function submitDeploy(tuples: number) {
      const { client, tronweb } = withTronWeb(
        () => new TronRpcClient("http://localhost:1", undefined, processBroadcastGuard),
      );
      const sent: string[] = [];
      tronweb.fullNode.instance.request = (async (config: { url?: string }) => {
        sent.push(String(config.url));
        return { data: { result: true } };
      }) as never;
      tronweb.trx.getCurrentRefBlockParams = async () => ({
        ref_block_bytes: "f7c4",
        ref_block_hash: "0d5c9f3c08da6358",
        expiration: 1_786_286_820_000,
        timestamp: 1_786_286_760_000,
      });
      let input: object = { name: "x", type: "uint256" };
      for (let i = 0; i < tuples; i++) input = { name: "t", type: "tuple", components: [input] };
      const built = await client.deployContract("TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL", {
        abi: [{ type: "function", name: "f", stateMutability: "nonpayable", inputs: [input] }],
        bytecode: "6080",
        feeLimit: sunAmount("1000000"),
      });
      const prepared = client.prepareTransaction(built, { permissionId: 0 });
      const signed = await tronSignStrategy.sign(`0x${"11".repeat(32)}`, prepared as never);
      const outcome = await submitWithTxId(prepared.txID, () =>
        client.broadcast(signed as never, CHECK),
      ).catch((e: unknown) => e);
      return { outcome, sent, txId: prepared.txID };
    }

    it("sends 26 nested tuples", async () => {
      const { outcome, sent, txId } = await submitDeploy(26);
      expect(outcome).toEqual({ txId });
      expect(sent).toHaveLength(1);
    });

    it("reports 27 nested tuples as invalid_transaction, with nothing sent", async () => {
      const { outcome, sent } = await submitDeploy(27);
      expect(sent).toEqual([]);
      expect(outcome).toMatchObject({ code: "invalid_transaction" });
      expect(outcome).not.toHaveProperty("details.txId");
      expect(outcome).not.toHaveProperty("details.outcome");
    });
  });
});
