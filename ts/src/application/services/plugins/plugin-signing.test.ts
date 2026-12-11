import { describe, expect, it, vi } from "vitest";
import { PluginSigning } from "./plugin-signing.js";
import { barBroadcasts } from "../broadcast-guard.js";
import type { TransactionScope } from "../../contracts/execution-scope.js";
import type { NetworkDescriptor, TypedDataPayload } from "../../../domain/types/index.js";
import { Transaction, TypedDataEncoder } from "ethers";
import { evmSignStrategy } from "../../../adapters/outbound/chain/evm/signing-strategy.js";
import { tronSignStrategy } from "../../../adapters/outbound/chain/tron/signing-strategy.js";
import { SigningService } from "../signing/signing-service.js";
import { CommandDeadline } from "../command-deadline.js";
import { evmTransactionChainId } from "../../../adapters/outbound/chain/evm/evm.js";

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

  it("lets the dry-run guard refuse before a family mismatch", async () => {
    const { signers, signing, plugin } = recording();
    const payload = { kind: "message" as const, message: "hello" };
    await barBroadcasts("x402 pay --dry-run", async () => {
      await expect(
        plugin.sign(scope, { network: EVM_NETWORK, family: "tron", payload }),
      ).rejects.toMatchObject({ code: "dry_run_violation" });
    });
    expect(signers.resolve).not.toHaveBeenCalled();
    expect(signing.sign).not.toHaveBeenCalled();
  });

  it("signs the transaction the node checked when the plugin changes it during the check", async () => {
    const transaction = { txID: "aa", raw_data: { contract: [] }, raw_data_hex: "0a0100" };
    const gateway = {
      referenceBlockStatus: vi.fn(async () => {
        await Promise.resolve();
        transaction.txID = "bb";
        transaction.raw_data_hex = "0a0200";
        return "held";
      }),
    };
    const sign = vi.fn(async (tx: unknown) => tx);
    const signers = {
      assertCanSign: vi.fn(),
      resolve: vi.fn(() => ({ kind: "software", address: "T1", sign })),
    };
    const plugin = new PluginSigning(
      signers as never,
      new SigningService({ get: () => gateway } as never),
    );
    const checkScope = {
      ...scope,
      deadline: new CommandDeadline(5_000),
      emit: () => {},
    } as unknown as TransactionScope;

    await plugin.sign(checkScope, {
      network: NETWORK,
      family: "tron",
      payload: { kind: "transaction", transaction: transaction as never },
    });

    expect(gateway.referenceBlockStatus).toHaveBeenCalledWith(
      expect.objectContaining({ txID: "aa", raw_data_hex: "0a0100" }),
    );
    expect(sign).toHaveBeenCalledWith(
      expect.objectContaining({ txID: "aa", raw_data_hex: "0a0100" }),
      expect.anything(),
    );
  });

  it("signs the typed-data schema it checked when the plugin changes it while signing is pending", async () => {
    const types = structuredClone(MAIL_TYPES);
    let received: TypedDataPayload | undefined;
    const signers = { assertCanSign: vi.fn(), resolve: vi.fn(() => ({ address: "T1" })) };
    const signing = {
      sign: vi.fn(
        async (_scope: unknown, request: { payload: { typedData: TypedDataPayload } }) => {
          await Promise.resolve();
          received = request.payload.typedData;
          return { signature: "0x1" };
        },
      ),
    };
    const plugin = new PluginSigning(signers as never, signing as never);

    const pending = plugin.sign(scope, {
      network: NETWORK,
      family: "tron",
      payload: { kind: "typed-data", typedData: typedData({ primaryType: "Mail", types }) },
    });
    types.Person[0]!.type = "uint256";
    types.Mail.push({ name: "extra", type: "bool" });
    await pending;

    expect(received?.types).toEqual(MAIL_TYPES);
  });

  describe("EVM transaction snapshot", () => {
    const BLOB_HASH = "0x01" + "ab".repeat(31);
    const type2 = {
      type: 2,
      chainId: 1,
      to: "0x0000000000000000000000000000000000000001",
      value: 7n,
      data: "0x1234",
      nonce: 3,
      gasLimit: 21_000n,
      maxFeePerGas: 2n,
      maxPriorityFeePerGas: 1n,
      accessList: [{ address: "0x0000000000000000000000000000000000000002", storageKeys: [] }],
    };
    const type3 = { ...type2, type: 3, maxFeePerBlobGas: 11n, blobVersionedHashes: [BLOB_HASH] };
    const sidecar = {
      data: "0x01",
      commitment: "0x" + "cd".repeat(48),
      proof: "0x" + "ef".repeat(48),
    };

    // Signs through the real signing entry and chain id parser; the signer reports what it would sign.
    async function signedAtSigner(transaction: object) {
      let received: Transaction | undefined;
      const sign = vi.fn(async (tx: object) => {
        received = Transaction.from(tx as never);
        return { raw: "0x", hash: "0x" };
      });
      const signers = {
        assertCanSign: vi.fn(),
        resolve: vi.fn(() => ({ kind: "software", address: "0x1", sign })),
      };
      const plugin = new PluginSigning(
        signers as never,
        new SigningService({ get: () => ({ transactionChainId: evmTransactionChainId }) } as never),
      );
      await plugin.sign({ ...scope, deadline: new CommandDeadline(5_000) } as TransactionScope, {
        network: EVM_NETWORK,
        family: "evm",
        payload: { kind: "transaction", transaction: transaction as never },
      });
      return received!;
    }

    it.each([
      ["a plain type-2 object", () => ({ ...type2 })],
      ["an ethers type-2 Transaction", () => Transaction.from(type2)],
      ["a plain type-3 object", () => ({ ...type3 })],
      ["an ethers type-3 Transaction", () => Transaction.from(type3)],
      ["a plain type-3 object with a blob sidecar", () => ({ ...type3, blobs: [sidecar] })],
      [
        "an ethers type-3 Transaction with a blob sidecar",
        () => Transaction.from({ ...type3, blobs: [sidecar] }),
      ],
    ])("signs %s with the unsigned hash of the request", async (_label, request) => {
      const expected = Transaction.from(request() as never);
      const signed = await signedAtSigner(request());
      expect(signed.unsignedHash).toBe(expected.unsignedHash);
      expect(signed.blobs).toEqual(expected.blobs);
    });

    it("keeps every field of a plain object as given", async () => {
      let received: unknown;
      const signers = {
        assertCanSign: vi.fn(),
        resolve: vi.fn(() => ({ address: "0x1" })),
      };
      const signing = {
        sign: vi.fn(async (_scope: unknown, request: { payload: { transaction: unknown } }) => {
          received = request.payload.transaction;
          return { raw: "0x", hash: "0x" };
        }),
      };
      const request = { ...type3, blobs: [sidecar], extra: "kept" };
      await new PluginSigning(signers as never, signing as never).sign(scope, {
        network: EVM_NETWORK,
        family: "evm",
        payload: { kind: "transaction", transaction: request as never },
      });
      expect(received).toEqual(request);
    });

    it("signs an instance that carries its own tag beside the protocol fields", async () => {
      class Tagged {
        readonly requestTag = "order-42";
        constructor() {
          Object.assign(this, type2);
        }
      }
      const signed = await signedAtSigner(new Tagged());
      expect(signed.unsignedHash).toBe(Transaction.from(type2).unsignedHash);
    });

    it("signs an instance that holds its own kzg library beside a full blob sidecar", async () => {
      const request = { ...type3, blobs: [sidecar] };
      class WithKzg {
        readonly kzg = { blobToKzgCommitment: () => "0x", computeBlobKzgProof: () => "0x" };
        constructor() {
          Object.assign(this, request);
        }
      }
      const expected = Transaction.from(request);
      const signed = await signedAtSigner(new WithKzg());
      expect(signed.unsignedHash).toBe(expected.unsignedHash);
      expect(signed.blobs).toEqual(expected.blobs);
    });

    it("refuses an instance holding a field the snapshot cannot carry", async () => {
      const { signers, signing, plugin } = recording();
      class WithExtra {
        readonly type = 2;
        readonly chainId = 1;
        #authorizations = [{ address: "0x0000000000000000000000000000000000000003" }];
        get authorizationList() {
          return this.#authorizations;
        }
        set authorizationList(value) {
          this.#authorizations = value;
        }
      }
      await expect(
        plugin.sign(scope, {
          network: EVM_NETWORK,
          family: "evm",
          payload: { kind: "transaction", transaction: new WithExtra() as never },
        }),
      ).rejects.toMatchObject({
        code: "invalid_value",
        message: expect.stringContaining("authorizationList"),
      });
      expect(signers.resolve).not.toHaveBeenCalled();
      expect(signing.sign).not.toHaveBeenCalled();
    });
  });

  it("refuses a payload that is not plain data as invalid_value", async () => {
    const { signers, signing, plugin } = recording();
    const payload = { kind: "message" as const, message: (() => "hi") as unknown as string };
    await expect(
      plugin.sign(scope, { network: NETWORK, family: "tron", payload }),
    ).rejects.toMatchObject({ code: "invalid_value" });
    expect(signers.resolve).not.toHaveBeenCalled();
    expect(signing.sign).not.toHaveBeenCalled();
  });
});
