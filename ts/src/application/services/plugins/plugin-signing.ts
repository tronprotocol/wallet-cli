import type {
  AccountSelector,
  ChainFamily,
  NetworkDescriptor,
} from "../../../domain/types/index.js";
import type {
  EvmUnsignedTx,
  SignedTxOf,
  TypedDataSignature,
  UnsignedTx,
} from "../../../domain/types/index.js";
import { UsageError } from "../../../domain/errors/index.js";
import { normalizeTypedData } from "../../../domain/typed-data/index.js";
import { assertSigningAllowed } from "../broadcast-guard.js";
import type { TransactionScope } from "../../contracts/execution-scope.js";
import type { SignerResolver } from "../signer/index.js";
import type {
  MessagePayload,
  SigningService,
  TransactionPayload,
  TypedDataSignPayload,
} from "../signing/signing-service.js";

export interface PluginSignRequest<P> {
  readonly network: NetworkDescriptor;
  readonly family: ChainFamily;
  readonly payload: P;
}

// Signs for plugin code: the signer is resolved here, never handed out, and every payload passes the
// signing entry as origin "service", so its chain identity checks apply.
export class PluginSigning {
  constructor(
    private readonly signers: Pick<SignerResolver, "assertCanSign" | "prepare" | "resolve">,
    private readonly signing: Pick<SigningService, "sign">,
  ) {}

  assertCanSign(account: AccountSelector, family: ChainFamily): void {
    this.signers.assertCanSign(account, family);
  }

  // Unlocks a software signer before the command's network work starts.
  prepare(account: AccountSelector, family: ChainFamily): void {
    this.signers.prepare(account, family);
  }

  signerAddress(account: AccountSelector, family: ChainFamily): string {
    return this.signers.resolve(account, family).address;
  }

  sign<T extends UnsignedTx>(
    scope: TransactionScope,
    request: PluginSignRequest<TransactionPayload<T>>,
  ): Promise<SignedTxOf<T>>;
  sign(scope: TransactionScope, request: PluginSignRequest<MessagePayload>): Promise<string>;
  sign(
    scope: TransactionScope,
    request: PluginSignRequest<TypedDataSignPayload>,
  ): Promise<TypedDataSignature>;
  async sign(
    scope: TransactionScope,
    request: PluginSignRequest<TransactionPayload | MessagePayload | TypedDataSignPayload>,
  ): Promise<SignedTxOf<UnsignedTx> | string | TypedDataSignature> {
    assertSigningAllowed();
    // Every later step reads this copy, so a plugin that changes its object while the node check is
    // awaited cannot get a body signed that was not checked.
    const snapshot = payloadSnapshot(request.payload, request.family);
    if (request.family !== request.network.family) {
      throw new UsageError(
        "family_mismatch",
        `a ${request.family} signature was requested for ${request.network.id}, a ${request.network.family} network`,
      );
    }
    // The signers report primaryType as given; normalizing refuses a root the digest does not use.
    const payload =
      snapshot.kind === "typed-data"
        ? { kind: "typed-data" as const, typedData: normalizeTypedData(snapshot.typedData) }
        : snapshot;
    this.signers.assertCanSign(scope.activeAccount, request.family);
    const signRequest = {
      network: request.network,
      origin: "service" as const,
      signer: this.signers.resolve(scope.activeAccount, request.family),
    };
    switch (payload.kind) {
      case "transaction":
        return this.signing.sign(scope, { ...signRequest, payload });
      case "message":
        return this.signing.sign(scope, { ...signRequest, payload });
      case "typed-data":
        return this.signing.sign(scope, { ...signRequest, payload });
    }
  }
}

const EVM_TX_FIELDS = [
  "type",
  "to",
  "data",
  "value",
  "nonce",
  "gasLimit",
  "gasPrice",
  "maxPriorityFeePerGas",
  "maxFeePerGas",
  "chainId",
  "accessList",
  "sig",
] as const satisfies readonly (keyof EvmUnsignedTx)[];

// An ethers Transaction holds its fields behind getters, which structuredClone does not copy.
function evmTxFields(tx: EvmUnsignedTx): EvmUnsignedTx {
  const fields: Record<string, unknown> = {};
  for (const field of EVM_TX_FIELDS) {
    const value = tx[field];
    if (value !== undefined) fields[field] = value;
  }
  return fields as EvmUnsignedTx;
}

function payloadSnapshot<P extends TransactionPayload | MessagePayload | TypedDataSignPayload>(
  payload: P,
  family: ChainFamily,
): P {
  try {
    if (family === "evm" && payload.kind === "transaction") {
      const transaction = evmTxFields(payload.transaction as EvmUnsignedTx);
      return structuredClone({ kind: "transaction", transaction }) as P;
    }
    return structuredClone(payload);
  } catch {
    throw new UsageError("invalid_value", "a sign request payload must hold only plain data");
  }
}
