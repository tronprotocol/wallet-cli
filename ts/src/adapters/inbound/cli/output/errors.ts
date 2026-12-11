// CLI projection of errors: the envelope and exit-code fallback.
import type { ExitCode } from "../../../../domain/types/primitives.js";
import { errorCodeEntry, type ErrorCodeTable } from "../../../../domain/errors/codes.js";
import {
  classifyError,
  CliError,
  ExecutionError,
  UsageError,
} from "../../../../domain/errors/index.js";
import { CredentialMask } from "./mask.js";

export function errorEnvelope(err: CliError): { code: string; message: string; details?: object } {
  return err.details === undefined
    ? { code: err.code, message: err.message }
    : { code: err.code, message: err.message, details: err.details };
}

// The registry sets the exit code; unknown or "either" entries fall back to the class.
export function exitCodeOf(err: CliError, codes?: ErrorCodeTable): ExitCode {
  const declared = (codes ? codes.entry(err.code) : errorCodeEntry(err.code))?.exit;
  if (declared === 1 || declared === 2) return declared;
  return err.kind === "usage" ? 2 : 1;
}

const YARGS_USAGE =
  /Not enough non-option arguments|Missing required argument|Unknown argument|Invalid values|Did you mean|Not enough arguments|Too many non-option/i;

// Parser failures are usage errors; everything else follows the domain classification.
export function normalizeCliError(e: unknown): CliError {
  if (!(e instanceof CliError) && e instanceof Error && YARGS_USAGE.test(e.message)) {
    return new UsageError("usage_error", e.message);
  }
  return classifyError(e);
}

// A copy of `err` whose message and detail strings show credentials as masked; the code, the class
// and detail member names are kept, so the envelope keeps its stable fields.
export function maskErrorDiagnostics(err: CliError, credentials: readonly string[]): CliError {
  if (credentials.length === 0) return err;
  const mask = new CredentialMask(credentials);
  const details =
    err.details === undefined ? undefined : (maskStrings(err.details, mask) as object);
  const message = { message: mask.text(err.message), textMessage: mask.text(err.textMessage) };
  return err.kind === "usage"
    ? new UsageError(err.code, message, details)
    : new ExecutionError(err.code, message, details);
}

function maskStrings(value: unknown, mask: CredentialMask): unknown {
  if (typeof value === "string") return mask.text(value);
  if (Array.isArray(value)) return value.map((item) => maskStrings(item, mask));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, maskStrings(item, mask)]),
    );
  }
  return value;
}
