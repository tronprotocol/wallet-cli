import { describe, it, expect, vi } from "vitest";
import { PassThrough, Readable } from "node:stream";
import { StreamManager } from "./index.js";
import { CommandDeadline } from "../../../../application/services/command-deadline.js";
import { DeadlineExpiredError } from "../../../../application/contracts/deadline.js";
import { AtomicFileStore } from "../../../outbound/persistence/fs/index.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function capture(output: "text" | "json", verbose = false) {
  const out: string[] = [];
  const err: string[] = [];
  const sm = new StreamManager(
    output,
    verbose,
    (s) => out.push(s),
    (s) => err.push(s),
  );
  return { sm, out, err };
}

describe("StreamManager", () => {
  it("writes result to stdout exactly once", () => {
    const { sm, out } = capture("json");
    sm.result("{}");
    expect(out).toEqual(["{}\n"]);
    expect(() => sm.result("{}")).toThrow(/more than once/);
  });

  it("routes diagnostics to stderr, never stdout", () => {
    const { sm, out, err } = capture("text");
    sm.diagnostic("info", "hello");
    expect(out).toEqual([]);
    expect(err).toEqual(["hello\n"]);
  });

  it("shows terminal controls in stderr text as visible escapes", () => {
    const { sm, err } = capture("text", true);
    const hostile = "a\u001b]0;PWNED\u0007\u001b[2J\u009b\u007f\tb\nc\u202e";
    sm.diagnostic("warn", hostile);
    sm.diagnostic("debug", hostile);
    sm.errorLine(hostile);
    const shown = "a\\x1b]0;PWNED\\x07\\x1b[2J\\x9b\\x7f\tb\nc<U+202E>";
    const oneLine = "a\\x1b]0;PWNED\\x07\\x1b[2J\\x9b\\x7f\tb\\nc<U+202E>";
    expect(err).toEqual([`warning: ${oneLine}\n`, `${shown}\n`, `${shown}\n`]);
  });

  it("keeps warnings verbatim for the JSON envelope", () => {
    const { sm, err } = capture("json");
    sm.diagnostic("warn", "a\u001b[2J");
    expect(sm.warnings()).toEqual(["a\u001b[2J"]);
    expect(err).toEqual([]);
  });

  it("debug diagnostics need verbose", () => {
    const v = capture("text", false);
    v.sm.diagnostic("debug", "d");
    expect(v.err).toEqual([]);

    const vv = capture("text", true);
    vv.sm.diagnostic("debug", "d");
    expect(vv.err).toEqual(["d\n"]);
  });

  it("captures warnings for meta.warnings; only prints them to stderr in text mode", () => {
    const j = capture("json");
    j.sm.diagnostic("warn", "careful");
    expect(j.err).toEqual([]);
    expect(j.sm.warnings()).toEqual(["careful"]);

    const t = capture("text");
    t.sm.diagnostic("warn", "careful");
    expect(t.err).toEqual(["warning: careful\n"]);
  });

  it("preserves structured warning codes in JSON and prints only the message in text mode", () => {
    const warning = { code: "owner_lockout", message: "local owner key is unavailable" };
    const j = capture("json");
    j.sm.diagnostic("warn", warning);
    expect(j.sm.warnings()).toEqual([warning]);
    expect(j.err).toEqual([]);

    const t = capture("text");
    t.sm.diagnostic("warn", warning);
    expect(t.err).toEqual(["warning: local owner key is unavailable\n"]);
  });

  it("event writes an intermediate frame as a plain line to stderr, never stdout", () => {
    const { sm, out, err } = capture("json");
    sm.event('{"type":"signed"}');
    expect(out).toEqual([]);
    expect(err).toEqual(['{"type":"signed"}\n']);
  });

  it("event skips a null frame and does not count against result()", () => {
    const { sm, out, err } = capture("json");
    sm.event(null);
    expect(err).toEqual([]);
    sm.event('{"type":"broadcasting"}');
    sm.result("{}");
    expect(out).toEqual(["{}\n"]);
    expect(err).toEqual(['{"type":"broadcasting"}\n']);
  });

  it("event writes even when debug diagnostics are disabled", () => {
    const { sm, err } = capture("text", false);
    sm.event("⧖ approve on your device");
    expect(err).toEqual(["⧖ approve on your device\n"]);
  });
});

describe("AtomicFileStore", () => {
  it("round-trips JSON and returns null for missing files", () => {
    const dir = mkdtempSync(join(tmpdir(), "afs-"));
    const fs = new AtomicFileStore();
    const p = join(dir, "nested", "data.json");
    expect(fs.readJson(p)).toBeNull();
    fs.writeJson(p, { a: 1 });
    expect(fs.readJson<{ a: number }>(p)).toEqual({ a: 1 });
    expect(readFileSync(p, "utf8")).toContain('"a": 1');
  });

  it("runs a critical section under a lock and releases it", () => {
    const dir = mkdtempSync(join(tmpdir(), "afs-"));
    const fs = new AtomicFileStore();
    const p = join(dir, "x.json");
    const r = fs.withLock(p, () => 42);
    expect(r).toBe(42);
    expect(fs.withLock(p, () => "ok")).toBe("ok");
  });

  it("steals a stale lock left by a dead process (no permanent brick)", () => {
    const dir = mkdtempSync(join(tmpdir(), "afs-"));
    const fs = new AtomicFileStore();
    const p = join(dir, "y.json");
    writeFileSync(`${p}.lock`, "999999999\n");
    const r = fs.withLock(p, () => "recovered", { timeoutMs: 2000 });
    expect(r).toBe("recovered");
  });
});

describe("StreamManager stdin", () => {
  const manager = (stdin: () => NodeJS.ReadableStream) =>
    new StreamManager(
      "json",
      false,
      () => {},
      () => {},
      stdin,
    );

  it("reads every chunk of stdin once, asynchronously", async () => {
    const sm = manager(() => Readable.from([Buffer.from("ab"), Buffer.from("c")]));
    await expect(sm.readStdinOnce(new AbortController().signal)).resolves.toBe("abc");
    await expect(sm.readStdinOnce(new AbortController().signal)).rejects.toThrow(
      "stdin already consumed",
    );
  });

  it("stops a stalled read when the command deadline expires", async () => {
    const stalled = new PassThrough();
    const sm = manager(() => stalled);
    const deadline = new CommandDeadline(20);
    await expect(sm.readStdinOnce(deadline.signal)).rejects.toBeInstanceOf(DeadlineExpiredError);
    expect(stalled.listenerCount("data")).toBe(0);
  });

  it("does not open stdin after expiry", async () => {
    const open = vi.fn(() => new PassThrough());
    const controller = new AbortController();
    controller.abort(new DeadlineExpiredError());
    await expect(manager(open).readStdinOnce(controller.signal)).rejects.toBeInstanceOf(
      DeadlineExpiredError,
    );
    expect(open).not.toHaveBeenCalled();
  });
});
