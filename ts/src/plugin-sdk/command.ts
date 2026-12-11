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

interface CommandSchema {
  // The one schema of the command: arity, help, --json-schema and validation derive from it.
  fields: ZodObject<ZodRawShape>;
  // Cross-field checks over the parsed fields.
  refine?: (value: any, ctx: RefinementCtx) => void;
}

// Options and checks only one family of a chain command has.
interface FamilyFields {
  // Merged onto the command's fields on this family.
  fields?: ZodObject<ZodRawShape>;
  // Runs after the command's refine.
  refine?: (value: any, ctx: RefinementCtx) => void;
}

// A command for the chain families it names. The core resolves the network before `run`.
export type ChainCommand<I = any, O = any> = Omit<
  ChainSpec<I, O>,
  WalletManagementField | "baseFields" | "baseRefine" | "network"
> &
  CommandSchema & {
    families: readonly ChainFamily[];
    familyFields?: Partial<Record<ChainFamily, FamilyFields>>;
    // The host sets it; without this, TypeScript cannot tell the two cases apart in a literal.
    network?: never;
    run(ctx: CommandContext, net: NetworkDescriptor, input: I): Promise<O>;
  };

// A command of no chain family. Its network is "none" or "optional", so `run` may receive none.
export type NeutralCommand<I = any, O = any> = Omit<
  CommandDefinition<I, O>,
  WalletManagementField | "stdinExcludes" | "fields" | "input" | "run"
> &
  CommandSchema & {
    families?: undefined;
    run(ctx: CommandContext, net: NetworkDescriptor | undefined, input: I): Promise<O>;
  };

// A command of a plugin: one `run`, for the chain families it names or for none.
export type Command<I = any, O = any> = ChainCommand<I, O> | NeutralCommand<I, O>;
