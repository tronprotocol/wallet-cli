// Reads an npm package tarball (gzip + tar) in memory, without writing anything to disk.
import { gunzipSync } from "node:zlib";
import { Parser, type ReadEntry } from "tar";
import { ExecutionError } from "../../../domain/errors/index.js";
import {
  findCaseCollision,
  isPackagePath,
  isPluginFilePath,
} from "../../../domain/plugins/index.js";

export const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES = 10_000;

const FILE_TYPES = new Set(["File", "OldFile", "ContiguousFile"]);

function unsafe(message: string): ExecutionError {
  return new ExecutionError("plugin_invalid", `invalid plugin package: ${message}`);
}

// npm packs every file under one top-level directory, normally `package/`. The whole path is
// validated first; then that directory, which every entry must share, is removed.
function packagePath(raw: string, root: { name?: string }, directory: boolean): string {
  const path = directory ? raw.replace(/\/+$/, "") : raw;
  if (!isPackagePath(path)) throw unsafe(`archive entry "${raw}" leaves the package root`);
  const slash = path.indexOf("/");
  const top = slash === -1 ? path : path.slice(0, slash);
  root.name ??= top;
  if (top !== root.name) throw unsafe(`archive entries lie under different top-level directories`);
  if (slash === -1 && !directory)
    throw unsafe(`archive entry "${raw}" is outside the package directory`);
  if (slash === -1) return "";
  const inside = path.slice(slash + 1);
  if (!isPluginFilePath(inside))
    throw unsafe(`archive entry "${inside}" has a path that is not allowed`);
  return inside;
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
  // node-tar would gunzip a second layer that npm's single pass leaves undecoded.
  if (tar[0] === 0x1f && tar[1] === 0x8b) throw unsafe("the archive is not a tar archive");

  const files = new Map<string, Uint8Array>();
  const directories = new Set<string>();
  const root: { name?: string } = {};
  let entries = 0;
  let failure: ExecutionError | undefined;
  let done = false;
  const fail = (error: unknown) => {
    failure ??= error instanceof ExecutionError ? error : unsafe("the archive is corrupt");
  };
  // Metadata headers with an empty body emit no event; the unpacked size limit bounds them.
  const count = () => {
    if (++entries > MAX_ENTRIES) fail(unsafe("the archive has too many entries"));
  };
  const read = (entry: ReadEntry) => {
    count();
    if (failure) return entry.resume();
    try {
      if (entry.type === "Directory") {
        const path = packagePath(entry.path, root, true);
        if (path !== "") directories.add(path);
        return entry.resume();
      }
      if (!FILE_TYPES.has(entry.type)) {
        throw unsafe(`archive entry "${entry.path}" is a link or special file`);
      }
      const path = packagePath(entry.path, root, false);
      if (files.has(path)) throw unsafe(`archive entry "${path}" appears twice`);
      const chunks: Buffer[] = [];
      files.set(path, new Uint8Array());
      entry.on("data", (chunk: Buffer) => chunks.push(chunk));
      entry.on("end", () => files.set(path, new Uint8Array(Buffer.concat(chunks))));
    } catch (error) {
      fail(error);
      entry.resume();
    }
  };
  // npm reads packages with node-tar; a second tar parser would let one tarball be two packages.
  const parser = new Parser({
    zstd: false,
    brotli: false,
    onReadEntry: read,
    onwarn: (code) => {
      // An archive without entries reads as no files, so the caller reports the missing package.json.
      if (code === "TAR_BAD_ARCHIVE" && entries === 0) return;
      fail(
        unsafe(
          code === "TAR_ENTRY_INVALID" ? "an archive header is corrupt" : "the archive is corrupt",
        ),
      );
    },
    ondone: () => {
      done = true;
    },
  });
  parser.on("meta", count);
  // Metadata over node-tar's size limit is skipped by npm as well; other ignored entries are types
  // that npm does not install, which the type rule refuses.
  parser.on("ignoredEntry", (entry: ReadEntry) => {
    if (entry.meta) count();
    else read(entry);
  });
  parser.on("error", fail);
  parser.end(tar);
  if (failure) throw failure;
  if (!done) throw unsafe("the archive is corrupt");
  const both = fileDirectoryConflict(files, directories);
  if (both !== undefined) throw unsafe(`archive entry "${both}" is both a file and a directory`);
  const collision = findCaseCollision([...files.keys(), ...directories]);
  if (collision !== undefined) {
    throw unsafe(`archive entry "${collision}" differs from another entry only in case`);
  }
  return files;
}
