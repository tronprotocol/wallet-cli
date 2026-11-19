import { describe, expectTypeOf, it } from "vitest";
import { z } from "zod";
import type { NetworkDescriptor } from "../domain/types/index.js";
import type { PluginCommand, PluginCommandContext, PluginFamilyHandler } from "./cli.js";

// Object literals are checked for excess properties, so each @ts-expect-error marks a refused field.
const declare = <I = any, O = any>(command: PluginCommand<I, O>) => command;
const fields = z.object({ value: z.string() });
const run = async () => ({});
const base = {
  path: ["demo", "show"],
  wallet: "none" as const,
  auth: "none" as const,
  examples: [],
};

type RunArm<I = any, O = any> = Extract<PluginCommand<I, O>, { run: unknown }>;
type FamiliesArm<I = any, O = any> = Extract<PluginCommand<I, O>, { families: unknown }>;

describe("PluginCommand", () => {
  it("takes either one run or one handler per family, never both or neither", () => {
    declare({ ...base, network: "none", fields, run });
    declare({ ...base, network: "optional", fields, families: { tron: { run }, evm: { run } } });
    // @ts-expect-error both run and families
    declare({ ...base, network: "optional", fields, run, families: { tron: { run } } });
    // @ts-expect-error neither run nor families
    declare({ ...base, network: "optional", fields });
  });

  it("gives a command with run a network it may not have, and a family handler a resolved one", () => {
    declare({ ...base, network: "optional", fields, run });
    // @ts-expect-error a command with families has a network
    declare({ ...base, network: "none", fields, families: { tron: { run } } });
    expectTypeOf<RunArm["run"]>().parameter(1).toEqualTypeOf<NetworkDescriptor | undefined>();
    expectTypeOf<PluginFamilyHandler["run"]>().parameter(1).toEqualTypeOf<NetworkDescriptor>();
    expectTypeOf<PluginFamilyHandler["run"]>().parameter(0).toEqualTypeOf<PluginCommandContext>();
  });

  it("keeps the options of each form to that form", () => {
    const families = { tron: { run } };
    declare({ ...base, network: "none", fields, run, requiresAfterAuth: [] });
    declare({ ...base, network: "none", fields, run, commandIdFor: () => "demo.show" });
    declare({ ...base, network: "optional", fields, families, rejectsAccount: "no account" });
    declare({ ...base, network: "optional", fields, families, rejectsWaitWith: "quote" });
    declare({ ...base, network: "optional", fields, families, stdinFamily: "tron" });
    // @ts-expect-error rejectsAccount needs families
    declare({ ...base, network: "none", fields, run, rejectsAccount: "no account" });
    // @ts-expect-error stdinFamily needs families
    declare({ ...base, network: "none", fields, run, stdinFamily: "tron" });
    // @ts-expect-error requiresAfterAuth needs run
    declare({ ...base, network: "optional", fields, families, requiresAfterAuth: [] });
    // @ts-expect-error commandIdFor needs run
    declare({ ...base, network: "optional", fields, families, commandIdFor: () => "demo.show" });
  });

  it("accepts no wallet-management field and no core schema field", () => {
    const families = { tron: { run } };
    // @ts-expect-error a wallet-management field
    declare({ ...base, network: "none", fields, run, passwordMode: "verify" });
    // @ts-expect-error a wallet-management field
    declare({ ...base, network: "optional", fields, families, interactive: true });
    // @ts-expect-error input is derived from fields and refine
    declare({ ...base, network: "none", fields, run, input: fields });
    // @ts-expect-error baseFields is derived from fields
    declare({ ...base, network: "optional", fields, families, baseFields: fields });
  });

  it("types the input and the result as the author names them, not from the fields", () => {
    type Input = { value: string };
    type Output = { shown: boolean };
    expectTypeOf<RunArm<Input, Output>["run"]>().parameter(2).toEqualTypeOf<Input>();
    expectTypeOf<RunArm<Input, Output>["run"]>().returns.toEqualTypeOf<Promise<Output>>();
    expectTypeOf<PluginFamilyHandler<Input, Output>["run"]>().parameter(2).toEqualTypeOf<Input>();
    expectTypeOf<FamiliesArm<Input, Output>["families"]>().toEqualTypeOf<
      Partial<Record<"tron" | "evm", PluginFamilyHandler<Input, Output>>>
    >();
    expectTypeOf<RunArm["run"]>().parameter(2).toBeAny();
  });
});
