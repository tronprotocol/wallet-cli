import type { NetworkDescriptor } from "../../../../domain/types/index.js";
import { structuredText } from "./structured.js";
import { ok } from "./layout.js";
import { WalletFormatters } from "./wallet.js";
import { AccountFormatters } from "./account.js";
import { AssetFormatters } from "./asset.js";
import { ExchangeFormatters } from "./exchange.js";
import { CoreTxFormatters } from "./tx.js";
import { StakeFormatters } from "./stake.js";
import { VoteFormatters } from "./vote.js";
import { RewardFormatters } from "./reward.js";
import { ChainFormatters } from "./chain.js";
import { MiscFormatters } from "./misc.js";
import { GovernanceFormatters } from "./governance.js";
import { PermissionFormatters } from "./permission.js";
import { MultisigFormatters } from "./multisig.js";
import { ContactFormatters } from "./contact.js";
import { EncodingFormatters } from "./encoding.js";

export { FAMILY_RENDER, renderFamily } from "./family.js";
export { renderErrorDetails } from "./error-details.js";

export const TextFormatters = {
  ...WalletFormatters,
  ...AccountFormatters,
  ...AssetFormatters,
  ...ExchangeFormatters,
  ...CoreTxFormatters,
  ...StakeFormatters,
  ...VoteFormatters,
  ...RewardFormatters,
  ...ChainFormatters,
  ...MiscFormatters,
  ...GovernanceFormatters,
  ...PermissionFormatters,
  ...MultisigFormatters,
  ...ContactFormatters,
  ...EncodingFormatters,
};

export function renderGenericText(
  command: string,
  net: NetworkDescriptor | undefined,
  data: unknown,
): string {
  const lines: string[] = [`${ok()} ${command}`];
  if (net) lines.push(`  network: ${net.id}`);
  if (data !== undefined && data !== null) lines.push(structuredText(data, "  "));
  return lines.join("\n");
}
