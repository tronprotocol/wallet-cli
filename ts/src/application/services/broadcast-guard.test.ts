import { describe, expect, it } from "vitest";
import { assertBroadcastAllowed, assertSigningAllowed, barBroadcasts } from "./broadcast-guard.js";

describe("broadcast guard", () => {
  it("allows broadcasting outside a barred section", () => {
    expect(() => assertBroadcastAllowed()).not.toThrow();
  });

  it("rejects a broadcast attempted inside a barred section", async () => {
    await barBroadcasts("tx broadcast --dry-run", async () => {
      expect(() => assertBroadcastAllowed()).toThrowError(/dry run|reached the broadcast path/i);
    });
  });

  it("names the caller so the report says which command misbehaved", async () => {
    await barBroadcasts("tx broadcast --dry-run", async () => {
      try {
        assertBroadcastAllowed();
        expect.unreachable("the guard should have thrown");
      } catch (e) {
        expect((e as Error).message).toContain("tx broadcast --dry-run");
        expect((e as { code?: string }).code).toBe("dry_run_violation");
      }
    });
  });

  it("lifts the bar once the section returns", async () => {
    await barBroadcasts("tx broadcast --dry-run", async () => {});
    expect(() => assertBroadcastAllowed()).not.toThrow();
  });

  it("lifts the bar when the section throws", async () => {
    await expect(
      barBroadcasts("tx broadcast --dry-run", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(() => assertBroadcastAllowed()).not.toThrow();
  });

  it("bars signing inside a barred section and allows it outside", async () => {
    expect(() => assertSigningAllowed()).not.toThrow();
    await barBroadcasts("x402 pay --build-only", async () => {
      expect(() => assertSigningAllowed()).toThrowError(
        /x402 pay --build-only reached the signing path; nothing was signed/,
      );
    });
    expect(() => assertSigningAllowed()).not.toThrow();
  });
});
