import { describe, expect, it } from "vitest";
import { TextFormatters } from "./index.js";

describe("token info formatter", () => {
  it.each([
    ["tron", "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf"],
    ["evm", "0x0000000000000000000000000000000000000001"],
  ] as const)("shows the %s contract in the shared layout", (_family, contract) => {
    const out = TextFormatters.tokenInfo!({
      contract,
      name: "Test token",
      symbol: "TEST",
      decimals: 6,
    })!;
    expect(out.split("\n").map((line) => line.split(/ {2,}/))).toEqual([
      ["Contract", contract],
      ["Name", "Test token"],
      ["Symbol", "TEST"],
      ["Decimals", "6"],
    ]);
  });

  it("shows the TRC10 asset id", () => {
    const out = TextFormatters.tokenInfo!({
      id: "1007445",
      name: "Test asset",
      abbr: "TEST",
      precision: 6,
    })!;
    expect(out.split("\n").map((line) => line.split(/ {2,}/))).toEqual([
      ["Asset ID", "1007445"],
      ["Name", "Test asset"],
      ["Symbol", "TEST"],
      ["Decimals", "6"],
    ]);
  });
});
