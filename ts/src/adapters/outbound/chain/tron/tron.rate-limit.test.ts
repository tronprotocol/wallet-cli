import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { TronRpcClient } from "./tron.js";
import { processBroadcastGuard } from "../../../../application/services/broadcast-guard.js";
import { submitWithTxId } from "../../../../application/services/broadcast-identity.js";
import type { DispatchCheck } from "../../../../application/contracts/deadline.js";

const ADDRESS = "TNPeeaaFB7K9cmo4uQpcU32zGK8G1NYqeL";
const CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const TX_ID = "0d10b8f45a67f953034721ec7108721d17964a83a60a501c45db868816762431";
const SIGNED = {
  txID: TX_ID,
  signature: ["sig"],
  raw_data: { contract: [{}] },
  raw_data_hex: "00",
} as never;
const CHECK: DispatchCheck = {
  signal: new AbortController().signal,
  assertDispatchable: () => {},
};

let server: Server | undefined;
afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

// A node that answers every request with HTTP 429.
async function rateLimitedClient(): Promise<{ client: TronRpcClient; paths: string[] }> {
  const paths: string[] = [];
  server = createServer((req, res) => {
    paths.push(String(req.url));
    req.resume();
    res.writeHead(429, { "content-type": "application/json" });
    res.end('{"Error":"rate limit exceeded"}');
  });
  const port = await new Promise<number>((resolve) =>
    server!.listen(0, "127.0.0.1", () => resolve((server!.address() as AddressInfo).port)),
  );
  return {
    client: new TronRpcClient(`http://127.0.0.1:${port}`, undefined, processBroadcastGuard),
    paths,
  };
}

describe("TronRpcClient HTTP 429", () => {
  it("maps a TronWeb request that TronWeb rewraps as text to provider_rate_limited", async () => {
    const { client, paths } = await rateLimitedClient();
    const error = await client
      .triggerSmartContract(ADDRESS, CONTRACT, "transfer(address,uint256)", [], {
        feeLimit: "100000000" as never,
        callValue: "0" as never,
      })
      .catch((e: unknown) => e);
    expect(paths).toEqual(["/wallet/getblock"]);
    expect(error).toMatchObject({
      code: "provider_rate_limited",
      message: "TRON triggerSmartContract rate limit exceeded",
      details: { httpStatus: 429 },
    });
  });

  it("maps a raw HTTP request to provider_rate_limited", async () => {
    const { client, paths } = await rateLimitedClient();
    const error = await client.getAccount(ADDRESS).catch((e: unknown) => e);
    expect(paths).toEqual(["/wallet/getaccount"]);
    expect(error).toMatchObject({
      code: "provider_rate_limited",
      message: "TRON getAccount rate limit exceeded",
      details: { httpStatus: 429 },
    });
  });

  it("reports a refused broadcast with its txId and no unknown outcome", async () => {
    const { client, paths } = await rateLimitedClient();
    const error = await submitWithTxId(TX_ID, () => client.broadcast(SIGNED, CHECK)).catch(
      (e: unknown) => e,
    );
    expect(paths).toEqual(["/wallet/broadcasttransaction"]);
    expect(error).toMatchObject({
      code: "provider_rate_limited",
      message: "TRON broadcast rate limit exceeded",
      details: { httpStatus: 429, txId: TX_ID },
    });
    expect(error).not.toHaveProperty("details.outcome");
  });
});
