import { ChainError } from "../../../domain/errors/index.js";
import type { TronTransactionArtifact } from "../../../domain/types/index.js";

export function transactionContract(transaction: TronTransactionArtifact) {
  const contracts = transaction.raw_data?.contract;
  if (!Array.isArray(contracts) || contracts.length !== 1) {
    throw new ChainError("invalid_transaction", "transaction must contain exactly one contract");
  }
  return contracts[0]!;
}

export function expirationOf(transaction: TronTransactionArtifact): number {
  const expiration = transaction.raw_data.expiration;
  if (!Number.isSafeInteger(expiration) || expiration! <= 0) {
    throw new ChainError("invalid_transaction", "transaction expiration is missing or imprecise");
  }
  return expiration!;
}

export function assertNotExpired(transaction: TronTransactionArtifact, now: number): void {
  const expiration = expirationOf(transaction);
  if (expiration <= now) {
    throw new ChainError(
      "tx_expired",
      `transaction expired at ${new Date(expiration).toISOString()}; rebuild and sign it again`,
    );
  }
}

// An approval is an ECDSA signature or a post-quantum witness; both count toward the permission weight.
export function approvalCount(transaction: TronTransactionArtifact): number {
  return (transaction.signature?.length ?? 0) + (transaction.pq_auth_sig?.length ?? 0);
}
