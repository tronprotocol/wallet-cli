import { describe, expect, it, vi } from "vitest";
import { PluginSigning } from "./plugin-signing.js";
import { barBroadcasts } from "../broadcast-guard.js";
import type { TransactionScope } from "../../contracts/execution-scope.js";
import type { NetworkDescriptor, TypedDataPayload } from "../../../domain/types/index.js";
import { TypedDataEncoder } from "ethers";
import { evmSignStrategy } from "../../../adapters/outbound/chain/evm/signing-strategy.js";
import { tronSignStrategy } from "../../../adapters/outbound/chain/tron/signing-strategy.js";

const NETWORK = { id: "tron:1", family: "tron", chainId: "1" } as NetworkDescriptor;
const EVM_NETWORK = { id: "eip155:1", family: "evm", chainId: "1" } as NetworkDescriptor;
const scope = { activeAccount: "wlt_a" } as TransactionScope;
const PK = "0x0000000000000000000000000000000000000000000000000000000000000001";

const MAIL_TYPES = {
  Mail: [
    { name: "from", type: "Person" },
    { name: "contents", type: "string" },
  ],
  Person: [{ name: "name", type: "string" }],
};
const MAIL = { from: { name: "Ada" }, contents: "hi" };
const typedData = (extra: Partial<TypedDataPayload> = {}): TypedDataPayload => ({
  domain: { name: "Probe" },
  types: MAIL_TYPES,
  message: MAIL,
  ...extra,
});

function recording() {
  const signers = { assertCanSign: vi.fn(), resolve: vi.fn(() => ({ address: "T1" })) };
  const signing = { sign: vi.fn(async () => ({ signature: "0x1" })) };
  return { signers, signing, plugin: new PluginSigning(signers as never, signing as never) };
}

describe("PluginSigning", () => {
  it("resolves the signer of the active account and signs as a service payload", async () => {
    const signer = { address: "TOWNER" };
    const signers = { assertCanSign: vi.fn(), resolve: vi.fn(() => signer) };
    const signing = { sign: vi.fn(async () => ({ signature: "0x1" })) };
    const plugin = new PluginSigning(signers as never, signing as never);
    const payload = { kind: "typed-data" as const, typedData: typedData({ primaryType: "Mail" }) };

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

  describe.each([
    ["tron", EVM_NETWORK],
    ["evm", NETWORK],
  ] as const)("a %s request for a network of the other family", (family, network) => {
    it.each([
      { kind: "transaction" as const, transaction: {} as never },
      { kind: "message" as const, message: "hello" },
      { kind: "typed-data" as const, typedData: typedData() },
    ])("is refused before signer resolution for a $kind payload", async (payload) => {
      const { signers, signing, plugin } = recording();
      await expect(plugin.sign(scope, { network, family, payload } as never)).rejects.toMatchObject(
        { code: "family_mismatch" },
      );
      expect(signers.assertCanSign).not.toHaveBeenCalled();
      expect(signers.resolve).not.toHaveBeenCalled();
      expect(signing.sign).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["an undeclared", "Ghost"],
    ["a nested", "Person"],
  ])("refuses %s typed-data root before any signer runs", async (_label, primaryType) => {
    const { signers, signing, plugin } = recording();
    const payload = { kind: "typed-data" as const, typedData: typedData({ primaryType }) };
    await expect(
      plugin.sign(scope, { network: NETWORK, family: "tron", payload }),
    ).rejects.toMatchObject({ code: "invalid_value" });
    expect(signers.resolve).not.toHaveBeenCalled();
    expect(signing.sign).not.toHaveBeenCalled();
  });

  describe.each([
    ["tron", NETWORK, tronSignStrategy],
    ["evm", EVM_NETWORK, evmSignStrategy],
  ] as const)("%s typed-data receipt", (family, network, strategy) => {
    // A software signer over the payload the signing entry receives.
    function softwarePlugin() {
      const signers = { assertCanSign: vi.fn(), resolve: vi.fn(() => ({ address: "T1" })) };
      const signing = {
        sign: vi.fn(
          async (_scope: unknown, request: { payload: { typedData: TypedDataPayload } }) =>
            strategy.signTypedData(PK, request.payload.typedData),
        ),
      };
      return new PluginSigning(signers as never, signing as never);
    }
    const mailDigest = TypedDataEncoder.hash({ name: "Probe" }, MAIL_TYPES, MAIL);

    it.each([
      [
        "an explicit root beside an unrelated struct",
        { primaryType: "Mail", types: { ...MAIL_TYPES, Other: [{ name: "x", type: "uint256" }] } },
      ],
      ["an inferred root", {}],
    ])("names the signed root for %s", async (_label, extra) => {
      const payload = { kind: "typed-data" as const, typedData: typedData(extra) };
      const signed = await softwarePlugin().sign(scope, { network, family, payload });
      expect(signed).toMatchObject({ primaryType: "Mail", digest: mailDigest });
    });
  });
});
