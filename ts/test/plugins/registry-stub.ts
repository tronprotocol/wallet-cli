// An npm registry served from the test process: package metadata with SHA-512 integrity values,
// and the tarballs it names. The CLI must run asynchronously for the stub to answer it.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export const sha512 = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

export interface RegistryStub {
  readonly url: string;
  // dist-tags.latest by package name; the first published version until a test changes it.
  readonly latest: Map<string, string>;
  // Serves every tarball with one byte appended, so it no longer matches its integrity value.
  tampered: boolean;
  close(): Promise<void>;
}

// `packages` maps a package name to its tarballs by version.
export async function startRegistryStub(
  packages: ReadonlyMap<string, ReadonlyMap<string, Buffer>>,
): Promise<RegistryStub> {
  const latest = new Map([...packages].map(([name, versions]) => [name, [...versions.keys()][0]!]));
  const names = [...packages.keys()];
  const server = createServer((req, res) => {
    const url = req.url ?? "";
    const file = /^\/files\/(\d+)\/(.+)\.tgz$/.exec(url);
    const tarball = file && packages.get(names[Number(file[1])] ?? "")?.get(file[2]!);
    if (tarball) {
      res.end(stub.tampered ? Buffer.concat([tarball, Buffer.from([0])]) : tarball);
      return;
    }
    const name = decodeURIComponent(url.slice(1));
    const versions = packages.get(name);
    if (versions === undefined) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    const index = names.indexOf(name);
    const metadata = Object.fromEntries(
      [...versions].map(([version, bytes]) => [
        version,
        {
          name,
          version,
          dist: { tarball: `${stub.url}/files/${index}/${version}.tgz`, integrity: sha512(bytes) },
        },
      ]),
    );
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({ name, "dist-tags": { latest: latest.get(name) }, versions: metadata }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const stub: RegistryStub = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    latest,
    tampered: false,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  return stub;
}
