// Format results and progress; errors are written through the streams port.
import type { NetworkDescriptor, OutputMode } from "../../../../domain/types/index.js";
import type { ProgressEvent } from "../../../../application/contracts/index.js";
import type {
  FrameFormat,
  Pagination,
  PluginAttribution,
  QueryEcho,
  StreamManager,
  TextFormatter,
} from "../contracts/index.js";
import { singleLineErrorValue, type CliError } from "../../../../domain/errors/index.js";
import { OutputEnvelope, toJson } from "./envelope.js";
import { renderErrorDetails, renderGenericText } from "../render/index.js";
import { sanitizeText } from "../render/scalars.js";
import { errorEnvelope } from "./errors.js";

export interface OutputFormatter {
  // The format of the frames `success` and `event` return.
  readonly format: FrameFormat;
  // Return the result frame for streams.result.
  success(
    command: string,
    net: NetworkDescriptor | undefined,
    data: unknown,
    formatText?: TextFormatter,
    accountLabel?: string,
  ): string;
  // Write JSON errors to stdout or human errors to stderr.
  error(err: CliError, ctx?: { commandId?: string; net?: NetworkDescriptor }): void;
  // Return a progress frame for streams.event; null suppresses it.
  event(e: ProgressEvent): string | null;
  // Names the installed plugin in the meta of every later envelope.
  attribute(plugin: PluginAttribution): void;
  // The artifact strings of a core command's result, for streams.result; none for a plugin's.
  artifacts(data: unknown): string[];
}

abstract class BaseOutputFormatter {
  constructor(
    protected readonly streams: StreamManager,
    protected readonly startedAt: number,
  ) {}

  #plugin: PluginAttribution | undefined;

  attribute(plugin: PluginAttribution): void {
    this.#plugin = { name: plugin.name, version: plugin.version };
  }

  protected get pluginServed(): boolean {
    return this.#plugin !== undefined;
  }

  artifacts(data: unknown): string[] {
    return this.pluginServed ? [] : artifactStrings(data);
  }

  protected meta() {
    return {
      durationMs: Date.now() - this.startedAt,
      warnings: this.streams.warnings(),
      ...(this.#plugin ? { plugin: this.#plugin } : {}),
    };
  }
}

class JsonOutputFormatter extends BaseOutputFormatter implements OutputFormatter {
  readonly format = "json";

  success(command: string, net: NetworkDescriptor | undefined, data: unknown): string {
    const paged = extractPagination(stripView(data));
    const ordered = extractQuery(paged.data);
    return toJson(
      OutputEnvelope.success(command, net, ordered.data, {
        ...this.meta(),
        ...(paged.pagination ? { pagination: paged.pagination } : {}),
        ...(ordered.query ? { query: ordered.query } : {}),
      }),
    );
  }

  error(err: CliError, ctx?: { commandId?: string; net?: NetworkDescriptor }): void {
    const env = OutputEnvelope.error(
      ctx?.commandId ?? "",
      ctx?.net,
      errorEnvelope(err),
      this.meta(),
    );
    this.streams.result(toJson(env), "json");
  }

  event(e: ProgressEvent): string {
    return JSON.stringify(e);
  }
}

// Move query metadata only in JSON mode; text renderers retain the original view.
function extractQuery(data: unknown): { data: unknown; query?: QueryEcho } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { data };
  const source = data as Record<string, unknown>;
  const value = source.query;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { data };
  const { orderBy, sort } = value as Record<string, unknown>;
  if (typeof orderBy !== "string" || typeof sort !== "string") return { data };
  const rest = { ...source };
  delete rest.query;
  return { data: rest, query: { orderBy, sort } };
}

// The reserved view key holds a text-only object and must not appear in JSON. A view that is not an
// object is a published value, such as a plugin credential named view in the config overview.
function stripView(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const view = (data as Record<string, unknown>).view;
  if (!view || typeof view !== "object" || Array.isArray(view)) return data;
  const { view: _view, ...rest } = data as Record<string, unknown>;
  return rest;
}

function extractPagination(data: unknown): { data: unknown; pagination?: Pagination } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { data };
  const source = data as Record<string, unknown>;
  const value = source.pagination;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { data };
  const pagination = value as Record<string, unknown>;
  // Leave unrelated pagination fields in the payload.
  if (
    !Number.isInteger(pagination.offset) ||
    !(pagination.limit === null || Number.isInteger(pagination.limit))
  )
    return { data };
  const normalized: Pagination = {
    offset: Number(pagination.offset),
    limit: pagination.limit === null ? null : Number(pagination.limit),
    total: Number.isInteger(pagination.total) ? Number(pagination.total) : null,
    ...(typeof pagination.hasMore === "boolean" ? { hasMore: pagination.hasMore } : {}),
    ...(typeof pagination.nextCursor === "string" || pagination.nextCursor === null
      ? { nextCursor: pagination.nextCursor }
      : {}),
  };
  const clean = { ...source };
  delete clean.pagination;
  return { data: clean, pagination: normalized };
}

class HumanOutputFormatter extends BaseOutputFormatter implements OutputFormatter {
  readonly format = "text";

  constructor(
    streams: StreamManager,
    startedAt: number,
    private readonly stdoutIsTerminal: boolean,
  ) {
    super(streams, startedAt);
  }

  // Sanitize text frames against terminal injection; JSON retains raw values.
  success(
    command: string,
    net: NetworkDescriptor | undefined,
    data: unknown,
    formatText?: TextFormatter,
    accountLabel?: string,
  ): string {
    const env = OutputEnvelope.success(command, net, data, this.meta());
    // Redirected build-only and sign-only output of core commands is the bare hex, so `> tx.hex` writes a usable file.
    const hex = this.stdoutIsTerminal || this.pluginServed ? undefined : artifactHex(env.data);
    if (hex !== undefined) return sanitizeText(hex);
    const values = singleLineStrings(env.data);
    const custom = formatText?.(values, { command: env.command, net, accountLabel });
    return sanitizeText(custom ?? renderGenericText(env.command, net, values));
  }

  error(err: CliError): void {
    const line = `error [${err.code}]: ${err.textMessage}`;
    const candidates = renderErrorDetails(err.details);
    const text = candidates ? `${line}\n${candidates}` : line;
    this.streams.errorLine(sanitizeText(text));
  }

  event(e: ProgressEvent): string {
    return sanitizeText(renderEvent(e));
  }
}

export function createOutputFormatter(
  output: OutputMode,
  streams: StreamManager,
  startedAt: number,
  stdoutIsTerminal = false,
): OutputFormatter {
  return output === "json"
    ? new JsonOutputFormatter(streams, startedAt)
    : new HumanOutputFormatter(streams, startedAt, stdoutIsTerminal);
}

// Layout line breaks come from renderers; a line break inside a value would forge an output line.
function singleLineStrings(value: unknown): unknown {
  if (typeof value === "string") return singleLineErrorValue(value);
  if (Array.isArray(value)) return value.map(singleLineStrings);
  if (value === null || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, singleLineStrings(entry)]),
  );
}

// Result fields that hold an artifact the user asked for on stdout: transaction hex from
// --build-only, --sign-only, tx sign and tx multisig; a signed transaction object from tx sign;
// signatures and the typed-data digest; a private key from address generate --print-secret.
const ARTIFACT_FIELDS = ["hex", "signed", "signature", "digest", "privateKey"] as const;

// The strings of a result's artifact fields, which credential masking leaves as they are.
function artifactStrings(data: unknown): string[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const strings = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.flatMap(strings)
        : value !== null && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];
  const record = data as Record<string, unknown>;
  return ARTIFACT_FIELDS.flatMap((field) => strings(record[field])).filter((s) => s !== "");
}

function artifactHex(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const { mode, hex } = data as Record<string, unknown>;
  return (mode === "build-only" || mode === "sign-only") && typeof hex === "string" && hex !== ""
    ? hex
    : undefined;
}

function renderEvent(e: ProgressEvent): string {
  switch (e.type) {
    case "activity":
      return `⏳ ${singleLineErrorValue(e.message)}`;
    case "awaiting_device":
      switch (e.reason) {
        case "sign":
          return "⧖ review and approve the transaction on your device";
        case "open_app":
          return "⧖ confirm on your device to open the app";
        case "unlock":
          return "⧖ unlock your device with your PIN";
      }
    // eslint-disable-next-line no-fallthrough
    case "deriving-address":
      return "deriving address from your device…";
    case "pre-verify-address":
      return `compare with your device: ${e.address}`;
    case "signed":
      return "✓ signed; broadcasting…";
    case "broadcasting":
      return "broadcasting…";
    case "dry-run":
      return "dry run (transaction not broadcast)";
  }
}
