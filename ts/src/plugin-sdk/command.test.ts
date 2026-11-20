import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { NetworkDescriptor } from "../domain/types/index.js";
import type { ChainCommand, Command, CommandContext, NeutralCommand } from "./cli.js";

// Object literals are checked for excess properties, so each @ts-expect-error marks a refused field.
const declare = <I = any, O = any>(command: Command<I, O>) => command;
const fields = z.object({ value: z.string() });
const run = async () => ({});
const base = {
  path: ["demo", "show"],
  wallet: "none" as const,
  auth: "none" as const,
  examples: [],
};

describe("Command", () => {
  it("takes one run, with families or with a network", () => {
    declare({ ...base, families: ["tron", "evm"], fields, run });
    declare({ ...base, network: "none", fields, run });
    // @ts-expect-error no run
    declare({ ...base, families: ["tron"], fields });
    // @ts-expect-error no run
    declare({ ...base, network: "optional", fields });
    // @ts-expect-error neither families nor a network
    declare({ ...base, fields, run });
    // @ts-expect-error an unknown family
    declare({ ...base, families: ["solana"], fields, run });
    // @ts-expect-error a handler per family is not a command
    declare({ ...base, families: { tron: { run } }, fields, run });
  });

  it("gives run a resolved network with families, and a network it may not have without", () => {
    declare({
      ...base,
      families: ["tron"],
      fields,
      run: async (ctx, net) => {
        expectTypeOf(ctx).toEqualTypeOf<CommandContext>();
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor>();
        return {};
      },
    });
    declare({
      ...base,
      network: "optional",
      fields,
      run: async (ctx, net) => {
        expectTypeOf(ctx).toEqualTypeOf<CommandContext>();
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor | undefined>();
        return {};
      },
    });
    ({
      ...base,
      families: ["evm"],
      fields,
      run: async (_ctx, net) => {
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor>();
        return {};
      },
    }) satisfies Command;
    const annotated: Command = {
      ...base,
      network: "none",
      fields,
      run: async (_ctx, net) => {
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor | undefined>();
        return {};
      },
    };
    void annotated;
    // @ts-expect-error the host sets the network of a command with families
    declare({ ...base, network: "optional", families: ["tron"], fields, run });
    expectTypeOf<ChainCommand["run"]>().parameter(1).toEqualTypeOf<NetworkDescriptor>();
    expectTypeOf<NeutralCommand["run"]>()
      .parameter(1)
      .toEqualTypeOf<NetworkDescriptor | undefined>();
  });

  it("keeps the resolved network through the compositions plugins use", () => {
    // A factory whose literal names its families.
    const factory = (shown: string): Command => ({
      ...base,
      families: ["tron"],
      fields,
      run: async (_ctx, net) => {
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor>();
        return { shown };
      },
    });
    // A wrapper that adds a check before run.
    const validated = (command: ChainCommand): ChainCommand => ({
      ...command,
      run: (ctx, net, input) => {
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor>();
        return command.run(ctx, net, input);
      },
    });
    // A description without run, completed per command.
    const described: Omit<ChainCommand, "run"> = { ...base, families: ["tron", "evm"], fields };
    const completed: ChainCommand = {
      ...described,
      run: async (_ctx, net) => {
        expectTypeOf(net).toEqualTypeOf<NetworkDescriptor>();
        return {};
      },
    };
    const neutral = { ...base, network: "optional", fields } satisfies Omit<NeutralCommand, "run">;
    const commands: Command[] = [
      factory("x"),
      validated(completed),
      {
        ...neutral,
        run: async (_ctx, net) => {
          expectTypeOf(net).toEqualTypeOf<NetworkDescriptor | undefined>();
          return {};
        },
      },
    ];
    expectTypeOf(commands).toEqualTypeOf<Command[]>();
  });

  it("keeps the options of each case to that case", () => {
    const families = ["tron"] as const;
    const familyFields = { tron: { fields } };
    declare({ ...base, network: "none", fields, run, requiresAfterAuth: [] });
    declare({ ...base, network: "none", fields, run, commandIdFor: () => "demo.show" });
    declare({ ...base, families, fields, run, rejectsAccount: "no account" });
    declare({ ...base, families, fields, run, rejectsWaitWith: "quote" });
    declare({ ...base, families, fields, run, stdinFamily: "tron" });
    declare({ ...base, families, fields, run, familyFields });
    // @ts-expect-error rejectsAccount needs families
    declare({ ...base, network: "none", fields, run, rejectsAccount: "no account" });
    // @ts-expect-error rejectsWaitWith needs families
    declare({ ...base, network: "none", fields, run, rejectsWaitWith: "quote" });
    // @ts-expect-error stdinFamily needs families
    declare({ ...base, network: "none", fields, run, stdinFamily: "tron" });
    // @ts-expect-error familyFields needs families
    declare({ ...base, network: "none", fields, run, familyFields });
    // @ts-expect-error requiresAfterAuth is for a command without families
    declare({ ...base, families, fields, run, requiresAfterAuth: [] });
    // @ts-expect-error commandIdFor is for a command without families
    declare({ ...base, families, fields, run, commandIdFor: () => "demo.show" });
    // @ts-expect-error familyFields takes fields and refine, not a run
    declare({ ...base, families, fields, run, familyFields: { tron: { run } } });
  });

  it("accepts no wallet-management field and no core schema field", () => {
    const families = ["tron"] as const;
    // @ts-expect-error a wallet-management field
    declare({ ...base, network: "none", fields, run, passwordMode: "verify" });
    // @ts-expect-error a wallet-management field
    declare({ ...base, families, fields, run, interactive: true });
    // @ts-expect-error input is derived from fields and refine
    declare({ ...base, network: "none", fields, run, input: fields });
    // @ts-expect-error baseFields is derived from fields
    declare({ ...base, families, fields, run, baseFields: fields });
  });

  it("types the input and the result as the author names them, not from the fields", () => {
    type Input = { value: string };
    type Output = { shown: boolean };
    expectTypeOf<ChainCommand<Input, Output>["run"]>().parameter(2).toEqualTypeOf<Input>();
    expectTypeOf<ChainCommand<Input, Output>["run"]>().returns.toEqualTypeOf<Promise<Output>>();
    expectTypeOf<NeutralCommand<Input, Output>["run"]>().parameter(2).toEqualTypeOf<Input>();
    expectTypeOf<NeutralCommand<Input, Output>["run"]>().returns.toEqualTypeOf<Promise<Output>>();
    expectTypeOf<Command["run"]>().parameter(2).toBeAny();
  });

  it("is one of its two named cases", () => {
    expectTypeOf<Command<string, number>>().toEqualTypeOf<
      ChainCommand<string, number> | NeutralCommand<string, number>
    >();
  });
});
