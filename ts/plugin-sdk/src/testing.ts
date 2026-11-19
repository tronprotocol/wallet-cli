// Publishes the real plugin SDK in a test process, and the core pieces that plugin tests construct.
// Import it first, from a test setup file, before any module that imports a plugin-sdk entry.
// It inlines its own copy of the core, including its own dry-run guard state, so it must never run
// inside wallet-cli: there the host has published its SDK object, and this module refuses to load.
import { PLUGIN_SDK_GLOBAL, publishPluginSdk } from "../../src/bootstrap/plugins/sdk-object.js";
import type { CommandRegistry } from "../../src/adapters/inbound/cli/registry/index.js";
import { addPluginCommand } from "../../src/bootstrap/plugins/host.js";
import type { Command } from "../../src/plugin-sdk/command.js";

// Set by this module; a test process may evaluate it more than once.
const TESTING_PROCESS = Symbol.for("wallet-cli.plugin-sdk.testing");
const scope = globalThis as Record<symbol, unknown>;
if (Object.hasOwn(scope, PLUGIN_SDK_GLOBAL) && scope[TESTING_PROCESS] !== true) {
  throw new Error(
    "@tron-walletcli/plugin-sdk/testing is for plugin tests only and cannot run inside wallet-cli; remove it from the plugin bundle",
  );
}
scope[TESTING_PROCESS] = true;
publishPluginSdk();

export { CommandDeadline } from "../../src/application/services/command-deadline.js";
export {
  TxPipeline,
  type TronTxPipelineParams,
} from "../../src/application/services/pipeline/index.js";
export { SigningService as CoreSigningService } from "../../src/application/services/signing/signing-service.js";
export { PluginSigning as HostSigning } from "../../src/application/services/plugins/plugin-signing.js";
export { TronContractCalls } from "../../src/application/services/plugins/tron-contract-calls.js";
export {
  barBroadcasts,
  processBroadcastGuard,
} from "../../src/application/services/broadcast-guard.js";
export type { ChainGatewayProvider } from "../../src/application/ports/chain/gateway-provider.js";
export type { TronGateway as TronGatewayPort } from "../../src/application/ports/chain/tron/tron-gateway.js";
export { SignerResolver } from "../../src/application/services/signer/index.js";
export type { ExecutionContext } from "../../src/adapters/inbound/cli/contracts/execution-context.js";
export {
  chainInputSchema,
  composeRefines,
  parseInputSchema,
} from "../../src/adapters/inbound/cli/shell/index.js";
export { errorEnvelope, normalizeCliError } from "../../src/adapters/inbound/cli/output/errors.js";
export { parseTronTxInfo } from "../../src/adapters/outbound/chain/tron/tron-responses.js";
export {
  expiredCheck,
  expiringCheck,
} from "../../src/adapters/outbound/http/__test-support__/dispatch.js";
export { MonotonicClock } from "../../src/application/services/command-deadline.js";
export type { EvmGateway as EvmGatewayPort } from "../../src/application/ports/chain/evm/evm-gateway.js";
export type { Signer } from "../../src/domain/types/index.js";
export { tronHexAddress } from "../../src/domain/address/index.js";
export { CommandRegistry } from "../../src/adapters/inbound/cli/registry/index.js";
export { neutralInputSchema } from "../../src/adapters/inbound/cli/shell/index.js";
export { StreamManager } from "../../src/adapters/inbound/cli/stream/index.js";
export { evmTransactionChainId } from "../../src/adapters/outbound/chain/evm/evm.js";
export { tronSignStrategy } from "../../src/adapters/outbound/chain/tron/signing-strategy.js";
export { evmSignStrategy } from "../../src/adapters/outbound/chain/evm/signing-strategy.js";
export { pluginCommandContext as commandContext } from "../../src/bootstrap/plugins/host.js";
export { ProcessLifetime } from "../../src/bootstrap/process-lifetime.js";
export { ConfigLoader, NetworkRegistry } from "../../src/adapters/outbound/config/index.js";
export { createOutputFormatter } from "../../src/adapters/inbound/cli/output/index.js";
export { Keystore } from "../../src/adapters/outbound/keystore/index.js";
export { AtomicFileStore } from "../../src/adapters/outbound/persistence/fs/index.js";

// Adds a plugin command to a registry in the form, and with the checks, of `host.command`. A test
// registry has no plugin groups, so the path is not checked against them.
export function addCommand(registry: CommandRegistry, command: Command): void {
  const path = Array.isArray(command.path) ? command.path.join(" ") : String(command.path);
  addPluginCommand(registry, command, (problem) => new Error(`plugin command ${path} ${problem}`));
}
