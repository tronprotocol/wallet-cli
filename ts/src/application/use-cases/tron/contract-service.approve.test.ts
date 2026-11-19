import { describe, expect, it, vi } from "vitest";
import type { NetworkDescriptor } from "../../../domain/types/index.js";
import type { TransactionScope } from "../../contracts/execution-scope.js";
import type { ChainGatewayProvider } from "../../ports/chain/gateway-provider.js";
import type { TronGateway } from "../../ports/chain/tron/tron-gateway.js";
import type { TxPipeline, TronTxPipelineParams } from "../../services/pipeline/index.js";
import { TronContractService } from "./contract-service.js";
import { sunAmount } from "../../../domain/amounts/index.js";
import { CommandDeadline } from "../../services/command-deadline.js";

const NETWORK = {
  id: "tron:3448148188",
  family: "tron",
  nativeSymbol: "TRX",
  chainId: "nile",
  capabilities: [],
} as NetworkDescriptor;
const OWNER = "TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7";
const OPERATOR = "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb";
const CONTRACT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const scope = {
  activeAccount: "wlt_test.0",
  resolveAddress: () => OWNER,
  deadline: new CommandDeadline(0),
  wait: false,

  emit: vi.fn(),
  warn: vi.fn(),
} as TransactionScope;

describe("TronContractService.send — approve", () => {
  it("adds no allowance rows for an ERC-721 approval, without querying TRC-20 metadata", async () => {
    const getTokenInfo = vi.fn(async () => ({ decimals: 6, symbol: "USDT" }));
    const gateway = {
      getTokenInfo,
      triggerSmartContract: vi.fn(async () => ({ txID: "plan" })),
      estimateResources: vi.fn(async () => ({ feeModel: "tron-resource", energy: 1 })),
    } as unknown as TronGateway;
    const pipeline = {
      runTron: vi.fn(async (params: TronTxPipelineParams) => ({
        stage: "plan" as const,
        tx: await params.build(OWNER),
        fee: {},
      })),
    } as unknown as TxPipeline;
    const service = new TronContractService(
      { get: () => gateway } as unknown as ChainGatewayProvider,
      pipeline,
    );

    const out = await service.send(scope, NETWORK, {
      contract: CONTRACT,
      method: "approve(address,uint256)",
      parameters: [
        { type: "address", value: OPERATOR },
        { type: "uint256", value: "42" },
      ],
      callValueSun: sunAmount("0"),
      feeLimit: sunAmount("100000000"),
      dryRun: true,
      approvalKind: "erc721",
    });
    expect(out).not.toHaveProperty("spender");
    expect(out).not.toHaveProperty("allowance");
    expect(getTokenInfo).not.toHaveBeenCalled();
  });
});
