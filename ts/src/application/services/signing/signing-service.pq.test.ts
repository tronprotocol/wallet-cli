import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  SigningService,
  PQ_SCHEME_NOT_VERIFIED_WARNING,
  type SignRequest,
} from "./signing-service.js";
import { CommandDeadline } from "../command-deadline.js";
import { PqSigner } from "../signer/pq.js";
import type { PqSignStrategy, TronTransactionArtifact } from "../../../domain/types/index.js";
import { pqGenerateKeyPair } from "../../../domain/pq/index.js";

const NILE = { id: "tron:3448148188", family: "tron", chainId: "3448148188" } as never;
const RAW_DATA_HEX = "0a02abcd2208aabbccddeeff0011";
const TX = {
  txID: createHash("sha256").update(Buffer.from(RAW_DATA_HEX, "hex")).digest("hex"),
  raw_data: { contract: [] },
  raw_data_hex: RAW_DATA_HEX,
} as unknown as TronTransactionArtifact;

const scope = () => ({ deadline: new CommandDeadline(0), emit: vi.fn(), warn: vi.fn() });

function setup(params: Array<{ key: string; value?: number }>) {
  const getChainParameters = vi.fn(async () => params);
  const service = new SigningService({ get: () => ({ getChainParameters }) } as never);
  const key = pqGenerateKeyPair("FN_DSA_512");
  const strategy: PqSignStrategy = {
    sign: vi.fn(async (_key, tx) => ({
      ...tx,
      pq_auth_sig: [{ scheme: "FN_DSA_512" as const, public_key: "", signature: "" }],
    })),
  };
  const signer = new PqSigner(
    "FN_DSA_512",
    () => ({ ...key, secretKey: key.secretKey.slice() }),
    "T1",
    strategy,
  );
  const request = (origin: SignRequest["origin"] = "built") => ({
    network: NILE,
    origin,
    signer,
    payload: { kind: "transaction" as const, transaction: TX },
  });
  return { service, signer, strategy, getChainParameters, request };
}

describe("SigningService with a PQ signer", () => {
  it("signs when the network enables the scheme", async () => {
    const { service, strategy, request } = setup([{ key: "getAllowFnDsa512", value: 1 }]);
    const signed = await service.sign(scope(), request());
    expect(signed.pq_auth_sig).toHaveLength(1);
    expect(strategy.sign).toHaveBeenCalledOnce();
  });

  it.each([
    ["is 0", [{ key: "getAllowFnDsa512", value: 0 }]],
    ["is absent", [{ key: "getAllowMlDsa44", value: 1 }]],
  ])("refuses before the key is used when the chain parameter %s", async (_label, params) => {
    const { service, strategy, request } = setup(params);
    await expect(service.sign(scope(), request())).rejects.toMatchObject({
      code: "pq_unsupported",
      details: { chainParameter: "getAllowFnDsa512" },
    });
    expect(strategy.sign).not.toHaveBeenCalled();
  });

  it("warns instead of contacting a node when signing offline", async () => {
    const { service, getChainParameters, request } = setup([]);
    const s = scope();
    await service.sign(s, request("offline"));
    expect(getChainParameters).not.toHaveBeenCalled();
    expect(s.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: PQ_SCHEME_NOT_VERIFIED_WARNING }),
    );
  });

  it("refuses messages and typed data", async () => {
    const { service, signer } = setup([{ key: "getAllowFnDsa512", value: 1 }]);
    await expect(
      service.sign(scope(), {
        network: NILE,
        origin: "built",
        signer,
        payload: { kind: "message", message: "hi" },
      }),
    ).rejects.toMatchObject({ code: "pq_unsupported" });
  });
});
