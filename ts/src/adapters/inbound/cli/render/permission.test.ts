import { describe, expect, it } from "vitest";
import { PermissionFormatters } from "./permission.js";

describe("permission update build-only / sign-only receipts end with the transaction hex", () => {
  const HEX = "0a83010a02c1112208bd2a9a677fccd7dc";

  it("build-only", () => {
    expect(
      PermissionFormatters.permissionUpdate({
        mode: "build-only",
        hex: HEX,
        fee: { feeSun: 100_000_000 },
      }),
    ).toBe(["⏳ Permission update built (unsigned)", "  Fee  100 TRX", `  Hex  ${HEX}`].join("\n"));
  });

  it("sign-only", () => {
    expect(
      PermissionFormatters.permissionUpdate({
        mode: "sign-only",
        hex: HEX,
        txId: "abc",
        fee: { feeSun: 100_000_000 },
      }),
    ).toBe(
      ["✅ Permission update signed", "  TxID  abc", "  Fee   100 TRX", `  Hex   ${HEX}`].join(
        "\n",
      ),
    );
  });
});

describe("permission update build-only / sign-only show the permission cards before the hex", () => {
  const HEX = "0a83010a02c1112208bd2a9a677fccd7dc";
  const ADDRESS = "TXQ4BTrHgGsbWcCNyyBCG1yNRydyMu7rwu";
  const permissions = {
    address: ADDRESS,
    owner: {
      id: 0,
      name: "owner",
      threshold: 1,
      keys: [{ address: ADDRESS, weight: 1, local: "t251" }],
    },
    witness: null,
    actives: [
      {
        id: 2,
        name: "a",
        threshold: 1,
        keys: [{ address: ADDRESS, weight: 1, local: "t251" }],
        operations: ["TransferContract"],
        operationLabels: ["Transfer TRX"],
        operationsHex: "02",
        unknownOperationIds: [],
      },
    ],
  };

  it.each([
    ["build-only", "⏳ Permission update built (unsigned)"],
    ["sign-only", "✅ Permission update signed"],
  ])("%s", (mode, title) => {
    const out = PermissionFormatters.permissionUpdate({
      mode,
      hex: HEX,
      txId: "abc",
      fee: { feeSun: 100_000_000 },
      permissions,
    });
    const lines = out.split("\n").filter((line) => line.trim() !== "");
    expect(lines[0]).toBe(title);
    expect(out).toContain("Permission Name   owner  (id 0)");
    expect(out).toContain("Permission Name   a  (id 2, active)");
    expect(out).toContain(`${ADDRESS}       1  (this wallet: t251)`);
    expect(lines.at(-1)).toMatch(new RegExp(`^ {2}Hex +${HEX}$`));
  });
});
