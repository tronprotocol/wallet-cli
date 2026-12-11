import type { Host } from "@tron-walletcli/plugin-sdk";
import { z } from "@tron-walletcli/plugin-sdk/cli";

const fields = z.object({ name: z.string().min(1).describe("who to greet") });

export function register(host: Host): void {
  host.command({
    path: ["hello", "greet"],
    network: "none",
    wallet: "none",
    auth: "none",
    summary: "Greet someone",
    fields,
    examples: [{ cmd: "wallet-cli hello greet --name Ada" }],
    formatText: (data: { greeting: string }) => data.greeting,
    run: async (_ctx, _network, input) => ({ greeting: `hello, ${input.name}` }),
  });

  host.command({
    path: ["hello", "network"],
    families: ["tron", "evm"],
    wallet: "none",
    auth: "none",
    summary: "Show the network the command runs on",
    fields: z.object({}),
    examples: [
      { cmd: "wallet-cli hello network --network nile" },
      { cmd: "wallet-cli hello network --network bsc-testnet" },
    ],
    formatText: (data: { network: string }) => data.network,
    run: async (_ctx, network) => ({ network: network.id }),
  });
}
