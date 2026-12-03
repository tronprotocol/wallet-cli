import { describe, expect, it } from "vitest";
import { CoreTxFormatters, TxFormatters } from "./tx.js";
import type { TxReceiptView } from "../../../../domain/types/index.js";

const ctx = { net: { id: "tron:3448148188", family: "tron", nativeSymbol: "TRX" } } as never;
const render = (receipt: TxReceiptView) => TxFormatters.txReceipt(receipt, ctx);

describe("receipt timing guidance comes from the result", () => {
  it.each([
    ["submitted", "pending"],
    ["confirmed", "success"],
  ] as const)("vote-cast %s", (stage, status) => {
    const base = { kind: "vote-cast" as const, stage, txId: "tx", votes: [] };
    expect(render({ ...base, maintenanceIntervalMs: 6 * 3_600_000 })).toContain(
      `${status} — tallied at next maintenance cycle (~6h)`,
    );
    expect(render({ ...base, maintenanceIntervalMs: 2 * 3_600_000 })).toContain("(~2h)");
    expect(render({ ...base, maintenanceIntervalMs: 1_800_000 })).toContain("(~30m)");
    expect(render({ ...base })).toMatch(
      new RegExp(`${status} — tallied at next maintenance cycle$`, "m"),
    );
  });

  it.each([
    ["submitted", "pending"],
    ["confirmed", "success"],
  ] as const)("reward-withdraw %s", (stage, status) => {
    const base = { kind: "reward-withdraw", stage, txId: "tx" } as const;
    expect(render({ ...base, withdrawIntervalMs: 24 * 3_600_000 })).toContain(
      `${status} — next withdrawal available in ~24h`,
    );
    expect(render({ ...base, withdrawIntervalMs: 12 * 3_600_000 })).toContain("in ~12h");
  });
});

describe("build-only and sign-only receipts end with the full hex", () => {
  const HEX = "0a85010a0290dd220867b87615672cb86e";
  const TXID = "7dfc5e9514857db9b9c70ce0e3bcc47514c78f1cdb7cf2af18f21e027d4a5061";
  const tronSend = {
    kind: "send",
    fee: { feeModel: "tron-resource", bandwidthBurnSunIfNoFreeze: 100000 },
    rawAmount: "1000000",
    to: "TEipRV1LSaXpEw3oZPEM89k9vbbWEA7ouZ",
    hex: HEX,
  } as never as TxReceiptView;
  const evmCtx = { net: { id: "eip155:11155111", family: "evm", nativeSymbol: "ETH" } } as never;
  const evmSend = {
    kind: "send",
    fee: { feeModel: "eip1559", maxCostWei: "1932000", gasLimit: "21000", maxPerGasWei: "92" },
    rawAmount: "1000000000000000",
    to: "0x000000000000000000000000000000000000dEaD",
    hex: HEX,
  } as never as TxReceiptView;

  const core = (receipt: TxReceiptView) => CoreTxFormatters.txReceipt(receipt, ctx);

  it.each(["build-only", "sign-only"] as const)(
    "the plugin SDK's TxFormatters.txReceipt still returns the bare hex for %s",
    (mode) => {
      expect(render({ ...tronSend, mode })).toBe(HEX);
    },
  );

  it("the plugin SDK's TxFormatters.txReceipt returns an empty build-only hex as it is", () => {
    expect(render({ ...tronSend, mode: "build-only", hex: "" })).toBe("");
  });

  it("TRON tx send --sign-only", () => {
    expect(core({ ...tronSend, mode: "sign-only", txId: TXID, signed: {} as never })).toBe(
      [
        "✅ Signed tx send",
        "  To      TEipRV1LSaXpEw3oZPEM89k9vbbWEA7ouZ",
        "  Amount  1 TRX",
        "  Fee     0.1 TRX",
        `  TxID    ${TXID}`,
        `  Hex     ${HEX}`,
      ].join("\n"),
    );
  });

  it("TRON tx send --build-only has no TxID row", () => {
    expect(core({ ...tronSend, mode: "build-only", tx: {} as never })).toBe(
      [
        "⏳ Built tx send (unsigned)",
        "  To      TEipRV1LSaXpEw3oZPEM89k9vbbWEA7ouZ",
        "  Amount  1 TRX",
        "  Fee     0.1 TRX",
        `  Hex     ${HEX}`,
      ].join("\n"),
    );
  });

  it.each(["build-only", "sign-only"] as const)("EVM tx send --%s", (mode) => {
    const out = CoreTxFormatters.txReceipt(
      { ...evmSend, mode, ...(mode === "sign-only" ? { txId: "0xabc", signed: {} } : {}) } as never,
      evmCtx,
    );
    const lines = out.split("\n");
    expect(lines[0]).toBe(
      mode === "sign-only" ? "✅ Signed tx send" : "⏳ Built tx send (unsigned)",
    );
    expect(out).toContain("To      0x000000000000000000000000000000000000dEaD");
    expect(out).toContain("Amount  0.001 ETH");
    expect(out).toMatch(/^ {2}Fee {5}≤ /m);
    expect(out.includes("TxID    0xabc")).toBe(mode === "sign-only");
    expect(lines.at(-1)).toBe(`  Hex     ${HEX}`);
  });
});
