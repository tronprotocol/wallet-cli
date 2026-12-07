import type { ValuePath } from "./mask.js";

// The protocol fields of a signed transaction: TRON's, and EVM's `{ raw, hash }`. Other members of
// a TRON transaction passed in as JSON are not part of the signed artifact.
const SIGNED: readonly ValuePath[] = [
  ["signed", "raw_data"],
  ["signed", "raw_data_hex"],
  ["signed", "signature"],
  ["signed", "txID"],
  ["signed", "raw"],
  ["signed", "hash"],
];

// The paths under `data` of the artifact the user asked for on stdout from a core command, by
// command and mode. Credential masking leaves these as they are; every other string is masked.
export function artifactPaths(command: string, data: unknown): readonly ValuePath[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const mode = (data as { mode?: unknown }).mode;
  if (mode === "build-only") return [["hex"], ["tx"]];
  if (mode === "sign-only") return [["hex"], ...SIGNED];
  switch (command) {
    case "tx.sign":
      return [["hex"], ...SIGNED];
    case "tx.multisig":
      return [["hex"]];
    case "message.sign":
    case "typed-data.sign":
      return [["signature"], ["digest"]];
    case "address.generate":
      return [["privateKey"]];
    default:
      return [];
  }
}
