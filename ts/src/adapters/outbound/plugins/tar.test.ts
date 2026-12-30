import { describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { extractSync } from "tar";
import { paxPath, tarball, type TarEntry } from "../../../../test/plugins/tarball.js";
import { MAX_ARCHIVE_BYTES, MAX_ENTRIES, readPackageTarball } from "./tar.js";

const text = (bytes: Uint8Array | undefined) => Buffer.from(bytes ?? []).toString("utf8");

// The files that node-tar extraction writes from an archive, with npm's options.
function tarFiles(archive: Uint8Array): Map<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "wallet-cli-tar-"));
  try {
    writeFileSync(join(dir, "archive.tgz"), archive);
    extractSync({ file: join(dir, "archive.tgz"), cwd: dir, strip: 1, onwarn: () => {} });
    const files = new Map<string, string>();
    const walk = (at: string) => {
      for (const name of readdirSync(at)) {
        const path = join(at, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path !== join(dir, "archive.tgz"))
          files.set(path.slice(dir.length + 1), readFileSync(path, "hex"));
      }
    };
    walk(dir);
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hex = (files: Map<string, Uint8Array>) =>
  new Map([...files].map(([path, bytes]) => [path, Buffer.from(bytes).toString("hex")]));

// A raw tar header, for archives that the tarball helper cannot express.
function header(
  name: string,
  size: number,
  { type = "0", prefix = "", magic = "ustar\x0000" } = {},
): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, "utf8");
  block.write("0000644\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.fill(0x20, 148, 156);
  block.write(type, 156, 1, "ascii");
  block.write(magic, 257, "binary");
  block.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}

const padded = (body: Buffer) =>
  Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
const raw = (name: string, body: string, options?: Parameters<typeof header>[2]) =>
  Buffer.concat([header(name, Buffer.byteLength(body), options), padded(Buffer.from(body))]);
const ZERO = Buffer.alloc(512);

describe("readPackageTarball", () => {
  it("returns files by their path inside the package", () => {
    const files = readPackageTarball(
      tarball([
        { name: "package/", type: "5" },
        { name: "package/package.json", body: "{}" },
        { name: "package/dist/index.mjs", body: "export default 1;" },
        { name: "pax", type: "x", body: paxPath(`package/${"long/".repeat(30)}file.js`) },
        { name: "package/ignored-short-name", body: "long" },
      ]),
    );
    expect([...files.keys()]).toEqual([
      "package.json",
      "dist/index.mjs",
      `${"long/".repeat(30)}file.js`,
    ]);
    expect(text(files.get("dist/index.mjs"))).toBe("export default 1;");
  });

  it("reads the files that node-tar extracts", () => {
    const archive = tarball([
      { name: "package/", type: "5" },
      { name: "package/package.json", body: "{}" },
      { name: "package/dist/index.mjs", body: "export default 1;" },
      { name: "pax", type: "x", body: paxPath(`package/${"long/".repeat(30)}file.js`) },
      { name: "package/ignored-short-name", body: "long" },
      { name: "././@LongLink", type: "L", body: `package/${"gnu/".repeat(30)}file.js` },
      { name: "package/ignored-gnu-name", body: "gnu" },
    ]);
    expect(hex(readPackageTarball(archive))).toEqual(tarFiles(archive));
  });

  it("refuses an entry that follows a single zero block", () => {
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("package/index.mjs", "hidden"),
        ZERO,
        raw("package/index.mjs", "shown"),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("data after its end"),
      }),
    );
  });

  it("does not read the prefix field of a GNU header", () => {
    const gnu = { magic: "ustar  \0", prefix: "package" };
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("package/index.mjs", "shown", gnu),
        raw("index.mjs", "hidden", gnu),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("different top-level directories"),
      }),
    );
    expect(tarFiles(archive).get("index.mjs")).toBe(Buffer.from("shown").toString("hex"));
  });

  it("takes the size of an entry from its pax header", () => {
    const shown = Buffer.from("shown".padEnd(512, " "));
    const hidden = Buffer.from("hidden");
    const notes = header("package/NOTES.txt", hidden.length);
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("PaxHeader", "12 size=512\n", { type: "x" }),
        header("package/index.mjs", shown.length + notes.length + hidden.length),
        shown,
        notes,
        padded(hidden),
        ZERO,
        ZERO,
      ]),
    );
    const files = readPackageTarball(archive);
    expect(text(files.get("index.mjs"))).toBe(shown.toString());
    expect(hex(files)).toEqual(tarFiles(archive));
  });

  // A PAX record is "<length> <key>=<value>\n", and a value may hold a newline. npm's tar 7 splits
  // records on newlines and takes the "path" hidden in the comment value as a real record.
  it("refuses a pax comment that hides a path record", () => {
    const record = (key: string, value: string) => {
      const line = ` ${key}=${value}\n`;
      let length = line.length;
      while (`${length}${line}`.length !== length) length = `${length}${line}`.length;
      return `${length}${line}`;
    };
    const smuggle = (path: string) => {
      const line = `path=${path}`;
      return record("comment", `x\n${line.length + 4} ${line}`);
    };
    const benign = "export function register(){} // BENIGN\n";
    const smuggled = "export function register(){} // SMUGGLED\n";
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("PaxHeader", smuggle("package/dist/unused.mjs"), { type: "x" }),
        raw("package/dist/index.mjs", benign),
        raw("PaxHeader", smuggle("package/dist/index.mjs"), { type: "x" }),
        raw("package/dist/notes.txt", smuggled),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(
      refusal("a pax header can be read in two ways"),
    );
    expect(tarFiles(archive).get("dist/index.mjs")).toBe(Buffer.from(benign).toString("hex"));
  });

  // tar 8 skips the whole "032 " prefix and applies the path; tar 7 keeps " path" as an unknown key.
  it("refuses a pax record whose length is zero-padded", () => {
    const padded = (path: string) => {
      const line = ` path=${path}\n`;
      return `0${line.length + 3}${line}`;
    };
    expect(padded("package/dist/index.mjs")).toBe("032 path=package/dist/index.mjs\n");
    const benign = "export function register(){} // BENIGN\n";
    const smuggled = "export function register(){} // SMUGGLED\n";
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("PaxHeader", padded("package/dist/unused.mjs"), { type: "x" }),
        raw("package/dist/index.mjs", benign),
        raw("PaxHeader", padded("package/dist/index.mjs"), { type: "x" }),
        raw("package/dist/notes.mjs", smuggled),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(
      refusal("a pax header can be read in two ways"),
    );
    expect(tarFiles(archive).get("dist/index.mjs")).toBe(Buffer.from(smuggled).toString("hex"));
  });

  // tar 8 decodes "\xff" to a replacement character and cuts at the NUL; tar 7 then finds the
  // record longer than its prefix and drops it.
  it("refuses a pax path with an invalid UTF-8 byte after a NUL", () => {
    const line = Buffer.from("path=package/dist/index.mjs\0\xff\n", "latin1");
    const record = Buffer.concat([Buffer.from(`${line.length + 3} `), line]);
    expect(record.toString("latin1", 0, 3)).toBe(`${record.length} `);
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        header("PaxHeader", record.length, { type: "x" }),
        padded(record),
        raw("package/dist/unused.mjs", "x"),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(
      refusal("a pax header can be read in two ways"),
    );
  });

  // tar 8 cuts the name at the first NUL; tar 7 stops its cut at the newline and keeps it.
  it("refuses a ustar name with a newline after a NUL", () => {
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("package/dist/index.mjs\0x\n", "x"),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(refusal("a header can be read in two ways"));
  });

  it("refuses a GNU long name with a newline after a NUL", () => {
    const archive = tarball([
      { name: "package/package.json", body: "{}" },
      { name: "././@LongLink", type: "L", body: "package/dist/index.mjs\0x\n" },
      { name: "package/m", body: "x" },
    ]);
    expect(() => readPackageTarball(archive)).toThrow(
      refusal("a long name can be read in two ways"),
    );
  });

  // tar 7 reads the prefix only when the ustar version is "00".
  it("refuses a prefix in a ustar header of another version", () => {
    const version = { magic: "ustar\0  " };
    const read = (prefix: string) =>
      readPackageTarball(
        gzipSync(
          Buffer.concat([
            raw("package/package.json", "{}"),
            raw("package/index.mjs", "", { ...version, prefix }),
            ZERO,
            ZERO,
          ]),
        ),
      );
    expect(() => read("package/sub")).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("read in two ways"),
      }),
    );
    expect([...read("").keys()]).toEqual(["package.json", "index.mjs"]);
  });

  // npm's tar 7 refuses both headers, so it does not show the entry.
  it.each([
    ["is the sum of the bytes as signed numbers", 0xff, (sum: number) => sum - 256],
    ["fills all eight bytes of its field", 0, (sum: number) => sum],
  ])("refuses a header whose checksum %s", (_, uname, checksum) => {
    const block = header("package/index.mjs", 0);
    block[265] = uname;
    block.fill(0x20, 148, 156);
    const sum = checksum(block.reduce((total, byte) => total + byte, 0));
    block.write(sum.toString(8).padStart(uname ? 6 : 8, "0"), 148, "ascii");
    if (uname) block[154] = 0;
    const archive = gzipSync(Buffer.concat([raw("package/package.json", "{}"), block, ZERO, ZERO]));
    expect(() => readPackageTarball(archive)).toThrow(
      expect.objectContaining({ code: "plugin_invalid" }),
    );
  });

  // tar 7 refuses the long-name header and then reads its body as the header of index.mjs.
  it("refuses a signed checksum on a metadata header after the last entry", () => {
    const block = header("meta", 512, { type: "L" });
    block[265] = 0xff;
    block.fill(0x20, 148, 156);
    const sum = block.reduce((total, byte) => total + byte, 0) - 256;
    block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
    const hidden = header("package/index.mjs", 0);
    const archive = gzipSync(
      Buffer.concat([raw("package/package.json", "{}"), block, hidden, ZERO, ZERO]),
    );
    expect(() => readPackageTarball(archive)).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("read in two ways"),
      }),
    );
  });

  it.each([
    ["with", [ZERO, ZERO]],
    ["without", []],
  ])("accepts metadata after the last entry %s end blocks", (_, end) => {
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("meta", "package/long.mjs", { type: "L" }),
        ...end,
      ]),
    );
    expect([...readPackageTarball(archive).keys()]).toEqual(["package.json"]);
  });

  it("refuses a non-ASCII name", () => {
    const archive = tarball([
      { name: "package/package.json", body: "{}" },
      { name: "package/indéx.mjs", body: "x" },
    ]);
    expect(() => readPackageTarball(archive)).toThrow(refusal("a header can be read in two ways"));
  });

  it.each([
    ["a newline in an unknown key's value", "x", "27 example.note=a\n9 path=x\n"],
    ["a newline in a global header", "g", "22 comment=a\n9 path=x\n"],
  ])("refuses %s", (_label, type, body) => {
    const archive = gzipSync(
      Buffer.concat([
        raw("package/package.json", "{}"),
        raw("PaxHeader", body, { type }),
        raw("package/m", "x"),
        ZERO,
        ZERO,
      ]),
    );
    expect(() => readPackageTarball(archive)).toThrow(refusal("can be read in two ways"));
  });

  it("refuses a tar archive gzipped twice", () => {
    const inner = tarball([{ name: "package/package.json", body: "{}" }]);
    expect(() => readPackageTarball(gzipSync(inner))).toThrow(/not a tar archive/);
  });

  it.each([
    ["a parent path", { name: "package/../evil.js", body: "x" }],
    ["a nested parent path", { name: "package/dist/../../evil.js", body: "x" }],
    ["an absolute path", { name: "/etc/passwd", body: "x" }],
    ["a path through a pax header", { name: "pax", type: "x", body: paxPath("package/../x") }],
    ["a parent top-level directory", { name: "../package.json", body: "{}" }],
    ["a drive path", { name: "C:/package.json", body: "{}" }],
    [
      "a parent top-level directory in a pax header",
      { name: "pax", type: "x", body: paxPath("../package.json") },
    ],
    [
      "a parent top-level directory in a GNU long name",
      { name: "././@LongLink", type: "L", body: "../package.json" },
    ],
  ])("refuses %s", (_label, entry: TarEntry) => {
    const entries =
      entry.type === "x" || entry.type === "L"
        ? [entry, { name: "package/ok", body: "x" }]
        : [entry];
    expect(() => readPackageTarball(tarball(entries))).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("leaves the package root"),
      }),
    );
  });

  it.each([
    ["a symlink", "2", "/etc/passwd"],
    ["a hard link", "1", "/etc/passwd"],
    ["a character device", "3", undefined],
    ["a fifo", "6", undefined],
  ])("refuses %s", (_label, type, linkName) => {
    expect(() => readPackageTarball(tarball([{ name: "package/link", type, linkName }]))).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("link or special file"),
      }),
    );
  });

  it("refuses data that is not gzip, a corrupt header and a duplicate entry", () => {
    expect(() => readPackageTarball(new Uint8Array([1, 2, 3]))).toThrow(/not gzip data/);
    const corrupt = Buffer.alloc(1536);
    corrupt.write("package/a", 0);
    expect(() => readPackageTarball(gzipSync(corrupt))).toThrow(/header is corrupt/);
    expect(() =>
      readPackageTarball(
        tarball([
          { name: "package/a", body: "1" },
          { name: "package/a", body: "2" },
        ]),
      ),
    ).toThrow(/appears twice/);
  });

  it("refuses an archive over the size limits before and after decompression", () => {
    expect(() => readPackageTarball(new Uint8Array(MAX_ARCHIVE_BYTES + 1))).toThrow(/too large/);
    const bomb = tarball([{ name: "package/zeros", body: new Uint8Array(65 * 1024 * 1024) }]);
    expect(bomb.length).toBeLessThan(MAX_ARCHIVE_BYTES);
    expect(() => readPackageTarball(bomb)).toThrow(/unpacked archive is too large/);
  });

  it("refuses entries under different top-level directories", () => {
    expect(() =>
      readPackageTarball(
        tarball([
          { name: "package/package.json", body: "{}" },
          { name: "other/dist/index.mjs", body: "export default 1;" },
        ]),
      ),
    ).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: expect.stringContaining("different top-level directories"),
      }),
    );
  });

  const pkg: TarEntry = { name: "package/package.json", body: "{}" };
  const refusal = (message: string) =>
    expect.objectContaining({ code: "plugin_invalid", message: expect.stringContaining(message) });

  it.each([
    [
      "a file, then a directory at its path",
      [
        { name: "package/a", body: "parent" },
        { name: "package/a/", type: "5" },
        { name: "package/a/b", body: "child" },
      ],
    ],
    [
      "a file, then a file below it",
      [
        { name: "package/a", body: "parent" },
        { name: "package/a/b", body: "child" },
      ],
    ],
    [
      "a file, then a file at its parent",
      [
        { name: "package/a/b", body: "child" },
        { name: "package/a", body: "parent" },
      ],
    ],
    [
      "a directory, then a file at its path",
      [
        { name: "package/a/", type: "5" },
        { name: "package/a", body: "parent" },
      ],
    ],
  ])("refuses %s", (_label, entries: TarEntry[]) => {
    expect(() => readPackageTarball(tarball([pkg, ...entries]))).toThrow(
      refusal('archive entry "a" is both a file and a directory'),
    );
  });

  it("accepts a directory that appears twice", () => {
    const archive = tarball([
      pkg,
      { name: "package/a/", type: "5" },
      { name: "package/a/b", body: "child" },
      { name: "package/a/", type: "5" },
    ]);
    expect(hex(readPackageTarball(archive))).toEqual(tarFiles(archive));
  });

  it("refuses more than the entry limit of files", () => {
    const entries = Array.from({ length: MAX_ENTRIES }, (_, i): TarEntry => ({
      name: `package/${i}`,
      body: "",
    }));
    expect(() => readPackageTarball(tarball([pkg, ...entries]))).toThrow(
      refusal("too many entries"),
    );
  });

  it.each([
    ["two pax headers", { name: "PaxHeader", type: "x", body: "12 size=512\n" }],
    ["two GNU long names", { name: "././@LongLink", type: "L", body: "package/long" }],
  ])("refuses %s for one entry", (_label, meta: TarEntry) => {
    const archive = tarball([pkg, meta, meta, { name: "package/m", body: "x" }]);
    expect(() => readPackageTarball(archive)).toThrow(refusal("the archive is corrupt"));
  });

  it.each(["x", "g", "L", "K", "X"])(
    "adds no files for more empty %s headers than the entry limit",
    (type) => {
      const empty = Array.from({ length: MAX_ENTRIES + 1 }, (): TarEntry => ({ name: "m", type }));
      const archive = tarball([pkg, ...empty]);
      expect([...readPackageTarball(archive).keys()]).toEqual(["package.json"]);
      expect([...tarFiles(archive).keys()]).toEqual(["package.json"]);
    },
  );

  it("reads exactly the entry limit of files", () => {
    const files = Array.from({ length: MAX_ENTRIES - 1 }, (_, i): TarEntry => ({
      name: `package/${i}`,
      body: "",
    }));
    expect(readPackageTarball(tarball([pkg, ...files])).size).toBe(MAX_ENTRIES);
  });

  it("refuses metadata over node-tar's size limit", () => {
    const archive = tarball([
      pkg,
      { name: "PaxHeader", type: "x", body: paxPath(`package/${"x".repeat(1024 * 1024)}`) },
      { name: "package/short", body: "short" },
    ]);
    expect(() => readPackageTarball(archive)).toThrow(refusal("the archive is corrupt"));
  });

  it.each([
    ["a sparse file", "package/sparse", "S"],
    ["an unknown type", "package/other", "Z"],
    ["an old GNU long name", "package/old", "N"],
    ["an ignored type under another top-level directory", "other/sparse", "S"],
  ])("refuses %s", (_label, name, type) => {
    expect(() => readPackageTarball(tarball([pkg, { name, type, body: "x" }]))).toThrow(
      refusal("link or special file"),
    );
  });

  it.each([
    ["a deep path", `package/${"a/".repeat(20_000)}index.mjs`],
    ["a long first component", `package/${"x".repeat(400_000)}/${"a/".repeat(800)}index.mjs`],
  ])("refuses %s quickly", (_label, path) => {
    const archive = tarball([
      pkg,
      { name: "pax", type: "x", body: paxPath(path) },
      { name: "package/m", body: "x" },
    ]);
    const started = performance.now();
    expect(() => readPackageTarball(archive)).toThrow(refusal("is not allowed"));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ["a drive path after the top-level directory", "package/C:/index.mjs"],
    ["a drive-relative path after the top-level directory", "package/C:index.mjs"],
    ["a colon", "package/a:b.mjs"],
    ["a space", "package/a b.mjs"],
    ["a trailing dot", "package/index.mjs."],
    ["a Windows device name", "package/dist/con.mjs"],
    ["more than 1,024 components", `package/${"a/".repeat(1_025)}index.mjs`],
    ["more than the component limit", `package/${"a/".repeat(32)}index.mjs`],
    ["more than the length limit", `package/${"a".repeat(256)}`],
  ])("refuses %s", (_label, path) => {
    // The pax helper counts characters, not bytes, so short paths go in the header itself.
    const long = path.length > 100;
    const archive = tarball([
      pkg,
      ...(long ? [{ name: "pax", type: "x", body: paxPath(path) }] : []),
      { name: long ? "package/m" : path, body: "x" },
    ]);
    const inside = path.slice("package/".length);
    const shown =
      inside.length > 200
        ? `"${inside.slice(0, 200)}"... (${inside.length} characters)`
        : `"${inside}"`;
    expect(() => readPackageTarball(archive)).toThrow(
      refusal(`${shown} has a path that is not allowed`),
    );
  });

  it.each([
    ["files", "index.mjs", "INDEX.MJS"],
    ["a file and a directory", "lib/a.mjs", "LIB/b.mjs"],
  ])("refuses %s whose paths differ only in case", (_label, first, second) => {
    const archive = tarball([
      pkg,
      { name: `package/${first}`, body: "1" },
      { name: `package/${second}`, body: "2" },
    ]);
    expect(() => readPackageTarball(archive)).toThrow(
      refusal("differs from another entry only in case"),
    );
  });

  it("accepts an ordinary nested path", () => {
    const archive = tarball([
      pkg,
      { name: "package/docs/commands/install.md", body: "# install" },
      { name: "package/@scope/a-b_c+d.1.mjs", body: "x" },
    ]);
    expect(hex(readPackageTarball(archive))).toEqual(tarFiles(archive));
  });

  it.each([
    ["a pax header", { name: "pax", type: "x", body: "19 linkpath=../foo\n" }],
    ["a GNU long link name", { name: "././@LongLink", type: "K", body: "../foo\0" }],
  ])("refuses a file whose link target is set by %s", (_label, meta: TarEntry) => {
    const archive = tarball([pkg, meta, { name: "package/index.mjs", body: "shown" }]);
    expect(() => readPackageTarball(archive)).toThrow(
      refusal('archive entry "package/index.mjs" has a link target'),
    );
    expect([...tarFiles(archive).keys()]).toEqual(["index.mjs", "package.json"]);
  });

  it("refuses a directory whose link target is set by a pax header", () => {
    const archive = tarball([
      pkg,
      { name: "pax", type: "x", body: "19 linkpath=../foo\n" },
      { name: "package/lib/", type: "5" },
    ]);
    expect(() => readPackageTarball(archive)).toThrow(refusal('"package/lib/" has a link target'));
  });
});
