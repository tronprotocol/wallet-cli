import type {
  PqSignStrategy,
  SignedTx,
  Signer,
  TronTransactionArtifact,
  TypedDataSignature,
  UnsignedTx,
} from "../../../domain/types/index.js";
import type { PqKeyPair, PqSchemeName } from "../../../domain/pq/index.js";
import { WalletError } from "../../../domain/errors/index.js";

const unsupported = (scheme: PqSchemeName, what: string) =>
  new WalletError(
    "pq_unsupported",
    `a ${scheme} account signs TRON transactions only; it cannot sign ${what}`,
  );

// Signs TRON transactions with a post-quantum key; the key is loaded per signature and wiped after.
export class PqSigner implements Signer {
  readonly kind = "software" as const;

  constructor(
    readonly scheme: PqSchemeName,
    private readonly loadKey: () => PqKeyPair,
    public readonly address: string,
    private readonly strategy: PqSignStrategy,
  ) {}

  /** Validate local key access without signing or broadcasting. */
  prepare(): void {
    this.loadKey().secretKey.fill(0);
  }

  async sign(tx: UnsignedTx): Promise<SignedTx> {
    if (!isTronTransaction(tx)) throw unsupported(this.scheme, "an EVM transaction");
    const key = this.loadKey();
    try {
      return await this.strategy.sign(key, tx);
    } finally {
      key.secretKey.fill(0);
    }
  }

  async signMessage(): Promise<string> {
    throw unsupported(this.scheme, "messages");
  }

  async signTypedData(): Promise<TypedDataSignature> {
    throw unsupported(this.scheme, "typed data");
  }
}

function isTronTransaction(tx: UnsignedTx): tx is TronTransactionArtifact {
  return "raw_data_hex" in tx && typeof tx.raw_data_hex === "string";
}
