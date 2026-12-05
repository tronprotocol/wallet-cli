import type { NetworkDescriptor } from "../../../domain/types/index.js";
import { WalletError } from "../../../domain/errors/index.js";
import { PQ_SCHEME_SPECS, type PqSchemeName } from "../../../domain/pq/index.js";
import type { TronGateway } from "../../ports/chain/tron/tron-gateway.js";

// Nodes reject a PQ witness unless the scheme's chain parameter is 1, so signing stops before that.
export async function assertPqSchemeEnabled(
  gateway: Pick<TronGateway, "getChainParameters">,
  network: NetworkDescriptor,
  scheme: PqSchemeName,
): Promise<void> {
  const { chainParameter } = PQ_SCHEME_SPECS[scheme];
  const value = (await gateway.getChainParameters()).find((p) => p.key === chainParameter)?.value;
  if (value === 1) return;
  throw new WalletError(
    "pq_unsupported",
    `${network.id} does not accept ${scheme} signatures: chain parameter ${chainParameter} is ${value ?? "absent"}`,
    { network: network.id, scheme, chainParameter, value: value ?? null },
  );
}
