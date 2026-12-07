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

// One open object or array of a JSON text, and the member or index the scan is in.
interface Container {
  array: boolean;
  index: number;
  key: string;
  expectKey: boolean;
}

function segment(container: Container): string {
  return container.array ? `${container.index}` : container.key;
}

// Compares only as many levels as an exempt path has, so depth costs nothing here.
function isUnder(stack: readonly Container[], exempt: readonly ValuePath[]): boolean {
  return exempt.some(
    (e) => e.length <= stack.length && e.every((part, i) => part === segment(stack[i]!)),
  );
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

  // Scans the text once and rewrites only string value tokens, so every other byte, number tokens
  // included, is written as the serializer wrote it. The stack is explicit, so any depth the
  // serializer can write is scanned. Text that is not JSON is masked as text. `exempt` paths hold
  // an artifact the user asked for, such as a signature; masking would make it unusable.
  json(text: string, exempt: readonly ValuePath[] = []): string {
    if (this.#forms.length === 0) return text;
    const stack: Container[] = [];
    let out = "";
    let copied = 0;
    let i = 0;
    while (i < text.length) {
      const char = text[i]!;
      const top = stack.at(-1);
      if (char === '"') {
        let end = i + 1;
        while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
        if (end >= text.length) return this.text(text);
        const token = text.slice(i, end + 1);
        const decoded = decode(token);
        if (decoded === undefined) return this.text(text);
        if (top !== undefined && !top.array && top.expectKey) {
          top.key = decoded;
          top.expectKey = false;
        } else if (!isUnder(stack, exempt)) {
          const masked = replaceAll(decoded, this.#forms);
          if (masked !== decoded) {
            out += text.slice(copied, i) + JSON.stringify(masked);
            copied = end + 1;
          }
        }
        i = end + 1;
        continue;
      }
      if (char === "{" || char === "[") {
        stack.push({ array: char === "[", index: 0, key: "", expectKey: char === "{" });
      } else if (char === "}" || char === "]") {
        if (stack.pop()?.array !== (char === "]")) return this.text(text);
      } else if (char === "," && top !== undefined) {
        if (top.array) top.index++;
        else top.expectKey = true;
      }
      i++;
    }
    if (stack.length > 0) return this.text(text);
    return out + text.slice(copied);
  }
}

// The value of a JSON string token; undefined when it is not one.
function decode(token: string): string | undefined {
  if (!token.includes("\\")) return token.slice(1, -1);
  try {
    return JSON.parse(token) as string;
  } catch {
    return undefined;
  }
}
