import { describe, expect, it } from "vitest";
import { tarball } from "../../../../test/plugins/tarball.js";
import { archivePackage } from "./package.js";

const ORIGIN = {
  source: { type: "registry" as const, spec: "x", registry: "https://r" },
  integrity: "sha512-x",
};
const MANIFEST = JSON.stringify({ name: "x", version: "1.0.0" });

describe("archivePackage", () => {
  it("reads package.json and a file inside the package", () => {
    const pkg = archivePackage(
      tarball([
        { name: "package/package.json", body: MANIFEST },
        { name: "package/dist/index.mjs", body: "export default {};" },
      ]),
      ORIGIN,
    );
    expect(pkg.packageJson).toEqual({ name: "x", version: "1.0.0" });
    expect(Buffer.from(pkg.file("dist/index.mjs")!).toString()).toBe("export default {};");
    expect(pkg.file("dist/missing.mjs")).toBeUndefined();
    expect(pkg.file("../package.json")).toBeUndefined();
    expect(pkg).toMatchObject(ORIGIN);
  });

  it.each([
    ["missing", [], "package.json is missing"],
    [
      "too large",
      [{ name: "package/package.json", body: " ".repeat(1024 * 1024 + 1) }],
      "package.json is too large",
    ],
    ["not JSON", [{ name: "package/package.json", body: "{" }], "package.json is not JSON"],
  ])("refuses a package.json that is %s as plugin_invalid", (_case, entries, message) => {
    expect(() => archivePackage(tarball(entries), ORIGIN)).toThrow(
      expect.objectContaining({
        code: "plugin_invalid",
        message: `invalid plugin package: ${message}`,
      }),
    );
  });
});
