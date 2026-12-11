import { describe, it, expect, vi } from "vitest";
import { SecretResolver } from "./index.js";
import { Prompter, type PromptBackend, type KeyEvent } from "../prompt/index.js";
import { StreamManager } from "../../stream/index.js";
import { exitCodeOf, normalizeCliError } from "../../output/errors.js";

const tty = vi.hoisted(() => ({ stdin: false }));
vi.mock("node:tty", () => ({ isatty: (fd: number) => fd === 0 && tty.stdin }));

const SIGNAL = new AbortController().signal;

function streams(stdin = ""): StreamManager {
  const sm = new StreamManager(
    "text",
    false,
    () => {},
    () => {},
  );
  vi.spyOn(sm, "readStdinOnce").mockResolvedValue(stdin);
  return sm;
}

class Backend implements PromptBackend {
  constructor(
    private answers: string[],
    private tty = true,
  ) {}
  isTTY() {
    return this.tty;
  }
  async question() {
    return this.answers.shift() ?? "";
  }
  async readKey(): Promise<KeyEvent> {
    return { name: "return" };
  }
  write() {}
  beginRaw() {}
  endRaw() {}
}

const PW = "Abcdef1!";

describe("resolveSecret (TTY-only)", () => {
  it("prompts (hidden) and validates the mnemonic, retrying until valid", async () => {
    const valid = "legal winner thank year wave sausage worth useful legal winner thank yellow";
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend(["bad phrase", valid])));
    expect(await r.resolveSecret("mnemonic")).toBe(valid);
  });
  it("prompts (hidden) and validates a private key, retrying until valid", async () => {
    const k = "a".repeat(64);
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend(["zzz", k])));
    expect(await r.resolveSecret("privateKey")).toBe(k);
  });
  it("errors with tty_required when there is no terminal", async () => {
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend([], false)));
    await expect(r.resolveSecret("mnemonic")).rejects.toMatchObject({ code: "tty_required" });
  });
});

describe("primePassword", () => {
  it("set mode prompts with confirm + policy, then masterPassword() returns it", async () => {
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend(["weak", PW, PW])));
    await r.primePassword({ mode: "set" });
    expect(r.masterPassword()).toBe(PW);
  });
  it("verify mode re-prompts until verify() passes", async () => {
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend(["nope", PW])));
    await r.primePassword({ mode: "verify", verify: (pw) => pw === PW });
    expect(r.masterPassword()).toBe(PW);
  });
  it("set mode via --password-stdin enforces policy (weak_password)", async () => {
    const r = new SecretResolver(
      streams("weak\n"),
      { password: "-" },
      new Prompter(new Backend([])),
    );
    await r.loadStdin(SIGNAL);
    await expect(r.primePassword({ mode: "set" })).rejects.toMatchObject({ code: "weak_password" });
  });
  it("verify mode via --password-stdin just caches", async () => {
    const r = new SecretResolver(
      streams(PW + "\n"),
      { password: "-" },
      new Prompter(new Backend([])),
    );
    await r.loadStdin(SIGNAL);
    await r.primePassword({ mode: "verify", verify: () => true });
    expect(r.masterPassword()).toBe(PW);
  });
  it("verify mode via --password-stdin rejects a wrong password", async () => {
    const r = new SecretResolver(
      streams("wrong\n"),
      { password: "-" },
      new Prompter(new Backend([])),
    );
    await r.loadStdin(SIGNAL);
    await expect(
      r.primePassword({ mode: "verify", verify: (pw) => pw === PW }),
    ).rejects.toMatchObject({ code: "auth_failed" });
  });
  it("no source and no TTY → auth_required", async () => {
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend([], false)));
    await expect(r.primePassword({ mode: "verify", verify: () => true })).rejects.toMatchObject({
      code: "auth_required",
    });
  });
});

describe("hasMasterPassword", () => {
  it("hasMasterPassword is false with no source/primed even under a TTY (lazy guard must fail fast)", () => {
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend([], true)));
    expect(r.hasMasterPassword()).toBe(false);
  });
});

describe("clearPrimed (CP-08)", () => {
  it("drops the cached password so it is no longer readable", async () => {
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend([PW, PW])));
    await r.primePassword({ mode: "set" });
    expect(r.masterPassword()).toBe(PW);

    r.clearPrimed();

    expect(r.hasMasterPassword()).toBe(false);
    expect(() => r.masterPassword()).toThrow();
  });
});

describe("primePassword reuses an already-primed password", () => {
  it("does not prompt again when the password is already primed", async () => {
    const backend = new Backend([PW]);
    const r = new SecretResolver(streams(), {}, new Prompter(backend));

    await r.primePassword({ mode: "verify", verify: (pw) => pw === PW });
    await r.primePassword({ mode: "verify", verify: (pw) => pw === PW });

    expect(r.masterPassword()).toBe(PW);
  });

  it("re-prompts when the primed password does not satisfy the caller's check", async () => {
    const OTHER = "Zyxwvu9!";
    const r = new SecretResolver(streams(), {}, new Prompter(new Backend([PW, OTHER])));

    await r.primePassword({ mode: "verify", verify: (pw) => pw === PW });
    await r.primePassword({ mode: "verify", verify: (pw) => pw === OTHER });

    expect(r.masterPassword()).toBe(OTHER);
  });
});

describe("SecretResolver --api-key-stdin", () => {
  it("reads the key from stdin once, before the synchronous read", async () => {
    const sm = streams("sk-test\n");
    const r = new SecretResolver(sm, { apiKey: "-" });
    expect(() => r.read("apiKey")).toThrow("no data available on stdin");
    await r.loadStdin(SIGNAL);
    await r.loadStdin(SIGNAL);
    expect(r.read("apiKey")).toBe("sk-test");
    expect(sm.readStdinOnce).toHaveBeenCalledTimes(1);
  });

  it("does not touch stdin when no secret comes from it", async () => {
    const sm = streams("ignored");
    await new SecretResolver(sm, {}).loadStdin(SIGNAL);
    expect(sm.readStdinOnce).not.toHaveBeenCalled();
  });
});

describe("SecretResolver --password-stdin on a terminal", () => {
  it("fails with invalid_option before reading stdin", async () => {
    tty.stdin = true;
    try {
      const sm = streams(PW);
      const r = new SecretResolver(sm, { password: "-" });
      const error = await r.loadStdin(SIGNAL).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: "invalid_option" });
      expect((error as Error).message).toContain("stdin is a terminal");
      expect(exitCodeOf(normalizeCliError(error))).toBe(2);
      expect(sm.readStdinOnce).not.toHaveBeenCalled();
    } finally {
      tty.stdin = false;
    }
  });

  it("keeps reading the API key from a terminal", async () => {
    tty.stdin = true;
    try {
      const sm = streams("sk-test\n");
      const r = new SecretResolver(sm, { apiKey: "-" });
      await r.loadStdin(SIGNAL);
      expect(r.read("apiKey")).toBe("sk-test");
    } finally {
      tty.stdin = false;
    }
  });

  it("reads a piped password", async () => {
    const r = new SecretResolver(streams(PW + "\n"), { password: "-" });
    await r.loadStdin(SIGNAL);
    expect(r.masterPassword()).toBe(PW);
  });
});
