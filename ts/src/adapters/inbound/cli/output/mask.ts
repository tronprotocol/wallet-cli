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

// Replaces configured credentials in what is written. Text is masked as text. A JSON frame is
// masked inside its string values only, never in member names, numbers, booleans or null, and a
// string at or under an exempt path is written as it is. A frame without a credential is written
// unchanged.
export class CredentialMask {
  readonly #forms: readonly string[];

  constructor(credentials: readonly string[]) {
    this.#forms = byLength(credentials.filter((c) => c !== "").flatMap(writtenForms));
  }

  text(text: string): string {
    return replaceAll(text, this.#forms);
  }

  // `text` is compact JSON as JSON.stringify writes it, with any trailing line break; text that is
  // not JSON is masked as text.
  // `exempt` paths hold an artifact the user asked for, such as a signature; masking would make it
  // unusable.
  json(text: string, exempt: readonly ValuePath[] = []): string {
    if (this.#forms.length === 0) return text;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return this.text(text);
    }
    const end = text.slice(text.trimEnd().length);
    return JSON.stringify(this.#walk(value, [], exempt)) + end;
  }

  #walk(value: unknown, path: string[], exempt: readonly ValuePath[]): unknown {
    if (typeof value === "string") {
      return isUnder(path, exempt) ? value : replaceAll(value, this.#forms);
    }
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      return value.map((item, i) => this.#walk(item, [...path, `${i}`], exempt));
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, this.#walk(item, [...path, key], exempt)]),
    );
  }
}
