import { expect, it } from "vitest";
import { TxFormatters } from "./tx.js";
import type { Pair } from "./layout.js";

const ctx = { net: { id: "eip155:56", family: "evm", nativeSymbol: "BNB" } } as never;
const rows: Pair[] = [["Item", "item-7"]];
const lines = (text: string | null) =>
  String(text)
    .split("\n")
    .map((line) => line.trim());

it("shows a caller's rows after the contract and before the nonce and TxID of a submitted receipt", () => {
  const text = TxFormatters.txReceipt(
    { kind: "contract-send", stage: "submitted", txId: "0xabc", contract: "0xc0", nonce: 3 },
    ctx,
    rows,
  );
  const order = lines(text).map((line) => line.split(/\s+/)[0]);
  expect(order.slice(1, 5)).toEqual(["Contract", "Item", "Nonce", "TxID"]);
});

it("shows a caller's rows before the fee of a dry run", () => {
  const text = TxFormatters.txReceipt(
    { kind: "contract-send", mode: "dry-run", contract: "0xc0" },
    ctx,
    rows,
  );
  const order = lines(text).map((line) => line.split(/\s+/)[0]);
  expect(order.slice(1, 4)).toEqual(["Contract", "Item", "Fee"]);
});

it("renders the same receipt without rows as with an empty list", () => {
  const receipt = { kind: "contract-send", stage: "confirmed", txId: "0xabc" } as const;
  expect(TxFormatters.txReceipt(receipt, ctx)).toBe(TxFormatters.txReceipt(receipt, ctx, []));
});
