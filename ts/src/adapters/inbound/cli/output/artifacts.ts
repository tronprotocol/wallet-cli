import type { ChainFamily } from "../../../../domain/types/index.js";
import type { ValuePath } from "./mask.js";

type ArtifactMode = "build-only" | "sign-only";

// The protocol fields of a transaction artifact, by family and mode. Other members of a TRON
// transaction, `raw_data` included, can carry annotations of a caller's JSON and are masked.
const TRANSACTION: Record<ChainFamily, Record<ArtifactMode, readonly ValuePath[]>> = {
  tron: {
    "build-only": [["hex"], ["tx", "txID"], ["tx", "raw_data_hex"]],
    "sign-only": [["hex"], ["signed", "txID"], ["signed", "raw_data_hex"], ["signed", "signature"]],
  },
  evm: {
    "build-only": [["hex"], ["tx"]],
    "sign-only": [["hex"], ["signed", "raw"], ["signed", "hash"]],
  },
};

// The core commands that take --build-only and --sign-only.
const TRANSACTION_MODE_COMMANDS: ReadonlySet<string> = new Set([
  "account.activate",
  "account.set",
  "asset.issue",
  "asset.participate",
  "asset.unfreeze",
  "asset.update",
  "contract.clear-abi",
  "contract.deploy",
  "contract.send",
  "contract.set-origin-energy-limit",
  "contract.set-user-resource-percent",
  "exchange.create",
  "exchange.inject",
  "exchange.trade",
  "exchange.withdraw",
  "permission.update",
  "proposal.approve",
  "proposal.create",
  "proposal.delete",
  "reward.withdraw",
  "stake.cancel-unfreeze",
  "stake.delegate",
  "stake.freeze",
  "stake.undelegate",
  "stake.unfreeze",
  "stake.withdraw",
  "tx.send",
  "vote.cast",
  "witness.create",
  "witness.set-brokerage",
  "witness.update",
]);

function modeOf(data: unknown): ArtifactMode | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const mode = (data as { mode?: unknown }).mode;
  return mode === "build-only" || mode === "sign-only" ? mode : undefined;
}

// The paths under `data` of the artifact a core command writes on request, by command, mode and
// family. Credential masking leaves these as they are; every other string is masked.
export function artifactPaths(
  command: string,
  family: ChainFamily | undefined,
  data: unknown,
): readonly ValuePath[] {
  if (TRANSACTION_MODE_COMMANDS.has(command)) {
    const mode = modeOf(data);
    return family === undefined || mode === undefined ? [] : TRANSACTION[family][mode];
  }
  switch (command) {
    case "tx.sign":
      return family === undefined ? [] : TRANSACTION[family]["sign-only"];
    case "tx.multisig":
      return family === "tron" ? [["hex"]] : [];
    case "message.sign":
    case "typed-data.sign":
      return [["signature"], ["digest"]];
    case "address.generate":
      return [["privateKey"]];
    default:
      return [];
  }
}

// The bare transaction hex a core command writes when stdout is not a terminal.
export function artifactHex(
  command: string,
  family: ChainFamily | undefined,
  data: unknown,
): string | undefined {
  if (modeOf(data) === undefined) return undefined;
  if (!artifactPaths(command, family, data).some((p) => p.length === 1 && p[0] === "hex")) {
    return undefined;
  }
  const hex = (data as { hex?: unknown }).hex;
  return typeof hex === "string" && hex !== "" ? hex : undefined;
}
