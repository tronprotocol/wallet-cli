import { describe, it, expect, vi, afterEach } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AtomicFileStore } from "./index.js";

const hooks = vi.hoisted(() => ({ beforeOpen: undefined as ((path: string) => void) | undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    openSync: ((path: string, ...rest: unknown[]) => {
      hooks.beforeOpen?.(String(path));
      return (fs.openSync as (...args: unknown[]) => number)(path, ...rest);
    }) as typeof fs.openSync,
  };
});

afterEach(() => {
  hooks.beforeOpen = undefined;
});

function deadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  return child.pid!;
}

function lockedPath() {
  const path = join(mkdtempSync(join(tmpdir(), "wcli-lock-")), "wallets.json");
  return { path, lock: `${path}.lock`, guard: `${path}.lock.takeover` };
}

describe("AtomicFileStore.withLock ownership", () => {
  it("records its pid and a nonce while held, and removes the lock afterwards", () => {
    const { path, lock } = lockedPath();
    let held = "";
    new AtomicFileStore().withLock(path, () => {
      held = readFileSync(lock, "utf8");
    });
    expect(held).toMatch(new RegExp(`^${process.pid}\\n[0-9a-f]{32}\\n$`));
    expect(existsSync(lock)).toBe(false);
  });

  it("takes over the lock of a dead process and leaves no takeover guard", () => {
    const { path, lock, guard } = lockedPath();
    writeFileSync(lock, `${deadPid()}\nold\n`);
    const fn = vi.fn();
    new AtomicFileStore().withLock(path, fn, { timeoutMs: 100 });
    expect(fn).toHaveBeenCalledOnce();
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(guard)).toBe(false);
  });

  it("does not remove a lock that another process took over after the dead owner was seen", () => {
    const { path, lock } = lockedPath();
    writeFileSync(lock, `${deadPid()}\nold\n`);
    const winner = `${process.pid}\nwinner\n`;
    // Another process replaces the dead lock between this process's check and its takeover.
    hooks.beforeOpen = (opened) => {
      if (!opened.endsWith(".takeover")) return;
      hooks.beforeOpen = undefined;
      unlinkSync(lock);
      writeFileSync(lock, winner);
    };
    const fn = vi.fn();
    expect(() => new AtomicFileStore().withLock(path, fn, { timeoutMs: 50 })).toThrow(
      /timed out acquiring lock/,
    );
    expect(fn).not.toHaveBeenCalled();
    expect(readFileSync(lock, "utf8")).toBe(winner);
  });

  it("does not take over while another process holds the takeover guard, and names the guard", () => {
    const { path, lock, guard } = lockedPath();
    writeFileSync(lock, `${deadPid()}\nold\n`);
    writeFileSync(guard, `${process.pid}\nguard\n`);
    expect(() => new AtomicFileStore().withLock(path, () => {}, { timeoutMs: 50 })).toThrow(
      `delete ${lock} and ${guard} and retry`,
    );
    expect(existsSync(lock)).toBe(true);
  });

  it("releases only its own lock, not one that replaced it", () => {
    const { path, lock } = lockedPath();
    const other = `${process.pid}\nother\n`;
    new AtomicFileStore().withLock(path, () => {
      unlinkSync(lock);
      writeFileSync(lock, other);
    });
    expect(readFileSync(lock, "utf8")).toBe(other);
  });

  it("never takes over a lock that names no owner, however old, and reports its path", () => {
    const { path, lock } = lockedPath();
    writeFileSync(lock, "");
    const dayAgo = new Date(Date.now() - 86_400_000);
    utimesSync(lock, dayAgo, dayAgo);
    const fn = vi.fn();
    expect(() => new AtomicFileStore().withLock(path, fn, { timeoutMs: 50 })).toThrow(
      `timed out acquiring lock ${lock}, which names no owner process; if no wallet-cli command is running, delete ${lock} and retry`,
    );
    expect(fn).not.toHaveBeenCalled();
    expect(existsSync(lock)).toBe(true);
  });
});
