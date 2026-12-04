import { describe, expect, it, vi } from "vitest";
import { PluginSigning } from "./plugin-signing.js";
import { barBroadcasts } from "../broadcast-guard.js";
import type { TransactionScope } from "../../contracts/execution-scope.js";
import type { NetworkDescriptor } from "../../../domain/types/index.js";

const NETWORK = { id: "tron:1", family: "tron", chainId: "1" } as NetworkDescriptor;
const scope = { activeAccount: "wlt_a" } as TransactionScope;

describe("PluginSigning", () => {
  it("resolves the signer of the active account and signs as a service payload", async () => {
    const signer = { address: "TOWNER" };
    const signers = { assertCanSign: vi.fn(), resolve: vi.fn(() => signer) };
    const signing = { sign: vi.fn(async () => ({ signature: "0x1" })) };
    const plugin = new PluginSigning(signers as never, signing as never);
    const payload = { kind: "typed-data" as const, typedData: {} as never };

    await plugin.sign(scope, { network: NETWORK, family: "tron", payload });

    expect(signers.resolve).toHaveBeenCalledWith("wlt_a", "tron");
    expect(signing.sign).toHaveBeenCalledWith(scope, {
      network: NETWORK,
      origin: "service",
      signer,
      payload,
    });
    expect(plugin.signerAddress("wlt_a", "tron")).toBe("TOWNER");
    plugin.assertCanSign("wlt_a", "tron");
    expect(signers.assertCanSign).toHaveBeenCalledWith("wlt_a", "tron");
  });

  it.each(["--dry-run", "--build-only"])(
    "refuses before resolving a signer during %s",
    async (flag) => {
      const signers = { assertCanSign: vi.fn(), resolve: vi.fn() };
      const signing = { sign: vi.fn() };
      const plugin = new PluginSigning(signers as never, signing as never);
      const payload = { kind: "message" as const, message: "hello" } as never;

      await barBroadcasts(`x402 pay ${flag}`, async () => {
        await expect(
          plugin.sign(scope, { network: NETWORK, family: "tron", payload }),
        ).rejects.toMatchObject({
          code: "dry_run_violation",
          message: expect.stringContaining(`x402 pay ${flag} reached the signing path`),
        });
      });
      expect(signers.assertCanSign).not.toHaveBeenCalled();
      expect(signers.resolve).not.toHaveBeenCalled();
      expect(signing.sign).not.toHaveBeenCalled();
    },
  );
});
