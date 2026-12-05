import { keccak_256 } from "@noble/hashes/sha3.js";
import { tronAddressFromHash20 } from "../address/index.js";
import { ExecutionError } from "../errors/index.js";
import type { Bytes } from "../types/tx.js";
import { PQ_SCHEME_SPECS, type PqSchemeName } from "./schemes.js";

/** TRON address of a PQ public key: 0x41 ‖ Keccak-256(publicKey)[12..32], as nodes derive it. */
export function pqAddress(scheme: PqSchemeName, publicKey: Bytes): string {
  const { publicKeyLength } = PQ_SCHEME_SPECS[scheme];
  if (publicKey.length !== publicKeyLength) {
    throw new ExecutionError(
      "invalid_private_key",
      `a ${scheme} public key is ${publicKeyLength} bytes, got ${publicKey.length}`,
    );
  }
  return tronAddressFromHash20(keccak_256(publicKey).slice(-20));
}
