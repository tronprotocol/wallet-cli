import type { PqSignStrategy, TronTransactionArtifact } from "../../../../domain/types/index.js";
import { ChainError } from "../../../../domain/errors/index.js";
import {
  pqAddress,
  pqAuthSigJson,
  pqWitness,
  pqWitnessSigner,
} from "../../../../domain/pq/index.js";
import { assertTronTxIntegrity } from "./tx-integrity.js";

export const tronPqSignStrategy: PqSignStrategy = {
  async sign(key, tx) {
    // The witness signs raw_data_hex, so raw_data must be what it encodes before the user's key touches it.
    assertTronTxIntegrity(tx);
    const witness = pqWitness(key, tx.raw_data_hex, tx.txID);
    // A witness the node would credit to another address must never leave this process.
    if (
      pqWitnessSigner(witness, tx.raw_data_hex, tx.txID) !== pqAddress(key.scheme, key.publicKey)
    ) {
      throw new ChainError("signing_rejected", `${key.scheme} signature did not verify; not used`);
    }
    const signed: TronTransactionArtifact = structuredClone(tx);
    signed.pq_auth_sig = [...(tx.pq_auth_sig ?? []), pqAuthSigJson(witness)];
    return signed;
  },
};
