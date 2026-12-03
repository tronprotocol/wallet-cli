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
