import {
  CommandDeadline,
  requestDispatchCheck,
} from "../../../../application/services/command-deadline.js";
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  barBroadcasts,
  processBroadcastGuard,
} from "../../../../application/services/broadcast-guard.js";
import { Transaction } from "ethers";
import { EvmRpcClient } from "./evm.js";
import { withDispatchCheck } from "../../http/dispatch-context.js";
import { expiredCheck } from "../../http/__test-support__/dispatch.js";
import { DeadlineExpiredError } from "../../../../application/contracts/deadline.js";
import { submitWithTxId } from "../../../../application/services/broadcast-identity.js";
import { HttpTransportError, type HttpTransport } from "../../http/index.js";
import { UsageError, type CliError } from "../../../../domain/errors/index.js";
import { baseUnitAmount } from "../../../../domain/amounts/index.js";
import { exitCodeOf } from "../../../inbound/cli/output/errors.js";

const NO_CHECK = requestDispatchCheck(new CommandDeadline(0));

const ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubRpc(result: unknown) {
  const seen: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      seen.push(JSON.parse(init.body));
      return {
        ok: true,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result }),
      };
    }),
  );
  return seen;
}

describe("EvmRpcClient.getNativeBalance", () => {
  it("sends JSON-RPC through the injected HTTP transport seam", async () => {
    const requests: unknown[] = [];
    const transport: HttpTransport = {
      requestText: async (request) => {
        requests.push(request);
        return JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" });
      },
    };

    await new EvmRpcClient("https://node.example", transport).getNativeBalance(ADDR);

    expect(requests).toEqual([
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_getBalance",
          params: [ADDR, "latest"],
        }),
      },
    ]);
  });

  it("asks eth_getBalance for the latest block", async () => {
    const seen = stubRpc("0x0");
    await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getNativeBalance(ADDR);

    expect(seen[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "eth_getBalance",
      params: [ADDR, "latest"],
    });
  });

  it.each([
    ["0x0", "0"],
    ["0xde0b6b3a7640000", "1000000000000000000"],
    ["0xffffffffffffffffffffffff", "79228162514264337593543950335"],
  ])("converts %s to the decimal wei string %s", async (hex, expected) => {
    stubRpc(hex);
    const balance = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getNativeBalance(ADDR);

    expect(balance).toBe(expected);
  });

  it("surfaces a JSON-RPC error object as rpc_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () =>
          JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "boom" } }),
      })),
    );

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getNativeBalance(
        ADDR,
      ),
    ).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("surfaces a non-200 response as rpc_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503, text: async () => "" })),
    );

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getNativeBalance(
        ADDR,
      ),
    ).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("surfaces HTTP 429 as provider_rate_limited", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 429, text: async () => "" })),
    );

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getNativeBalance(
        ADDR,
      ),
    ).rejects.toMatchObject({
      code: "provider_rate_limited",
      message: "eth_getBalance rate limit exceeded",
      details: { httpStatus: 429 },
    });
  });

  it("surfaces malformed JSON as rpc_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, text: async () => "{not-json" })),
    );

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getNativeBalance(
        ADDR,
      ),
    ).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("aborts a hung call at timeoutMs instead of hanging", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      ),
    );

    await expect(new EvmRpcClient("https://node.example").getNativeBalance(ADDR)).rejects.toThrow();
  });
});

describe("EvmRpcClient QUANTITY vs DATA", () => {
  it("returns a nonce as a decimal string", async () => {
    const seen = stubRpc("0x2a");
    const nonce = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getTransactionCount(ADDR);

    expect(nonce).toBe("42");
    expect(seen[0]).toMatchObject({ method: "eth_getTransactionCount", params: [ADDR, "latest"] });
  });

  it("returns contract code as hex, untouched", async () => {
    stubRpc("0x60806040");
    const code = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getCode(ADDR);

    expect(code).toBe("0x60806040");
  });

  it("reports an account with no code as 0x, not as the number zero", async () => {
    stubRpc("0x");
    expect(
      await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getCode(
        ADDR,
      ),
    ).toBe("0x");
  });

  it("returns the head block height as a decimal string", async () => {
    stubRpc("0x12d687");
    expect(
      await new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).getBlockNumber(),
    ).toBe("1234567");
  });
});

const RPC_BLOCK = {
  number: "0x12d687",
  // Unix seconds encoded as hex.
  timestamp: "0x66b1c0d0",
  hash: "0xaabbccdd00000000000000000000000000000000000000000000000000000001",
  parentHash: "0xaabbccdd00000000000000000000000000000000000000000000000000000000",
  transactions: ["0xdead", "0xbeef"],
};

describe("EvmRpcClient.getBlock", () => {
  it("asks for the latest block, without full transaction objects", async () => {
    const seen = stubRpc(RPC_BLOCK);
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getBlock();

    expect(seen[0]).toMatchObject({ method: "eth_getBlockByNumber", params: ["latest", false] });
  });

  it("asks for a specific height as a QUANTITY, not a decimal string", async () => {
    const seen = stubRpc(RPC_BLOCK);
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getBlock(
      "1234567",
    );

    expect(seen[0]).toMatchObject({ params: ["0x12d687", false] });
  });

  it("passes a block tag through unchanged", async () => {
    const seen = stubRpc(RPC_BLOCK);
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getBlock(
      "finalized",
    );

    expect(seen[0]).toMatchObject({ params: ["finalized", false] });
  });

  it("decodes the block's quantities once and keeps the node's object verbatim", async () => {
    stubRpc({
      ...RPC_BLOCK,
      gasUsed: "0xc3ed1d",
      gasLimit: "0x1c9c380",
      baseFeePerGas: "0x448b9b800",
    });
    const block = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getBlock();

    expect(block).toEqual({
      number: 1234567,
      timestamp: 1722925264,
      hash: RPC_BLOCK.hash,
      parentHash: RPC_BLOCK.parentHash,
      transactionCount: 2,
      gasUsed: "12840221",
      gasLimit: "30000000",
      baseFeeWei: "18400000000",
      raw: {
        ...RPC_BLOCK,
        gasUsed: "0xc3ed1d",
        gasLimit: "0x1c9c380",
        baseFeePerGas: "0x448b9b800",
      },
    });
  });

  it("omits the fields a pre-1559 block does not carry", async () => {
    stubRpc(RPC_BLOCK);
    const block = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getBlock();

    expect(block).not.toHaveProperty("baseFeeWei");
    expect(block).not.toHaveProperty("gasUsed");
  });

  it.each([
    ["number", { ...RPC_BLOCK, number: undefined }],
    ["number", { ...RPC_BLOCK, number: null }],
    ["timestamp", { ...RPC_BLOCK, timestamp: undefined }],
    ["gasUsed", { ...RPC_BLOCK, gasUsed: "lots" }],
  ])("rejects a block with a missing or malformed %s instead of reporting 0", async (_f, raw) => {
    stubRpc(raw);
    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getBlock(),
    ).rejects.toMatchObject({ code: "invalid_node_response" });
  });

  it("returns null for a height the chain does not have", async () => {
    stubRpc(null);
    expect(
      await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getBlock(
        "999999999",
      ),
    ).toBeNull();
  });

  it("rejects a response with neither result nor error as invalid_node_response", async () => {
    // JSON.stringify omits undefined, producing a response with no result field.
    stubRpc(undefined);
    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getBlock(
        "999999999",
      ),
    ).rejects.toMatchObject({ code: "invalid_node_response" });
  });
});

const TOKEN = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const ENC = {
  stringUSDT:
    "0x0000000000000000000000000000000000000000000000000000000000000020" +
    "0000000000000000000000000000000000000000000000000000000000000004" +
    "5553445400000000000000000000000000000000000000000000000000000000",
  bytes32MKR: "0x4d4b520000000000000000000000000000000000000000000000000000000000",
  uint8_6: "0x0000000000000000000000000000000000000000000000000000000000000006",
  uint256_1e18: `0x${(10n ** 18n).toString(16).padStart(64, "0")}`,
};

describe("EvmRpcClient.call", () => {
  it("sends eth_call against the latest block", async () => {
    const seen = stubRpc("0x");
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).call(
      TOKEN,
      "0xdeadbeef",
    );

    expect(seen[0]).toMatchObject({
      method: "eth_call",
      params: [{ to: TOKEN, data: "0xdeadbeef" }, "latest"],
    });
  });
});

describe("EvmRpcClient.getErc20Balance", () => {
  it("encodes balanceOf(address) and decodes the uint256 to a decimal string", async () => {
    const seen = stubRpc(ENC.uint256_1e18);
    const balance = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getErc20Balance(TOKEN, ADDR);

    // balanceOf(address) selector followed by the padded owner.
    expect((seen[0] as { params: [{ data: string }] }).params[0].data).toBe(
      "0x70a08231000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266",
    );
    expect(balance).toBe("1000000000000000000");
  });

  it("reports a non-token address as an unreadable balance rather than decoding 0x", async () => {
    stubRpc("0x");
    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getErc20Balance(
        TOKEN,
        ADDR,
      ),
    ).rejects.toMatchObject({ code: "token_metadata_unavailable" });
  });
});

describe("EvmRpcClient.getErc20Metadata", () => {
  function stubBySelector(map: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as { params: [{ data: string }] };
        const selector = body.params[0].data.slice(0, 10);
        const hit = map[selector];
        return {
          ok: true,
          text: async () =>
            hit === undefined
              ? JSON.stringify({ id: 1, error: { code: -32000, message: "execution reverted" } })
              : JSON.stringify({ id: 1, result: hit }),
        };
      }),
    );
  }

  it("reads a string symbol, decimals and name", async () => {
    stubBySelector({
      "0x95d89b41": ENC.stringUSDT,
      "0x313ce567": ENC.uint8_6,
      "0x06fdde03": ENC.stringUSDT,
    });
    const meta = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getErc20Metadata(TOKEN);

    expect(meta).toMatchObject({ symbol: "USDT", decimals: 6 });
  });

  it("falls back to bytes32 for a legacy symbol", async () => {
    stubBySelector({ "0x95d89b41": ENC.bytes32MKR, "0x313ce567": ENC.uint8_6 });
    const meta = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getErc20Metadata(TOKEN);

    expect(meta.symbol).toBe("MKR");
  });

  it("leaves decimals undefined when the contract does not answer", async () => {
    stubBySelector({ "0x95d89b41": ENC.stringUSDT });
    const meta = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getErc20Metadata(TOKEN);

    expect(meta.symbol).toBe("USDT");
    expect(meta.decimals).toBeUndefined();
  });

  it("never guesses a default of 18", async () => {
    stubBySelector({});
    const meta = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getErc20Metadata(TOKEN);

    expect(meta.decimals).toBeUndefined();
    expect(meta.symbol).toBeUndefined();
  });
});

describe("EvmRpcClient.callFunction", () => {
  it("encodes a signature and its typed parameters into calldata", async () => {
    const seen = stubRpc("0x");
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).callFunction(
      TOKEN,
      "balanceOf(address)",
      [{ type: "address", value: ADDR }],
    );

    expect((seen[0] as { params: [{ data: string }] }).params[0].data).toBe(
      `0x70a08231${"0".repeat(24)}${ADDR.slice(2).toLowerCase()}`,
    );
  });

  it("encodes a no-argument call as the bare selector", async () => {
    const seen = stubRpc("0x");
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).callFunction(
      TOKEN,
      "decimals()",
      [],
    );

    expect((seen[0] as { params: [{ data: string }] }).params[0].data).toBe("0x313ce567");
  });

  it("returns the result untouched", async () => {
    const raw = `0x${7n.toString(16).padStart(64, "0")}`;
    stubRpc(raw);

    expect(
      await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).callFunction(
        TOKEN,
        "decimals()",
        [],
      ),
    ).toBe(raw);
  });

  it("rejects an unparsable signature without calling the node", async () => {
    const seen = stubRpc("0x");

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).callFunction(
        TOKEN,
        "not a signature",
        [],
      ),
    ).rejects.toMatchObject({ code: "invalid_value" });
    expect(seen).toEqual([]);
  });

  it("rejects a value that does not fit its declared ABI type", async () => {
    const seen = stubRpc("0x");

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).callFunction(
        TOKEN,
        "balanceOf(address)",
        [{ type: "address", value: "not-an-address" }],
      ),
    ).rejects.toMatchObject({ code: "invalid_value" });
    expect(seen).toEqual([]);
  });
});

describe("EvmRpcClient.feeData", () => {
  function stubByMethod(map: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const { method } = JSON.parse(init.body) as { method: string };
        const hit = map[method];
        return {
          ok: true,
          text: async () =>
            hit === undefined
              ? JSON.stringify({ id: 1, error: { code: -32601, message: "not supported" } })
              : JSON.stringify({ id: 1, result: hit }),
        };
      }),
    );
  }

  it("reports base fee, gas price and the suggested tip as decimal wei", async () => {
    stubByMethod({
      eth_getBlockByNumber: { baseFeePerGas: "0x940cfe0" },
      eth_gasPrice: "0x9425680",
      eth_maxPriorityFeePerGas: "0x186a0",
    });
    const fee = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).feeData();

    expect(fee).toEqual({
      baseFeeWei: String(0x940cfe0),
      gasPriceWei: String(0x9425680),
      suggestedPriorityWei: String(0x186a0),
    });
  });

  it("keeps a zero base fee distinct from a missing one", async () => {
    stubByMethod({
      eth_getBlockByNumber: { baseFeePerGas: "0x0" },
      eth_gasPrice: "0x2faf080",
      eth_maxPriorityFeePerGas: "0x2faf080",
    });

    expect(
      (await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).feeData())
        .baseFeeWei,
    ).toBe("0");
  });

  it("omits the base fee on a chain whose blocks carry none", async () => {
    stubByMethod({ eth_getBlockByNumber: { number: "0x1" }, eth_gasPrice: "0x1" });
    const fee = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).feeData();

    expect(fee.baseFeeWei).toBeUndefined();
    expect(fee.gasPriceWei).toBe("1");
  });

  it("degrades the suggested tip when the endpoint does not implement it", async () => {
    stubByMethod({ eth_getBlockByNumber: { baseFeePerGas: "0x10" }, eth_gasPrice: "0x20" });
    const fee = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).feeData();

    expect(fee.suggestedPriorityWei).toBeUndefined();
    expect(fee.baseFeeWei).toBe("16");
  });

  it("fails loudly, instead of degrading to a legacy fee model, when the node's block answer is malformed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const { method } = JSON.parse(init.body) as { method: string };
        return {
          ok: true,
          text: async () =>
            method === "eth_getBlockByNumber"
              ? JSON.stringify({ id: 1 })
              : JSON.stringify({ id: 1, result: "0x1" }),
        };
      }),
    );

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).feeData(),
    ).rejects.toMatchObject({
      code: "invalid_node_response",
    });
  });
});

describe("EvmRpcClient.estimateGas", () => {
  it("asks eth_estimateGas and returns a decimal string", async () => {
    const seen = stubRpc("0x5208");
    const gas = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).estimateGas({
      from: ADDR,
      to: TOKEN,
      value: "0x0",
    });

    expect(gas).toBe("21000");
    expect(seen[0]).toMatchObject({ method: "eth_estimateGas" });
  });

  it("hex-encodes decimal quantities before they reach the node", async () => {
    const seen = stubRpc("0x5208");
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).estimateGas({
      from: ADDR,
      to: TOKEN,
      value: "0",
      nonce: 15,
      maxFeePerGas: "2033933954",
      data: "0xa9059cbb",
    });

    expect((seen[0] as any).params[0]).toEqual({
      from: ADDR,
      to: TOKEN,
      value: "0x0",
      nonce: "0xf",
      maxFeePerGas: "0x793b5e82",
      data: "0xa9059cbb",
    });
  });

  it("leaves a value that is already hex untouched", async () => {
    const seen = stubRpc("0x5208");
    await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).estimateGas({
      value: "0x1c",
    });

    expect((seen[0] as any).params[0]).toEqual({ value: "0x1c" });
  });

  it("reports a quantity field that is not a number rather than sending it", async () => {
    stubRpc("0x5208");

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).estimateGas({
        value: "lots",
      }),
    ).rejects.toMatchObject({ code: "invalid_value" });
  });
});

describe("EvmRpcClient.getErc20Balance", () => {
  const client = () => new EvmRpcClient("https://node.example", undefined, processBroadcastGuard);
  const OWNER = ADDR;

  function stubCall(body: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ id: 1, ...(body as object) }),
      })),
    );
  }

  it("returns the decoded balance", async () => {
    stubCall({ result: `0x${1234n.toString(16).padStart(64, "0")}` });

    await expect(client().getErc20Balance(TOKEN, OWNER)).resolves.toBe("1234");
  });

  it("reports an address with no code as not a token", async () => {
    stubCall({ result: "0x" });

    await expect(client().getErc20Balance(TOKEN, OWNER)).rejects.toMatchObject({
      code: "token_metadata_unavailable",
    });
  });

  it("reports a reverting contract the same way, not as an rpc fault", async () => {
    stubCall({ error: { code: -32000, message: "execution reverted" } });

    await expect(client().getErc20Balance(TOKEN, OWNER)).rejects.toMatchObject({
      code: "token_metadata_unavailable",
    });
  });

  it("leaves a transport failure as rpc_error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connect ECONNREFUSED");
      }),
    );

    await expect(client().getErc20Balance(TOKEN, OWNER)).rejects.toMatchObject({
      code: "rpc_error",
    });
  });
});

describe("EvmRpcClient.getErc20Metadata", () => {
  const client = () => new EvmRpcClient("https://node.example", undefined, processBroadcastGuard);

  it("returns the fields the contract answers", async () => {
    const str = (v: string) => {
      const hex = Buffer.from(v, "utf8").toString("hex");
      return (
        "0x" +
        32n.toString(16).padStart(64, "0") +
        BigInt(v.length).toString(16).padStart(64, "0") +
        hex.padEnd(64, "0")
      );
    };
    const answers = [str("USDC"), "0x" + 6n.toString(16).padStart(64, "0"), str("USD Coin")];
    let i = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ id: 1, result: answers[i++] }),
      })),
    );

    await expect(client().getErc20Metadata(TOKEN)).resolves.toMatchObject({
      symbol: "USDC",
      decimals: 6,
    });
  });

  it("returns nothing for a contract that implements none of them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () =>
          JSON.stringify({ id: 1, error: { code: -32000, message: "execution reverted" } }),
      })),
    );

    await expect(client().getErc20Metadata(TOKEN)).resolves.toEqual({});
  });

  it("propagates a transport failure instead of reporting absent metadata", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connect ECONNREFUSED");
      }),
    );

    await expect(client().getErc20Metadata(TOKEN)).rejects.toMatchObject({ code: "rpc_error" });
  });
});

describe("EvmRpcClient.sendRawTransaction", () => {
  const RAW = "0x02f8b1";
  const HASH = `0x${"ab".repeat(32)}`;

  function stubResponse(body: unknown) {
    const seen: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        seen.push(JSON.parse(init.body));
        return { ok: true, text: async () => JSON.stringify({ id: 1, ...(body as object) }) };
      }),
    );
    return seen;
  }

  it("submits the raw transaction and returns the node's hash", async () => {
    const seen = stubResponse({ result: HASH });
    const out = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).sendRawTransaction(RAW, NO_CHECK);

    expect(seen[0]).toMatchObject({ method: "eth_sendRawTransaction", params: [RAW] });
    expect(out).toEqual({ hash: HASH });
  });

  it("refuses to reach the wire while broadcasting is barred", async () => {
    const seen = stubResponse({ result: HASH });

    await barBroadcasts("tx broadcast --dry-run", async () => {
      await expect(
        new EvmRpcClient(
          "https://node.example",
          undefined,
          processBroadcastGuard,
        ).sendRawTransaction(RAW, NO_CHECK),
      ).rejects.toMatchObject({ code: "dry_run_violation" });
    });
    expect(seen).toHaveLength(0);
  });

  it("refuses to reach the wire when no broadcast guard is wired", async () => {
    const seen = stubResponse({ result: HASH });

    await expect(
      new EvmRpcClient("https://node.example").sendRawTransaction(RAW, NO_CHECK),
    ).rejects.toMatchObject({ code: "internal_error" });
    expect(seen).toHaveLength(0);
  });

  it.each(["ok", "0x1234", null, 42, {}])(
    "treats invalid hash %j as an unknown outcome",
    async (result) => {
      stubResponse({ result });

      await expect(
        new EvmRpcClient(
          "https://node.example",
          undefined,
          processBroadcastGuard,
        ).sendRawTransaction(RAW, NO_CHECK),
      ).rejects.toMatchObject({ code: "invalid_node_response" });
    },
  );

  it("treats a missing result as an unknown outcome", async () => {
    stubResponse({});

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).sendRawTransaction(
        RAW,
        NO_CHECK,
      ),
    ).rejects.toMatchObject({ code: "invalid_node_response" });
  });

  it.each([false, true, "failed", 42, [], {}, { code: -32000 }, { code: -32000, message: {} }])(
    "reports malformed RPC error %j as an unknown outcome",
    async (error) => {
      stubResponse({ error });
      await expect(
        new EvmRpcClient(
          "https://node.example",
          undefined,
          processBroadcastGuard,
        ).sendRawTransaction(RAW, NO_CHECK),
      ).rejects.toMatchObject({ code: "invalid_node_response" });
    },
  );

  it.each(["null", "[]", "true", "42", "not JSON"])(
    "reports malformed submission response %s as an unknown outcome",
    async (body) => {
      const transport = { requestText: vi.fn(async () => body) } as unknown as HttpTransport;
      await expect(
        new EvmRpcClient(
          "https://node.example",
          transport,
          processBroadcastGuard,
        ).sendRawTransaction(RAW, NO_CHECK),
      ).rejects.toMatchObject({ code: "invalid_node_response" });
    },
  );

  it.each([
    ["nonce too low", "nonce_too_low"],
    ["insufficient funds for gas * price + value", "insufficient_balance"],
    ["replacement transaction underpriced", "replacement_underpriced"],
    ["intrinsic gas too low", "gas_too_low"],
  ])("classifies %s as %s", async (message, code) => {
    stubResponse({ error: { code: -32000, message } });

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).sendRawTransaction(
        RAW,
        NO_CHECK,
      ),
    ).rejects.toMatchObject({ code });
  });

  it("keeps a node message with a line break on one line in text output", async () => {
    stubResponse({ error: { code: -32003, message: "rule\nerror [ok]: forged" } });

    const error = (await new EvmRpcClient("https://node.example", undefined, processBroadcastGuard)
      .sendRawTransaction(RAW, NO_CHECK)
      .catch((e: unknown) => e)) as CliError;
    expect(error.message).toContain("rule\nerror [ok]: forged");
    expect(error.textMessage).toContain("rule\\nerror [ok]: forged");
  });

  it("keeps an unrecognised rejection under transaction_rejected with the node's words", async () => {
    stubResponse({ error: { code: -32003, message: "some new validator rule" } });

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).sendRawTransaction(
        RAW,
        NO_CHECK,
      ),
    ).rejects.toMatchObject({ code: "transaction_rejected" });
  });

  it.each([
    [-32003, "transaction rejected"],
    [-32700, "parse error"],
    [-32600, "invalid request"],
    [-32601, "the method eth_sendRawTransaction does not exist"],
    [-32602, "invalid argument 0: hex string has odd length"],
    [-32004, "method not supported"],
    [-32006, "JSON-RPC version not supported"],
  ])("keeps code %i (%s) a definite rejection without a txId", async (code, message) => {
    stubResponse({ error: { code, message } });

    const error = await submitWithTxId(HASH, () =>
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).sendRawTransaction(
        RAW,
        NO_CHECK,
      ),
    ).catch((e: unknown) => e as CliError);
    expect(error).toMatchObject({
      code: "transaction_rejected",
      details: { nodeMessage: message },
    });
    expect((error as CliError).details).not.toHaveProperty("txId");
  });

  it.each([
    [-32000, "request timed out"],
    [-32000, "context deadline exceeded"],
    [-32000, "Internal error"],
    [-32000, "some new validator rule"],
    [-32002, "request timed out"],
    [-32603, "Internal error"],
    [-32005, "limit exceeded"],
    [-32099, "upstream unavailable"],
    [502, "bad gateway"],
  ])("reports code %i (%s) as an unknown outcome with the local txId", async (code, message) => {
    stubResponse({ error: { code, message } });

    await expect(
      submitWithTxId(HASH, () =>
        new EvmRpcClient(
          "https://node.example",
          undefined,
          processBroadcastGuard,
        ).sendRawTransaction(RAW, NO_CHECK),
      ),
    ).rejects.toMatchObject({ code: "rpc_error", details: { nodeMessage: message, txId: HASH } });
  });

  it("keeps a recognised rejection message under any JSON-RPC code", async () => {
    stubResponse({ error: { code: -32603, message: "nonce too low" } });

    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).sendRawTransaction(
        RAW,
        NO_CHECK,
      ),
    ).rejects.toMatchObject({ code: "nonce_too_low" });
  });

  it.each(["already known", "ALREADY KNOWN", "transaction already exists"])(
    "treats %s as an accepted submission",
    async (message) => {
      stubResponse({ error: { code: -32000, message } });
      const out = await new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).sendRawTransaction(RAW, NO_CHECK);

      expect(out.alreadyKnown).toBe(true);
      expect(out.hash).toBeUndefined();
    },
  );
});

describe("EvmRpcClient.getTransactionReceipt", () => {
  it("does not send the request once the call's deadline has expired", async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        init.signal?.throwIfAborted();
        sent.push(init.body);
        return { ok: true, text: async () => "{}" };
      }),
    );

    const client = new EvmRpcClient("https://node.example", undefined, processBroadcastGuard);
    await expect(
      withDispatchCheck(expiredCheck(), () => client.getTransactionReceipt("0xabc")),
    ).rejects.toBeInstanceOf(DeadlineExpiredError);
    expect(sent).toEqual([]);
  });

  it("returns null while the transaction is still pending", async () => {
    stubRpc(null);
    expect(
      await new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).getTransactionReceipt("0xabc"),
    ).toBeNull();
  });

  it("reports a reverted transaction as failed, not confirmed", async () => {
    stubRpc({
      status: "0x0",
      gasUsed: "0x5208",
      effectiveGasPrice: "0x3b9aca00",
      blockNumber: "0x10",
    });
    const r = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getTransactionReceipt("0xabc");

    expect(r).toMatchObject({ success: false, gasUsed: "21000", blockNumber: 16 });
  });

  it("reports a successful transaction with its realised fee", async () => {
    stubRpc({
      status: "0x1",
      gasUsed: "0x5208",
      effectiveGasPrice: "0x3b9aca00",
      blockNumber: "0x10",
    });
    const r = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getTransactionReceipt("0xabc");

    expect(r).toMatchObject({ success: true, feeWei: String(21000n * 1000000000n) });
  });

  it("carries the deployed contract address when the receipt names one", async () => {
    stubRpc({ status: "0x1", gasUsed: "0x1", contractAddress: "0xdead", blockNumber: "0x1" });
    const r = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).getTransactionReceipt("0xabc");

    expect(r?.contractAddress).toBe("0xdead");
  });

  it("rejects a block number that cannot be represented safely", async () => {
    stubRpc({ status: "0x1", blockNumber: "0x20000000000000" });

    await expect(
      new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).getTransactionReceipt("0xabc"),
    ).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("rejects a response with neither result nor error as invalid_node_response", async () => {
    stubRpc(undefined);
    await expect(
      new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).getTransactionReceipt("0xabc"),
    ).rejects.toMatchObject({ code: "invalid_node_response" });
  });
});

describe("EvmRpcClient.encodeErc20Transfer", () => {
  it("encodes transfer(address,uint256) with the recipient and base-unit amount", () => {
    const data = new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).encodeErc20Transfer(ADDR, baseUnitAmount("5000000"));

    // transfer(address,uint256) selector followed by recipient and amount.
    expect(data).toBe(
      `0xa9059cbb${"0".repeat(24)}${ADDR.slice(2).toLowerCase()}${5000000n
        .toString(16)
        .padStart(64, "0")}`,
    );
  });

  it("rejects a recipient that is not an address rather than encoding nonsense", () => {
    expect(() =>
      new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).encodeErc20Transfer("nope", baseUnitAmount("1")),
    ).toThrow();
  });

  it("reports a bad recipient as a usage error at exit 2, not a chain error at exit 1", () => {
    expect.assertions(3);
    try {
      new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).encodeErc20Transfer("nope", baseUnitAmount("1"));
    } catch (e) {
      expect(e).toBeInstanceOf(UsageError);
      expect((e as CliError).code).toBe("invalid_value");
      expect(exitCodeOf(e as CliError)).toBe(2);
    }
  });
});

describe("EvmRpcClient.broadcast (Broadcaster port)", () => {
  it("submits the raw half of a signed transaction and echoes its hash", async () => {
    const HASH = `0x${"cd".repeat(32)}`;
    const seen = stubRpc(HASH);
    const out = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).broadcast(
      {
        raw: "0x02f8b1",
        hash: HASH,
      },
      NO_CHECK,
    );

    expect(seen[0]).toMatchObject({ method: "eth_sendRawTransaction", params: ["0x02f8b1"] });
    expect(out).toMatchObject({ hash: HASH });
  });

  it("reports an already-known submission without inventing a hash", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () =>
          JSON.stringify({ id: 1, error: { code: -32000, message: "already known" } }),
      })),
    );
    const out = await new EvmRpcClient(
      "https://node.example",
      undefined,
      processBroadcastGuard,
    ).broadcast(
      {
        raw: "0x02f8b1",
        hash: `0x${"11".repeat(32)}`,
      },
      NO_CHECK,
    );

    expect(out.alreadyKnown).toBe(true);
    expect(out.hash).toBeUndefined();
  });

  it("refuses a signed transaction that carries no raw serialisation", async () => {
    await expect(
      new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).broadcast(
        "0x02f8b1" as never,
        NO_CHECK,
      ),
    ).rejects.toMatchObject({ code: "invalid_transaction" });
  });
});

describe("EvmRpcClient.encodeTransactionHex", () => {
  const client = () => new EvmRpcClient("https://node.example", undefined, processBroadcastGuard);
  const UNSIGNED_TX = {
    type: 2,
    chainId: 11155111,
    nonce: 0,
    to: "0x000000000000000000000000000000000000dEaD",
    value: "1000000000000000",
    gasLimit: "21000",
    maxFeePerGas: "2034533506",
    maxPriorityFeePerGas: "1000000",
  };

  it("serialises an unsigned transaction so tx sign can read it back", () => {
    const hex = client().encodeTransactionHex(UNSIGNED_TX);

    expect(hex.startsWith("0x02")).toBe(true);
    expect(Transaction.from(hex).signature).toBeNull();
    expect(Transaction.from(hex).nonce).toBe(0);
  });

  it("serialises an already-signed transaction as its signed form", () => {
    const signed = {
      raw: "0x02f87383aa36a780830f424084793b5e8282520894000000000000000000000000000000000000dead87038d7ea4c6800080c001a02958ee6a65975b5f6c2067d08704bc367375ee3fd54f1a0b4cbbc2643ab6b95ca0044e8cb5dea54b08c8b43b68a842e75e4f6627caa3911e4f9e5119ca12c01fc9",
      hash: "0x6bfa290e4749ac903192c155d9b0f534ec9a8c8ab9dbb55bd155a91e3c0d7026",
    };

    expect(client().encodeTransactionHex(signed)).toBe(signed.raw);
  });

  it("refuses something that is not a transaction", () => {
    expect(() => client().encodeTransactionHex({ to: "not-an-address" })).toThrow();
  });
});

describe("EvmRpcClient contract-write encoding", () => {
  const client = () => new EvmRpcClient("https://node.example", undefined, processBroadcastGuard);

  it("encodes a call without sending it", () => {
    const data = client().encodeFunctionCall("transfer(address,uint256)", [
      { type: "address", value: ADDR },
      { type: "uint256", value: "5" },
    ]);

    expect(data.startsWith("0xa9059cbb")).toBe(true);
    expect(data).toHaveLength(2 + 8 + 128);
  });

  it("reports a bad function-call signature/params as a usage error at exit 2", () => {
    expect.assertions(3);
    try {
      client().encodeFunctionCall("transfer(address,uint256)", [
        { type: "address", value: "not-an-address" },
        { type: "uint256", value: "5" },
      ]);
    } catch (e) {
      expect(e).toBeInstanceOf(UsageError);
      expect((e as CliError).code).toBe("invalid_value");
      expect(exitCodeOf(e as CliError)).toBe(2);
    }
  });

  const WORD = (n: bigint) => n.toString(16).padStart(64, "0");

  it("appends ABI-encoded constructor arguments to the bytecode", () => {
    const abi = [{ type: "constructor", inputs: [{ type: "uint256", name: "x" }] }];
    const data = client().encodeDeploy("0x6080", { source: "abi", abi, values: [7] });

    expect(data).toBe(`0x6080${WORD(7n)}`);
  });

  it("encodes from a constructor signature when there is no ABI", () => {
    const data = client().encodeDeploy("0x6080", {
      source: "signature",
      signature: "constructor(uint256)",
      values: [7],
    });

    expect(data).toBe(`0x6080${WORD(7n)}`);
  });

  it.each(["constructor(uint256)", "(uint256)", "uint256"])(
    "accepts the signature written as %s",
    (signature) => {
      const data = client().encodeDeploy("0x6080", {
        source: "signature",
        signature,
        values: [7],
      });

      expect(data).toBe(`0x6080${WORD(7n)}`);
    },
  );

  it("appends nothing when the constructor takes no arguments", () => {
    expect(client().encodeDeploy("0x6080", { source: "none" })).toBe("0x6080");
  });

  it("accepts bare bytecode without a 0x prefix", () => {
    expect(client().encodeDeploy("6080", { source: "none" })).toBe("0x6080");
  });

  it("rejects constructor arguments that do not match the ABI", () => {
    const abi = [{ type: "constructor", inputs: [{ type: "address", name: "a" }] }];
    expect(() =>
      client().encodeDeploy("0x6080", { source: "abi", abi, values: ["not-an-address"] }),
    ).toThrow(/the ABI/);
  });

  it("reports mismatched constructor arguments as a usage error at exit 2", () => {
    expect.assertions(3);
    const abi = [{ type: "constructor", inputs: [{ type: "address", name: "a" }] }];
    try {
      client().encodeDeploy("0x6080", { source: "abi", abi, values: ["not-an-address"] });
    } catch (e) {
      expect(e).toBeInstanceOf(UsageError);
      expect((e as CliError).code).toBe("invalid_value");
      expect(exitCodeOf(e as CliError)).toBe(2);
    }
  });

  it("encodes from the types given with each value", () => {
    const data = client().encodeDeploy("0x6080", {
      source: "typed-params",
      types: ["uint256"],
      values: [7],
    });

    expect(data).toBe(`0x6080${WORD(7n)}`);
  });

  it.each([
    [
      { source: "signature" as const, signature: "constructor(uint256)", values: [1, 2] },
      "--constructor-signature",
    ],
    [
      { source: "typed-params" as const, types: ["uint256"], values: [1, 2] },
      "--constructor-params",
    ],
  ])("names the input the constructor types came from", (args, flag) => {
    expect.assertions(2);
    try {
      client().encodeDeploy("0x6080", args);
    } catch (e) {
      expect((e as CliError).message).toMatch(
        /^could not encode the constructor arguments against /,
      );
      expect((e as CliError).userMessage.message).toContain(`against ${flag}:`);
    }
  });

  it("derives the CREATE address from sender and nonce", () => {
    const addr = client().contractAddressFor(ADDR, "0");

    expect(addr).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(client().contractAddressFor(ADDR, "1")).not.toBe(addr);
  });

  it("rejects a CREATE nonce that cannot be represented safely", () => {
    expect(() => client().contractAddressFor(ADDR, "9007199254740993")).toThrow();
  });
});

describe("EvmRpcClient.getTransactionByHash", () => {
  const RPC_TX = {
    hash: "0xabc",
    from: "0xe4aad11792f7e74f1b5cbce65f9a1e207c952961",
    to: "0x000000000000000000000000000000000000dead",
    value: "0xde0b6b3a7640000",
    input: "0x",
    nonce: "0x7",
  };
  const fetchTx = () =>
    new EvmRpcClient("https://node.example", undefined, processBroadcastGuard).getTransactionByHash(
      "0xabc",
    );

  it("normalizes the node's transaction and keeps it verbatim", async () => {
    const seen = stubRpc(RPC_TX);
    const tx = await fetchTx();

    expect(seen[0]).toMatchObject({ method: "eth_getTransactionByHash", params: ["0xabc"] });
    expect(tx).toEqual({
      from: "0xe4aAd11792F7E74f1B5cbce65f9a1E207c952961",
      to: "0x000000000000000000000000000000000000dEaD",
      valueWei: "1000000000000000000",
      input: "0x",
      nonce: 7,
      raw: RPC_TX,
    });
  });

  it("omits the recipient of a contract creation", async () => {
    stubRpc({ ...RPC_TX, to: null, input: "0x6080" });
    expect(await fetchTx()).not.toHaveProperty("to");
  });

  it("decodes ERC-20 transfer calldata to its token recipient and amount", async () => {
    const input = `0xa9059cbb${"0".repeat(24)}bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb${5000000n
      .toString(16)
      .padStart(64, "0")}`;
    stubRpc({ ...RPC_TX, value: "0x0", input });

    expect(await fetchTx()).toMatchObject({
      erc20Transfer: {
        to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
        rawAmount: "5000000",
      },
    });
  });

  it.each([
    ["value", { ...RPC_TX, value: undefined }],
    ["from", { ...RPC_TX, from: undefined }],
    ["from", { ...RPC_TX, from: "0x1234" }],
    ["input", { ...RPC_TX, input: undefined }],
    ["nonce", { ...RPC_TX, nonce: "seven" }],
  ])(
    "rejects a transaction with a missing or malformed %s instead of 0 or empty",
    async (_f, raw) => {
      stubRpc(raw);
      await expect(fetchTx()).rejects.toMatchObject({ code: "invalid_node_response" });
    },
  );

  it("returns null when the node has no record of the hash", async () => {
    stubRpc(null);
    expect(
      await new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).getTransactionByHash("0xabc"),
    ).toBeNull();
  });

  it("rejects a response with neither result nor error as invalid_node_response", async () => {
    stubRpc(undefined);
    await expect(
      new EvmRpcClient(
        "https://node.example",
        undefined,
        processBroadcastGuard,
      ).getTransactionByHash("0xabc"),
    ).rejects.toMatchObject({ code: "invalid_node_response" });
  });
});

describe("EvmRpcClient transport failure classification", () => {
  const transportThrowing = (error: unknown): HttpTransport => ({
    requestText: () => Promise.reject(error),
  });

  it("maps a transport timeout to ChainError(timeout)", async () => {
    const client = new EvmRpcClient(
      "http://node.invalid",
      transportThrowing(new HttpTransportError("timeout")),
    );
    await expect(client.getNativeBalance(ADDR)).rejects.toMatchObject({
      code: "timeout",
      message: "eth_getBalance timed out",
    });
  });

  it("keeps every other transport failure an rpc_error", async () => {
    for (const kind of ["network", "http_status", "redirect", "invalid_request"] as const) {
      const client = new EvmRpcClient(
        "http://node.invalid",
        transportThrowing(new HttpTransportError(kind)),
      );
      await expect(client.getNativeBalance(ADDR)).rejects.toMatchObject({ code: "rpc_error" });
    }
  });

  it("keeps a non-transport throw an rpc_error", async () => {
    const client = new EvmRpcClient("http://node.invalid", transportThrowing(new Error("boom")));
    await expect(client.getNativeBalance(ADDR)).rejects.toMatchObject({ code: "rpc_error" });
  });
});

describe("EvmRpcClient node-error classification", () => {
  const client = () => new EvmRpcClient("https://node.example", undefined, processBroadcastGuard);

  function stubError(message: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        text: async () => JSON.stringify({ id: 1, error: { code: -32000, message } }),
      })),
    );
  }

  it("estimateGas reports a funding failure as insufficient_balance, not rpc_error", async () => {
    stubError("insufficient funds for gas * price + value: balance 0");

    await expect(client().estimateGas({ value: "0x1" })).rejects.toMatchObject({
      code: "insufficient_balance",
      details: { nodeMessage: "insufficient funds for gas * price + value: balance 0" },
    });
  });

  it("estimateGas reports a revert as execution_reverted", async () => {
    stubError("execution reverted: ERC20: transfer amount exceeds balance");

    await expect(client().estimateGas({ value: "0x1" })).rejects.toMatchObject({
      code: "execution_reverted",
    });
  });

  it("sendRawTransaction reports a stale nonce as nonce_too_low", async () => {
    stubError("nonce too low");

    await expect(client().sendRawTransaction("0x02f8b1", NO_CHECK)).rejects.toMatchObject({
      code: "nonce_too_low",
    });
  });

  it("call reports a revert as execution_reverted", async () => {
    stubError("execution reverted");

    await expect(client().call(ADDR, "0x")).rejects.toMatchObject({ code: "execution_reverted" });
  });

  it("call folds the node's revert reason into error.message", async () => {
    stubError("execution reverted: ERC20: transfer amount exceeds balance");

    await expect(client().call(ADDR, "0x")).rejects.toMatchObject({
      code: "execution_reverted",
      message: expect.stringContaining("ERC20: transfer amount exceeds balance"),
      details: { nodeMessage: "execution reverted: ERC20: transfer amount exceeds balance" },
    });
  });

  it("leaves eth_getBalance an rpc_error even when the text reads like a verdict", async () => {
    stubError("insufficient funds for gas * price + value");

    await expect(client().getNativeBalance(ADDR)).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("leaves eth_getTransactionCount an rpc_error even when the text reads like a verdict", async () => {
    stubError("nonce too low");

    await expect(client().getTransactionCount(ADDR)).rejects.toMatchObject({ code: "rpc_error" });
  });

  it("splits `out of gas` between a simulation and a submission", async () => {
    stubError("out of gas");
    await expect(client().estimateGas({ value: "0x1" })).rejects.toMatchObject({
      code: "execution_reverted",
    });

    stubError("out of gas");
    await expect(client().sendRawTransaction("0x02f8b1", NO_CHECK)).rejects.toMatchObject({
      code: "gas_too_low",
    });
  });

  it("keeps the node's own words in the message for every classified rejection, not just reverts", async () => {
    stubError("insufficient funds for gas * price + value: have 1 want 1000");

    await expect(client().estimateGas({ value: "0x1" })).rejects.toMatchObject({
      code: "insufficient_balance",
      message: expect.stringContaining("have 1 want 1000"),
    });
  });

  it("still carries the node's words in details for machine readers", async () => {
    stubError("insufficient funds for gas * price + value");

    await expect(client().estimateGas({ value: "0x1" })).rejects.toMatchObject({
      details: { nodeMessage: expect.stringContaining("insufficient funds") },
    });
  });
});
