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

// Masks the text around each kept value, which is written as it is.
function replaceAround(text: string, forms: readonly string[], kept: readonly string[]): string {
  const [first, ...rest] = kept;
  if (first === undefined) return replaceAll(text, forms);
  return text
    .split(first)
    .map((part) => replaceAround(part, forms, rest))
    .join(first);
}

// Replaces configured credentials in what is written: by text in text output, inside string tokens in
// JSON, so a masked JSON frame keeps its structure and value types, and a frame without a credential
// is written unchanged. `kept` values are artifacts the user asked for, such as a signature; a
// credential occurring inside one is not masked, since masking would make the artifact unusable. A
// kept value equal to a credential is an echo of it, and is masked.
export class CredentialMask {
  readonly #forms: readonly string[];

  constructor(credentials: readonly string[]) {
    this.#forms = byLength(credentials.filter((c) => c !== "").flatMap(writtenForms));
  }

  #artifacts(kept: readonly string[]): string[] {
    return byLength(kept.filter((k) => !this.#forms.includes(k)));
  }

  text(text: string, kept: readonly string[] = []): string {
    return replaceAround(text, this.#forms, this.#artifacts(kept));
  }

  // Text that is not valid JSON is masked as text.
  json(text: string, kept: readonly string[] = []): string {
    if (this.#forms.length === 0) return text;
    const keep = new Set(this.#artifacts(kept));
    let out = "";
    let i = 0;
    while (i < text.length) {
      const char = text[i]!;
      if (char === '"') {
        let end = i + 1;
        while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
        if (end >= text.length) return this.text(text, kept);
        const token = text.slice(i, end + 1);
        const masked = this.#string(token, keep);
        if (masked === undefined) return this.text(text, kept);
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
  #string(token: string, keep: ReadonlySet<string>): string | undefined {
    let decoded: string;
    try {
      decoded = token.includes("\\") ? (JSON.parse(token) as string) : token.slice(1, -1);
    } catch {
      return undefined;
    }
    if (keep.has(decoded)) return token;
    const masked = replaceAll(decoded, this.#forms);
    return masked === decoded ? token : JSON.stringify(masked);
  }
}
