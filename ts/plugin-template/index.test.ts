import type { Host } from "@tron-walletcli/plugin-sdk";
import type { NetworkDescriptor } from "@tron-walletcli/plugin-sdk/domain";
import { addCommand, CommandRegistry } from "@tron-walletcli/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { register } from "./index.js";

type Command = Parameters<Host["command"]>[0];

// Registers the plugin into a test registry, which checks each declaration as host.command does.
function commands(): Map<string, Command> {
  const registry = new CommandRegistry();
  const byPath = new Map<string, Command>();
  register({
    command: (command: Command) => {
      addCommand(registry, command);
      byPath.set(command.path.join(" "), command);
    },
  } as unknown as Host);
  return byPath;
}

describe("hello plugin", () => {
  it("hello greet greets by name", async () => {
    const greet = commands().get("hello greet")!;
    expect(await greet.run({} as never, undefined as never, { name: "Ada" })).toEqual({
      greeting: "hello, Ada",
    });
  });

  it("hello network returns the network id", async () => {
    const network = commands().get("hello network")!;
    const nile = { id: "tron:3448148188", family: "tron" } as NetworkDescriptor;
    expect(await network.run({} as never, nile, {})).toEqual({ network: "tron:3448148188" });
  });
});
