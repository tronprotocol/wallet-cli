import type { ZodObject, ZodRawShape, RefinementCtx } from "zod";
import type { ChainFamily, NetworkDescriptor } from "../domain/types/index.js";
import type { TransactionScope } from "../application/contracts/execution-scope.js";
import type { ChainSpec, CommandDefinition } from "../adapters/inbound/cli/contracts/command.js";

export type DiagnosticLevel = "info" | "debug" | "warn";

// What a plugin command receives; it carries no secret, stream or prompt.
export interface CommandContext extends TransactionScope {
  // The non-secret stdin payload, read once; refused when stdin carries a secret. `input` names the
  // option that reads stdin in that refusal.
  readStdinBytes(input?: string): Promise<Uint8Array>;
}

// Fields of core command definitions that belong to wallet management.
export const WALLET_MANAGEMENT_FIELDS = [
  "passwordMode",
  "secretsTtyOnly",
  "interactive",
  "promptHints",
  "skipGapFill",
] as const;

type WalletManagementField = (typeof WALLET_MANAGEMENT_FIELDS)[number];

// One implementation of a command for a chain family.
export interface FamilyHandler<I = any, O = any> {
  run(ctx: CommandContext, net: NetworkDescriptor, input: I): Promise<O>;
  // Options only this family has, merged onto the command's fields.
  fields?: ZodObject<ZodRawShape>;
  // Checks only this family has; runs after the command's refine.
  refine?: (value: any, ctx: RefinementCtx) => void;
}

interface CommandSchema {
  // The one schema of the command: arity, help, --json-schema and validation derive from it.
  fields: ZodObject<ZodRawShape>;
  // Cross-field checks over the parsed fields.
  refine?: (value: any, ctx: RefinementCtx) => void;
}

// A command with one `run`. Its network is "none" or "optional", so `run` may receive none.
export type RunCommand<I = any, O = any> = Omit<
  CommandDefinition<I, O>,
  WalletManagementField | "fields" | "input" | "run"
> &
  CommandSchema & {
    run(ctx: CommandContext, net: NetworkDescriptor | undefined, input: I): Promise<O>;
    families?: never;
  };

// A command with one handler per chain family it supports. The core resolves the network and runs the
// handler of its family.
export type FamilyCommand<I = any, O = any> = Omit<
  ChainSpec<I, O>,
  WalletManagementField | "baseFields" | "baseRefine" | "network"
> &
  CommandSchema & {
    families: Partial<Record<ChainFamily, FamilyHandler<I, O>>>;
    run?: never;
  };

// A command of a plugin. It has either one `run`, or one handler per chain family it supports.
export type Command<I = any, O = any> = RunCommand<I, O> | FamilyCommand<I, O>;
