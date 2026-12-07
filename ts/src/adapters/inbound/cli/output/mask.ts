import { singleLineErrorValue } from "../../../../domain/errors/index.js";
import { escapeControls, sanitizeText } from "../render/scalars.js";

const MASK = "********";

// The forms a credential takes in written text: raw and as an error value is written on one line,
// each also as the text renderers sanitize and escape it, and each also JSON-escaped; plus the
// JSON-escaped value with `/` written as `\/`, as some JSON encoders write it.
function writtenForms(credential: string): string[] {
  return [credential, singleLineErrorValue(credential)]
    .flatMap((form) => [
      form,
      sanitizeText(form),
      escapeControls(form),
      escapeControls(sanitizeText(form)),
    ])
    .flatMap((form) => [form, JSON.stringify(form).slice(1, -1)])
    .concat(JSON.stringify(credential).slice(1, -1).replaceAll("/", "\\/"));
}

// Longer first, so a credential containing another is masked whole.
function byLength(forms: Iterable<string>): string[] {
  return [...new Set(forms)].filter((f) => f !== "").sort((a, b) => b.length - a.length);
}

function replaceAll(text: string, forms: readonly string[]): string {
  return forms.reduce((masked, form) => masked.split(form).join(MASK), text);
}

// A path into a JSON value: member names and array indexes, as strings.
export type ValuePath = readonly string[];

function isUnder(path: readonly string[], exempt: readonly ValuePath[]): boolean {
  return exempt.some((e) => e.length <= path.length && e.every((part, i) => part === path[i]));
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

// Replaces configured credentials in what is written. A value is masked by structure: only string
// values change, never member names, numbers, booleans or null, and a string at or under an exempt
// path is written as it is. Frames written as text are masked by text; a JSON frame is masked inside
// its string values, so it keeps its structure and value types. A frame without a credential is
// written unchanged.
export class CredentialMask {
  readonly #forms: readonly string[];

  constructor(credentials: readonly string[]) {
    this.#forms = byLength(credentials.filter((c) => c !== "").flatMap(writtenForms));
  }

  text(text: string): string {
    return replaceAll(text, this.#forms);
  }

  // A copy of `value` with every credential masked inside its strings. `exempt` paths hold an
  // artifact the user asked for, such as a signature; masking would make it unusable.
  value<T>(value: T, exempt: readonly ValuePath[] = []): T {
    if (this.#forms.length === 0) return value;
    return this.#walk(value, [], exempt) as T;
  }

  #walk(value: unknown, path: string[], exempt: readonly ValuePath[]): unknown {
    if (typeof value === "string") {
      return isUnder(path, exempt) ? value : replaceAll(value, this.#forms);
    }
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Uint8Array || value instanceof Date) return value;
    if (Array.isArray(value))
      return value.map((item, i) => this.#walk(item, [...path, `${i}`], exempt));
    const toJSON = (value as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function" && !isPlainObject(value)) {
      return this.#walk((toJSON as () => unknown).call(value), path, exempt);
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, this.#walk(item, [...path, key], exempt)]),
    );
  }

  // Text that is not valid JSON is masked as text. Member names are kept.
  json(text: string): string {
    if (this.#forms.length === 0) return text;
    let out = "";
    let i = 0;
    while (i < text.length) {
      const char = text[i]!;
      if (char === '"') {
        let end = i + 1;
        while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
        if (end >= text.length) return this.text(text);
        const token = text.slice(i, end + 1);
        let next = end + 1;
        while (/\s/.test(text[next] ?? "")) next++;
        const masked = text[next] === ":" ? token : this.#string(token);
        if (masked === undefined) return this.text(text);
        out += masked;
        i = end + 1;
        continue;
      }
      out += char;
      i++;
    }
    return out;
  }

  // The token unchanged when no credential occurs in it; undefined when it is not a JSON string.
  #string(token: string): string | undefined {
    let decoded: string;
    try {
      decoded = token.includes("\\") ? (JSON.parse(token) as string) : token.slice(1, -1);
    } catch {
      return undefined;
    }
    const masked = replaceAll(decoded, this.#forms);
    return masked === decoded ? token : JSON.stringify(masked);
  }
}
