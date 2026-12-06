import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { utils as tronUtils } from "tronweb";
import { testHome, run } from "./golden-harness.js";

function unsignedTransfer(ownerBase58: string) {
  const raw_data = {
    contract: [
      {
        parameter: {
          value: {
            amount: 1,
            owner_address: tronUtils.address.toHex(ownerBase58),
            to_address: "41e552f6487585c2b58bc2c9bb4492bc1f17132cd0",
          },
          type_url: "type.googleapis.com/protocol.TransferContract",
        },
        type: "TransferContract",
      },
    ],
    ref_block_bytes: "0a1b",
    ref_block_hash: "c1e5f0a1d2b3c4d5",
    expiration: Date.now() + 3_600_000,
    timestamp: Date.now(),
  };
  const pb = tronUtils.transaction.txJsonToPb({ raw_data } as never);
  return {
    visible: false,
    raw_data,
    raw_data_hex: tronUtils.transaction.txPbToRawDataHex(pb).toLowerCase(),
    txID: tronUtils.transaction.txPbToTxID(pb).replace(/^0x/, ""),
  };
}

describe("golden CLI — post-quantum accounts", () => {
  it("create --scheme makes a TRON-only PQ account and says it has no recovery phrase", () => {
    const r = run(["--output", "json", "create", "--scheme", "fn-dsa-512", "--label", "pq"]);
    expect(r.status).toBe(0);
    expect(r.json.data).toMatchObject({
      status: "created",
      label: "pq",
      type: "pq",
      scheme: "FN_DSA_512",
      family: "tron",
      index: null,
      derivationPath: null,
    });
    expect(Object.keys(r.json.data.addresses)).toEqual(["tron"]);

    const text = run(["create", "--scheme", "ml-dsa-44", "--label", "pq2"]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("post-quantum");
    expect(text.stdout).toContain("It has no recovery phrase.");
  });

  it("backs up the key and refuses message signing", () => {
    const created = run(["--output", "json", "create", "--scheme", "fn-dsa-512", "--label", "pq"]);
    const out = join(testHome, "pq-backup.json");
    const backup = run(["--output", "json", "backup", "pq", "--out", out]);
    expect(backup.status).toBe(0);
    expect(backup.json.data).toMatchObject({ secretType: "pqKey", format: "native" });
    const file = JSON.parse(readFileSync(out, "utf8"));
    expect(file).toMatchObject({ scheme: "FN_DSA_512", addresses: created.json.data.addresses });
    expect(file.pqKey).toMatch(/^[0-9a-f]{4352}$/);

    const sign = run([
      "--output",
      "json",
      "message",
      "sign",
      "--message",
      "hi",
      "--network",
      "nile",
    ]);
    expect(sign.status).toBe(1);
    expect(sign.json.error.code).toBe("pq_unsupported");
  });

  it("tx sign --transaction adds a PQ witness and warns that nothing was checked online", () => {
    const created = run(["--output", "json", "create", "--scheme", "fn-dsa-512", "--label", "pq"]);
    const tx = unsignedTransfer(created.json.data.addresses.tron);
    const r = run([
      "--output",
      "json",
      "tx",
      "sign",
      "--transaction",
      JSON.stringify(tx),
      "--network",
      "nile",
    ]);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const warnings = r.json.meta.warnings.map((w: { code?: string }) => w.code);
    expect(warnings).toContain("pq_scheme_not_verified");
    expect(JSON.stringify(r.json.data)).toContain("pq_auth_sig");
  });
});
