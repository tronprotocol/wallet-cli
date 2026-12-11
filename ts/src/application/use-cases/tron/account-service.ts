import { endedByDeadline, requestDispatchCheck } from "../../services/command-deadline.js";
import { systemWallClock, type WallClock } from "../../contracts/wall-clock.js";
import type { EffectiveTokenEntry, NetworkDescriptor } from "../../../domain/types/index.js";
import { ChainError, errorMessage, UsageError } from "../../../domain/errors/index.js";
import { accountText } from "../../../domain/account/index.js";
import { FAMILIES } from "../../../domain/family/index.js";
import { TronAddress } from "../../../domain/address/index.js";
import type { AccountScope, TransactionScope } from "../../contracts/execution-scope.js";
import type { ChainGatewayProvider } from "../../ports/chain/gateway-provider.js";
import type { TronGateway } from "../../ports/chain/tron/tron-gateway.js";
import type {
  TronHistoryQuery,
  TronHistoryReader,
} from "../../ports/chain/tron/tron-history-reader.js";
import type { PriceProvider } from "../../ports/price-provider.js";
import {
  holding,
  portfolioTotal,
  unavailableHolding,
  unavailableReason,
} from "../portfolio-holdings.js";
import type { TokenRepository } from "../../ports/token-repository.js";
import type { TxPipeline } from "../../services/pipeline/index.js";
import {
  outcomeData,
  transactionMode,
  transactionRequiresSigner,
  type TransactionModeInput,
} from "../../services/transaction-mode.js";
import { tronConfirmation } from "../../services/tron/tron-confirmation.js";
import { warnOnPostCheck } from "../../services/post-check.js";
import { tronTransactionHooks } from "./multisig-authorization.js";

const ADDRESS = new TronAddress();

export class TronAccountService {
  constructor(
    private readonly gateways: ChainGatewayProvider,
    private readonly history: TronHistoryReader,
    private readonly tokens: TokenRepository,
    private readonly prices: PriceProvider,
    private readonly pipeline: TxPipeline,
    private readonly now: WallClock = systemWallClock,
  ) {}

  async activate(
    scope: TransactionScope,
    network: NetworkDescriptor,
    input: TransactionModeInput & { address: string },
  ) {
    if (!ADDRESS.validate(input.address)) {
      throw new UsageError("invalid_value", errorMessage`--address must be a valid TRON address`);
    }
    // Ledger cannot sign AccountCreateContract; reject before RPC.
    if (transactionRequiresSigner(input)) {
      this.pipeline.assertCanSign(scope.activeAccount, "tron", { requireSoftware: true });
    }
    const mode = transactionMode(input);
    const gateway = this.gateways.get(network, "tron", requestDispatchCheck(scope.deadline));
    const existing = await gateway.getAccountState(input.address);
    if (existing.address !== undefined) {
      throw new ChainError(
        "account_already_active",
        `TRON account is already active: ${input.address}`,
      );
    }
    const payer = scope.resolveAddress("tron");
    const [fee, balanceSun] = await Promise.all([
      accountCreateFee(gateway),
      gateway.getNativeBalance(payer),
    ]);
    if (
      (mode.mode === "dry-run" || mode.mode === "broadcast") &&
      BigInt(balanceSun) < BigInt(fee.minimumFeeSun)
    ) {
      throw new ChainError(
        "insufficient_balance",
        "payer balance is below the account creation fees",
        { balance: balanceSun, required: fee.minimumFeeSun },
      );
    }
    const outcome = await this.pipeline.runTron({
      ctx: scope,
      net: network,
      account: scope.activeAccount,
      broadcaster: gateway,
      ...mode,
      ...tronTransactionHooks(gateway, this.now),
      preflight: null,
      confirm: tronConfirmation(gateway, scope),
      build: (owner) => gateway.buildAccountCreate(owner, input.address),
      estimate: async () => ({ ...fee, balanceSun }),
    });
    if (outcome.stage === "confirmed" && !outcome.failed) {
      await warnOnPostCheck(scope, "account_activate_postcheck", async () => {
        const activated = await gateway.getAccountState(input.address);
        return activated.address !== undefined
          ? undefined
          : "confirmed account activation is not visible from the selected node";
      });
    }
    return {
      kind: "account-activate" as const,
      ...outcomeData(outcome),
      address: input.address,
      payer,
    };
  }

  async setOnChain(
    scope: TransactionScope,
    network: NetworkDescriptor,
    input: TransactionModeInput & { name?: string; id?: string },
  ) {
    if ((input.name === undefined) === (input.id === undefined)) {
      throw new UsageError("invalid_option", errorMessage`provide exactly one of --name or --id`);
    }
    const field = input.name !== undefined ? ("name" as const) : ("id" as const);
    // Ledger supports AccountUpdateContract (name), but not SetAccountIdContract (id).
    if (transactionRequiresSigner(input)) {
      this.pipeline.assertCanSign(scope.activeAccount, "tron", { requireSoftware: field === "id" });
    }
    const value = accountText(field, input.name ?? input.id!);
    const address = scope.resolveAddress("tron");
    const gateway = this.gateways.get(network, "tron", requestDispatchCheck(scope.deadline));
    const account = await gateway.getAccountState(address);
    if (account.address === undefined) {
      throw new ChainError("not_found", `TRON account is not activated: ${address}`);
    }
    if (account[field] !== undefined) {
      throw new ChainError(
        field === "name" ? "name_already_set" : "id_already_set",
        `on-chain account ${field} is already set`,
      );
    }
    if (field === "id") {
      const taken = await gateway.getAccountStateById(value);
      if (taken.address !== undefined) {
        throw new ChainError("id_taken", `account id is already in use: ${value}`);
      }
    }
    const outcome = await this.pipeline.runTron({
      ctx: scope,
      net: network,
      account: scope.activeAccount,
      broadcaster: gateway,
      ...transactionMode(input),
      ...tronTransactionHooks(gateway, this.now),
      preflight: null,
      confirm: tronConfirmation(gateway, scope),
      build: (owner) =>
        field === "name"
          ? gateway.buildAccountUpdate(owner, value)
          : gateway.buildSetAccountId(owner, value),
      estimate: async () => ({
        feeModel: "tron-resource",
        note: "account metadata update consumes bandwidth",
      }),
    });
    if (outcome.stage === "confirmed" && !outcome.failed) {
      await warnOnPostCheck(scope, "account_set_postcheck", async () => {
        const updated = await gateway.getAccountState(address);
        return updated[field] === value
          ? undefined
          : `confirmed account ${field} does not match the submitted value`;
      });
    }
    return {
      kind: "account-set" as const,
      ...outcomeData(outcome),
      field,
      value,
      address,
    };
  }

  async info(scope: AccountScope, network: NetworkDescriptor) {
    const address = scope.resolveAddress("tron");
    const gateway = this.gateways.get(network, "tron", requestDispatchCheck(scope.deadline));
    const [account, resources, permissions] = await Promise.all([
      gateway.getAccountState(address),
      gateway.getAccountResources(address),
      gateway.getAccountPermissions(address).catch((error: unknown) => {
        // An account that is not activated has no permissions.
        if (error instanceof ChainError && error.code === "not_found") return null;
        throw error;
      }),
    ]);
    return {
      address,
      account: account.raw,
      resources: { bandwidth: resources.bandwidth, energy: resources.energy },
      balanceSun: account.balanceSun,
      staked: account.stake,
      createdAt: account.createdAt ?? null,
      permissions: permissions && {
        ownerThreshold: permissions.owner.threshold,
        ownerKeys: permissions.owner.keys.length,
        activeGroups: permissions.actives.length,
      },
    };
  }

  async historyFor(
    scope: AccountScope,
    network: NetworkDescriptor,
    query: TronHistoryQuery,
    warn: (message: string) => void,
  ) {
    const { scanLimitReachedAt, ...result } = await this.history.get(
      network,
      scope.resolveAddress("tron"),
      query,
      requestDispatchCheck(scope.deadline),
    );
    if (scanLimitReachedAt !== undefined) {
      warn(`Only the most recent ${scanLimitReachedAt} transactions were scanned.`);
    }
    return result;
  }

  async portfolio(scope: AccountScope, network: NetworkDescriptor) {
    const address = scope.resolveAddress("tron");
    const gateway = this.gateways.get(network, "tron", requestDispatchCheck(scope.deadline));
    const tokens = this.tokens.effective(network.id, scope.activeAccount);
    const [nativeRaw, tokenBalances] = await Promise.all([
      gateway.getNativeBalance(address),
      // An unreadable token must not fail the whole portfolio.
      Promise.all(
        tokens.map((token) =>
          (token.kind === "trc10"
            ? gateway.getTrc10Balance(token.id, address)
            : gateway.getTrc20Balance(token.id, address)
          )
            .then((raw) => ({ raw }) as const)
            .catch((error: unknown) => {
              if (endedByDeadline(error, scope.deadline)) throw error;
              return { unavailable: true, reason: unavailableReason(error) } as const;
            }),
        ),
      ),
    ]);

    let priceUnavailable = false;
    let nativePrice: number | null = null;
    let tokenPrices = new Map<string, number | null>();
    try {
      [nativePrice, tokenPrices] = await Promise.all([
        this.prices.nativeUsd(network.id, requestDispatchCheck(scope.deadline)),
        this.prices.tokenUsd(
          network.id,
          tokens.filter((token) => token.kind === "trc20").map((token) => token.id),
          requestDispatchCheck(scope.deadline),
        ),
      ]);
    } catch (error) {
      if (endedByDeadline(error, scope.deadline)) throw error;
      // Price-provider errors may contain keyed URLs.
      priceUnavailable = true;
    }

    const nativeMeta = FAMILIES.tron;
    const holdings: Array<Record<string, unknown>> = [
      holding("native", network.nativeSymbol, nativeMeta.nativeDecimals, nativeRaw, nativePrice),
      ...tokens.map((token: EffectiveTokenEntry, index) => {
        const result = tokenBalances[index]!;
        const extra = { id: token.id, name: token.name, source: token.source };
        if ("unavailable" in result) {
          return unavailableHolding(token.kind, token.symbol, token.decimals, result.reason, extra);
        }
        return holding(
          token.kind,
          token.symbol,
          token.decimals,
          result.raw,
          token.kind === "trc20" ? (tokenPrices.get(token.id) ?? null) : null,
          extra,
        );
      }),
    ];
    return {
      network: network.id,
      account: scope.activeAccount,
      address,
      priceSource: this.prices.source,
      ...(priceUnavailable ? { priceUnavailable: true, priceReason: "price_provider_error" } : {}),
      holdings,
      totalValueUsd: portfolioTotal(holdings),
    };
  }
}

async function accountCreateFee(gateway: TronGateway) {
  const parameters = await gateway.getChainParameters();
  const find = (key: string): bigint => {
    const value = parameters.find((entry) => entry.key === key)?.value;
    if (!Number.isSafeInteger(value) || Number(value) < 0) {
      throw new ChainError("provider_error", `chain parameter is unavailable: ${key}`);
    }
    return BigInt(value!);
  };
  const createAccountFeeSun = find("getCreateAccountFee");
  const systemContractFeeSun = find("getCreateNewAccountFeeInSystemContract");
  return {
    feeModel: "tron-resource" as const,
    createAccountFeeSun: createAccountFeeSun.toString(),
    systemContractFeeSun: systemContractFeeSun.toString(),
    minimumFeeSun: (createAccountFeeSun + systemContractFeeSun).toString(),
  };
}
