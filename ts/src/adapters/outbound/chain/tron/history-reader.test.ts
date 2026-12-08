import { DeadlineExpiredError } from "../../../../application/contracts/deadline.js";
import { RequestPacer } from "../../http/request-pacer.js";
import {
  CommandDeadline,
  requestDispatchCheck,
} from "../../../../application/services/command-deadline.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TronGridHistoryReader } from "./history-reader.js";
import { expiringCheck } from "../../http/__test-support__/dispatch.js";
import { ERROR_CODES } from "../../../../domain/errors/codes.js";
import type { NetworkDescriptor } from "../../../../domain/types/index.js";

const NO_CHECK = requestDispatchCheck(new CommandDeadline(0));

const network = { httpEndpoint: "http://localhost:1" } as NetworkDescriptor;

afterEach(() => vi.unstubAllGlobals());

function nodeAnswers(status: number, body = "{}") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status })),
  );
}

const read = (check = NO_CHECK) =>
  new TronGridHistoryReader().get(network, "TXaddr", { limit: 20 }, check);

describe("TronGridHistoryReader failures", () => {
  it.each([
    [503, "rpc_error", "same"],
    [500, "rpc_error", "same"],
    [429, "provider_rate_limited", "later"],
    [404, "history_not_supported", "never"],
  ] as const)("HTTP %i → %s", async (status, code, retry) => {
    nodeAnswers(status);
    await expect(read()).rejects.toMatchObject({ code });
    expect(ERROR_CODES[code].retry).toBe(retry);
  });

  it("reports a timeout as timeout", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "TimeoutError")),
          );
        }),
    );
    await expect(read(expiringCheck(20))).rejects.toMatchObject({ code: "timeout" });
  });

  it("reports a network failure as rpc_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(read()).rejects.toMatchObject({ code: "rpc_error" });
  });

  it.each(["not json", "null", '{"data": {}}', '{"success": true}', '{"data": null}'])(
    "reports a malformed body %j as invalid_node_response",
    async (body) => {
      nodeAnswers(200, body);
      await expect(read()).rejects.toMatchObject({ code: "invalid_node_response" });
    },
  );

  it("reports a network without an endpoint as history_not_supported", async () => {
    await expect(
      new TronGridHistoryReader().get({} as NetworkDescriptor, "TXaddr", { limit: 20 }, NO_CHECK),
    ).rejects.toMatchObject({ code: "history_not_supported" });
  });

  it("reads an empty page", async () => {
    nodeAnswers(200, '{"data": []}');
    await expect(read()).resolves.toMatchObject({ count: 0, records: [] });
  });
});

describe("TronGridHistoryReader TRC10 transfers", () => {
  const OWNER = "TEPk9tW9ngsUv7jdQrDr8kh3GNVHm1X6Kd";
  const OWNER_HEX = "41303b40e232f4394f7715db3b133155a628a0b689";
  const TO_HEX = "419783744f5a16e0597cf421335550bf1fd903cd03";
  const page = (asset_name: string) =>
    JSON.stringify({
      data: [
        {
          txID: "aa".repeat(32),
          block_timestamp: 1,
          ret: [{ contractRet: "SUCCESS" }],
          raw_data: {
            contract: [
              {
                type: "TransferAssetContract",
                parameter: {
                  value: {
                    amount: 1000000,
                    asset_name,
                    owner_address: OWNER_HEX,
                    to_address: TO_HEX,
                  },
                },
              },
            ],
          },
        },
        {
          txID: "bb".repeat(32),
          block_timestamp: 2,
          ret: [{ contractRet: "SUCCESS" }],
          raw_data: {
            contract: [
              {
                type: "TransferContract",
                parameter: {
                  value: { amount: 2000000, owner_address: OWNER_HEX, to_address: TO_HEX },
                },
              },
            ],
          },
        },
      ],
    });

  function answers(history: string, asset: (body: string) => Response) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        const path = new URL(String(url)).pathname;
        calls.push(path);
        if (path === "/wallet/getassetissuebyid") return asset(String(init?.body));
        return new Response(history, { status: 200 });
      }),
    );
    return calls;
  }

  const readOwner = (only?: "native") =>
    new TronGridHistoryReader().get(
      network,
      OWNER,
      { limit: 20, ...(only ? { only } : {}) },
      NO_CHECK,
    );

  it("reports the asset and its units in unfiltered history", async () => {
    const calls = answers(page("1007445"), () =>
      Response.json({
        id: "1007445",
        name: "tenergy.dev",
        abbr: "TEN",
        precision: 6,
        trx_num: 1,
        num: 1,
      }),
    );
    const result = await readOwner();
    expect(result.records[0]).toMatchObject({
      type: "TransferAsset",
      amount: "1",
      rawAmount: "1000000",
      symbol: "TEN",
      assetId: "1007445",
    });
    expect(result.records[1]).toMatchObject({ type: "Transfer", amount: "2", symbol: "TRX" });
    expect(calls.filter((path) => path === "/wallet/getassetissuebyid")).toHaveLength(1);
  });

  it("excludes TRC10 from native history without an asset lookup", async () => {
    const calls = answers(page("1007445"), () => Response.json({}));
    await expect(readOwner("native")).resolves.toMatchObject({
      count: 1,
      records: [{ type: "Transfer", amount: "2", symbol: "TRX" }],
    });
    expect(calls).toEqual([`/v1/accounts/${OWNER}/transactions`]);
  });

  it("keeps the raw amount and no symbol when the asset metadata cannot be read", async () => {
    answers(page("1007445"), () => new Response("down", { status: 500 }));
    const record = (await readOwner()).records[0]!;
    expect(record).toMatchObject({ amount: "", rawAmount: "1000000", assetId: "1007445" });
    expect(record.symbol).toBeUndefined();
  });

  it("fails timeout when the command deadline ends an asset lookup that was sent", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string | URL, init?: RequestInit) => {
        if (new URL(String(url)).pathname !== "/wallet/getassetissuebyid") {
          return Promise.resolve(new Response(page("1007445"), { status: 200 }));
        }
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "TimeoutError")),
          );
        });
      }),
    );
    const pending = new TronGridHistoryReader().get(
      network,
      OWNER,
      { limit: 20 },
      expiringCheck(30),
    );
    await expect(pending).rejects.toMatchObject({ code: "timeout" });
  });

  it("names a pre-id asset by its name without a lookup", async () => {
    const calls = answers(page("Star"), () => Response.json({}));
    const record = (await readOwner()).records[0]!;
    expect(record).toMatchObject({ amount: "", rawAmount: "1000000", symbol: "Star" });
    expect(record).not.toHaveProperty("assetId");
    expect(calls).not.toContain("/wallet/getassetissuebyid");
  });
});

describe("TronGridHistoryReader pagination", () => {
  const address = "TXaddr";
  const native = (time: number) => ({
    txID: String(time),
    block_timestamp: time,
    raw_data: {
      contract: [{ type: "TransferContract", parameter: { value: { amount: 1000000 } } }],
    },
  });
  const trigger = { raw_data: { contract: [{ type: "TriggerSmartContract" }] } };
  const page = (data: unknown[], fingerprint?: string) =>
    Response.json({ data, meta: { fingerprint } });
  const reader = () =>
    new TronGridHistoryReader(() => new RequestPacer({ minIntervalMs: 0, maxInFlight: 1 }));
  function pages(...responses: Response[]) {
    const fetch = vi.fn(async (_url: URL) => {
      const response = responses.shift();
      if (!response) throw new Error("Unexpected page request");
      return response;
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("follows fingerprints through a page without transfers and returns the newest matches up to the limit", async () => {
    const fetch = pages(
      page([trigger], "page 2+&"),
      page([native(3), native(2), native(1)], "unused"),
    );
    const result = await reader().get(network, address, { only: "native", limit: 2 }, NO_CHECK);
    expect(result).toMatchObject({ only: "native", count: 2 });
    expect(result.records.map(({ txId }) => txId)).toEqual(["3", "2"]);
    expect(result).not.toHaveProperty("scanLimitReachedAt");
    expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get("fingerprint"))).toEqual([
      null,
      "page 2+&",
    ]);
    expect(fetch.mock.calls.map(([url]) => new URL(url).searchParams.get("limit"))).toEqual([
      "200",
      "200",
    ]);
  });

  it("returns partial results on exhaustion without a cap signal", async () => {
    const fetch = pages(page([trigger, native(2)], "page2"), page([trigger]));
    const result = await reader().get(network, address, { only: "native", limit: 2 }, NO_CHECK);
    expect(result.count).toBe(1);
    expect(result).not.toHaveProperty("scanLimitReachedAt");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("returns partial results and the number scanned once the page cap is reached", async () => {
    const fetch = pages(
      page([native(3), trigger], "page2"),
      page([trigger], "page3"),
      page([trigger], "page4"),
    );
    const result = await reader().get(network, address, { only: "native", limit: 3 }, NO_CHECK);
    expect(result).toMatchObject({ count: 1, scanLimitReachedAt: 4 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not send the next page once the deadline has expired", async () => {
    const controller = new AbortController();
    const response = page([trigger], "page2");
    const text = await response.text();
    vi.spyOn(response, "text").mockImplementation(async () => {
      controller.abort(new DeadlineExpiredError());
      return text;
    });
    const fetch = pages(response);
    await expect(
      reader().get(
        network,
        address,
        { only: "native", limit: 1 },
        {
          signal: controller.signal,
          assertDispatchable: () => controller.signal.throwIfAborted(),
        },
      ),
    ).rejects.toBeInstanceOf(DeadlineExpiredError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [undefined, "transactions", trigger, "TriggerSmart"],
    [
      "token",
      "transactions/trc20",
      { transaction_id: "token", type: "Approval", value: "2" },
      "Approval",
    ],
  ] as const)("fetches one unchanged page for only=%s", async (only, resource, record, type) => {
    const fetch = pages(page([record], "ignored"));
    await expect(
      reader().get(network, address, { only, limit: 3 }, NO_CHECK),
    ).resolves.toMatchObject({
      only: only ?? "all",
      count: 1,
      records: [{ type }],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = new URL(fetch.mock.calls[0]![0]);
    expect(url.pathname + url.search).toBe(
      `/v1/accounts/${address}/${resource}?limit=3&visible=true`,
    );
  });
});
