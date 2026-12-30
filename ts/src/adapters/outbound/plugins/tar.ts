// Reads an npm package tarball (gzip + tar) in memory, without writing anything to disk.
import { gunzipSync } from "node:zlib";
import { Parser, type EntryData } from "tar";
import { errorMessage, ExecutionError, type UserMessage } from "../../../domain/errors/index.js";
import {
  findCaseCollision,
  isPackagePath,
  isPluginFilePath,
} from "../../../domain/plugins/index.js";

export const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 10_000;

const FILE_TYPES = new Set(["File", "OldFile", "ContiguousFile"]);

const MAX_SHOWN_PATH = 200;

function unsafe(message: string | UserMessage): ExecutionError {
  return new ExecutionError(
    "plugin_invalid",
    typeof message === "string"
      ? `invalid plugin package: ${message}`
      : errorMessage`invalid plugin package: ${message}`,
  );
}

// "archive entry <path>" with the path as an external value, cut to its first characters.
function entryText(path: string): UserMessage {
  if (path.length <= MAX_SHOWN_PATH) return errorMessage`archive entry "${path}"`;
  const shown = path.slice(0, MAX_SHOWN_PATH);
  return errorMessage`archive entry "${shown}"... (${path.length} characters)`;
}

// npm packs every file under one top-level directory, normally `package/`. The whole path is
// validated first; then that directory, which every entry must share, is removed.
function packagePath(raw: string, root: { name?: string }, directory: boolean): string {
  const path = directory ? raw.replace(/\/+$/, "") : raw;
  if (!isPackagePath(path)) throw unsafe(errorMessage`${entryText(raw)} leaves the package root`);
  const slash = path.indexOf("/");
  const top = slash === -1 ? path : path.slice(0, slash);
  root.name ??= top;
  if (top !== root.name) throw unsafe(`archive entries lie under different top-level directories`);
  if (slash === -1 && !directory)
    throw unsafe(errorMessage`${entryText(raw)} is outside the package directory`);
  if (slash === -1) return "";
  const inside = path.slice(slash + 1);
  if (!isPluginFilePath(inside))
    throw unsafe(errorMessage`${entryText(inside)} has a path that is not allowed`);
  return inside;
}

const PAX_TYPES = new Set(["x", "g", "X"]);

// tar 7 and tar 8 decode metadata text differently: invalid UTF-8 changes a PAX record's byte length,
// and tar 7 cuts a name at a NUL only up to a newline. Metadata text is therefore printable ASCII, and
// after a field's first NUL only NULs follow.
const printable = (byte: number) => byte >= 0x20 && byte <= 0x7e;

function fieldReadsOneWay(field: Buffer): boolean {
  const nul = field.indexOf(0);
  const text = nul === -1 ? field : field.subarray(0, nul);
  return text.every(printable) && (nul === -1 || field.subarray(nul).every((byte) => byte === 0));
}

// tar 8 also accepts a sum of signed bytes and a checksum that fills its field; tar 7 skips such a header.
function checksumReadsOneWay(header: Buffer): boolean {
  const digits = /^ *([0-7]+)[ \0]/.exec(header.toString("latin1", 148, 156));
  if (!digits) return false;
  // The checksum counts its own eight bytes as spaces.
  let sum = 8 * 0x20;
  for (const byte of header) sum += byte;
  for (const byte of header.subarray(148, 156)) sum -= byte;
  return parseInt(digits[1]!, 8) === sum;
}

// The checksum, the name and linkname fields, and the ustar prefix; a GNU header keeps other data in
// the place of the prefix. tar 7 ignores the prefix unless the ustar version is "00".
function headerReadsOneWay(tar: Buffer, at: number): boolean {
  const ustar = tar.toString("latin1", at + 257, at + 263) === "ustar\0";
  const version = tar.toString("latin1", at + 263, at + 265);
  return (
    checksumReadsOneWay(tar.subarray(at, at + 512)) &&
    fieldReadsOneWay(tar.subarray(at, at + 100)) &&
    fieldReadsOneWay(tar.subarray(at + 157, at + 257)) &&
    (!ustar ||
      (fieldReadsOneWay(tar.subarray(at + 345, at + 500)) &&
        (version === "00" || tar[at + 345] === 0)))
  );
}

// npm's tar 7 splits a PAX body on newlines; tar 8 reads each record by its length prefix.
// Both must see the same records, so every line has to be one whole "<length> key=value" record.
// The length must be spelled canonically: tar 8 skips a zero-padded "032 " but tar 7 keeps a byte.
function paxReadsOneWay(body: Buffer): boolean {
  for (let at = 0; at < body.length;) {
    const end = body.indexOf(0x0a, at);
    if (end === -1) return body.subarray(at).every((byte) => byte === 0);
    if (!body.subarray(at, end).every(printable)) return false;
    // GNU tar skips whitespace before the key; tar 7 keeps it in the key.
    const length = /^([0-9]+) [^ \t]/.exec(body.toString("latin1", at, Math.min(end, at + 24)));
    if (!length || length[1] !== String(end + 1 - at)) return false;
    at = end + 1;
  }
  return true;
}

// Walks the metadata headers in tar[from, to), the blocks between two entries, and refuses a header,
// PAX body or GNU long name that tar 7 and tar 8 read differently. A walk that does not land on `to`
// is refused too.
function checkMetadata(tar: Buffer, from: number, to: number): void {
  let at = from;
  while (at < to) {
    const sizeText = tar
      .toString("latin1", at + 124, at + 136)
      .replace(/\0/g, "")
      .trim();
    if (!/^[0-7]+$/.test(sizeText)) throw unsafe("the archive is corrupt");
    const size = parseInt(sizeText, 8);
    const body = tar.subarray(at + 512, at + 512 + size);
    const type = String.fromCharCode(tar[at + 156]!);
    if (!headerReadsOneWay(tar, at)) throw unsafe("a header can be read in two ways");
    if (PAX_TYPES.has(type) && !paxReadsOneWay(body)) {
      throw unsafe("a pax header can be read in two ways");
    }
    if ((type === "L" || type === "K") && !fieldReadsOneWay(body)) {
      throw unsafe("a long name can be read in two ways");
    }
    at += 512 + 512 * Math.ceil(size / 512);
  }
  if (at !== to) throw unsafe("the archive is corrupt");
}

// Extraction lets a directory replace a file or skips the later entry, so a path that is both is
// refused. With a trailing "/", the paths below a file directly follow it in sorted order.
function fileDirectoryConflict(
  files: ReadonlyMap<string, Uint8Array>,
  directories: ReadonlySet<string>,
): string | undefined {
  const paths = [...files.keys(), ...directories].map((path) => `${path}/`).sort();
  for (let i = 0; i < paths.length - 1; i++) {
    const path = paths[i]!.slice(0, -1);
    if (files.has(path) && paths[i + 1]!.startsWith(paths[i]!)) return path;
  }
  return undefined;
}

// Regular files by their path inside the package. Links, devices, absolute paths and paths that
// leave the package root are refused, and the sizes are bounded before and after decompression.
export function readPackageTarball(archive: Uint8Array): Map<string, Uint8Array> {
  if (archive.byteLength > MAX_ARCHIVE_BYTES) throw unsafe("the archive is too large");
  let tar: Buffer;
  try {
    tar = gunzipSync(archive, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    const tooLarge = (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE";
    throw unsafe(tooLarge ? "the unpacked archive is too large" : "the archive is not gzip data");
  }
  // npm removes one gzip layer; a second one is not a tar archive.
  if (tar[0] === 0x1f && tar[1] === 0x8b) throw unsafe("the archive is not a tar archive");

  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();
  const root: { name?: string } = {};
  let entries = 0;
  let failure: ExecutionError | undefined;
  const fail = (error: unknown) => {
    failure ??= error instanceof ExecutionError ? error : unsafe("the archive is corrupt");
  };
  // PAX and GNU metadata headers give no entry event; the unpacked size limit bounds them.
  // Returns the path the body is stored under, or undefined to skip the body.
  const read = (entry: EntryData): string | undefined => {
    if (++entries > MAX_ENTRIES) throw unsafe("the archive has too many entries");
    const directory = entry.type === "Directory";
    if (!directory && !FILE_TYPES.has(entry.type)) {
      throw unsafe(errorMessage`${entryText(entry.path)} is a link or special file`);
    }
    // tar 8 drops the link target of an entry that is not a link; a reader that keeps it differs.
    if (entry.linkpath || entry.header.linkpath || entry.extended?.linkpath)
      throw unsafe(errorMessage`${entryText(entry.path)} has a link target`);
    if (directory) {
      const path = packagePath(entry.path, root, true);
      if (path !== "") directories.add(path);
      return undefined;
    }
    const path = packagePath(entry.path, root, false);
    if (files.has(path)) throw unsafe(errorMessage`${entryText(path)} appears twice`);
    files.set(path, new Uint8Array());
    return path;
  };
  // PAX records are parsed by their length, not split on newlines, so a value cannot hide a record.
  const parser = new Parser({
    onwarn: (code) => {
      // An archive without entries reads as no files, so the caller reports the missing package.json.
      if (code === "TAR_BAD_ARCHIVE" && entries === 0) return;
      fail(
        unsafe(
          code === "TAR_ENTRY_INVALID" ? "an archive header is corrupt" : "the archive is corrupt",
        ),
      );
    },
  });
  parser.push(tar);
  parser.end();
  let current: { path: string; chunks: Uint8Array[] } | undefined;
  let entryEnd = 0;
  let done = false;
  try {
    for (let event = parser.next(); event !== undefined; event = parser.next()) {
      if (event.type === "end") {
        done = true;
        break;
      }
      if (failure) break;
      if (event.type === "entry") {
        // At an entry event, parser.offset is the start of the entry's body.
        checkMetadata(tar, entryEnd, parser.offset - 512);
        if (!headerReadsOneWay(tar, parser.offset - 512)) {
          throw unsafe("a header can be read in two ways");
        }
        entryEnd = parser.offset + 512 * Math.ceil(event.entry.size / 512);
        const path = read(event.entry);
        if (path === undefined) event.entry.ignore = true;
        else current = { path, chunks: [] };
      } else if (event.type === "body") {
        current?.chunks.push(event.data);
      } else if (current) {
        files.set(current.path, new Uint8Array(Buffer.concat(current.chunks)));
        current = undefined;
      }
    }
  } catch (error) {
    fail(error);
  }
  if (failure) throw failure;
  if (!done) throw unsafe("the archive is corrupt");
  // Metadata after the last entry has no entry event that checks it. The parser's offset is after the
  // zero block that ends the archive, if there is one.
  const lastBlock = tar.subarray(Math.max(entryEnd, parser.offset - 512), parser.offset);
  const zeroBlock = lastBlock.every((byte) => byte === 0) ? lastBlock.length : 0;
  if (entries > 0) checkMetadata(tar, entryEnd, parser.offset - zeroBlock);
  // The parser stops at the first zero block; other readers may go on to entries after it.
  if (tar.subarray(parser.offset).some((byte) => byte !== 0)) {
    throw unsafe("the archive has data after its end");
  }
  const both = fileDirectoryConflict(files, directories);
  if (both !== undefined)
    throw unsafe(errorMessage`${entryText(both)} is both a file and a directory`);
  const collision = findCaseCollision([...files.keys(), ...directories]);
  if (collision !== undefined) {
    throw unsafe(errorMessage`${entryText(collision)} differs from another entry only in case`);
  }
  return files;
}
