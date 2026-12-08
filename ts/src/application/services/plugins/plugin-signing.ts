import type {
  AccountSelector,
  ChainFamily,
  NetworkDescriptor,
} from "../../../domain/types/index.js";
import type { SignedTxOf, TypedDataSignature, UnsignedTx } from "../../../domain/types/index.js";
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

// The settable fields of an ethers 6 Transaction that make up the signed body and its blob sidecar.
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
  "maxFeePerBlobGas",
  "blobVersionedHashes",
  "blobs",
];
// Computes blob commitments only; the blobs field already returns them.
const EVM_TX_TOOLING = new Set(["kzg"]);

// An instance such as an ethers Transaction holds its fields behind getters, which structuredClone
// does not copy. Own fields are copied as data; a set accessor outside the list is refused, so the
// signed body never loses a protocol field.
function evmInstanceFields(tx: object): object {
  const source = tx as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const name of Object.keys(tx)) {
    if (!EVM_TX_FIELDS.includes(name) && !EVM_TX_TOOLING.has(name)) fields[name] = source[name];
  }
  for (const field of EVM_TX_FIELDS) {
    const value = source[field];
    if (value !== undefined) fields[field] = value;
  }
  for (const name of prototypeSetters(tx)) {
    if (EVM_TX_FIELDS.includes(name) || EVM_TX_TOOLING.has(name)) continue;
    if (source[name] != null) {
      throw new UsageError(
        "invalid_value",
        `an EVM sign request transaction sets ${name}, which cannot be signed from this object; pass a plain object`,
      );
    }
  }
  return fields;
}

// The prototype chain's accessors that have a setter.
function prototypeSetters(tx: object): Set<string> {
  const names = new Set<string>();
  for (let proto = Object.getPrototypeOf(tx); proto && proto !== Object.prototype;) {
    for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(proto))) {
      if (d.set) names.add(name);
    }
    proto = Object.getPrototypeOf(proto);
  }
  return names;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function payloadSnapshot<P extends TransactionPayload | MessagePayload | TypedDataSignPayload>(
  payload: P,
  family: ChainFamily,
): P {
  try {
    const tx = payload.kind === "transaction" ? (payload.transaction as unknown) : undefined;
    if (family === "evm" && typeof tx === "object" && tx !== null && !isPlainObject(tx)) {
      return structuredClone({ kind: "transaction", transaction: evmInstanceFields(tx) }) as P;
    }
    return structuredClone(payload);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError("invalid_value", "a sign request payload must hold only plain data");
  }
}
