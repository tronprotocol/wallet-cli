# @tron-walletcli/plugin-sdk

Types and host bindings for wallet-cli plugins. Not published; build it from `ts/` with
`npm run build:plugin-sdk`, then consume it as a packed tarball (`npm pack ./plugin-sdk`) or a `file:` path.

- The package root `@tron-walletcli/plugin-sdk` holds types only, among them `Host`.
- `/domain`, `/application`, `/cli` and `/http` hold the errors, schemas, helpers and service types a
  plugin uses. Inside wallet-cli the core answers a plugin's import of these four entries itself, with its
  own objects, so errors, Zod schemas and services are the core's.
- `/testing` is for plugin tests only (see [Testing a plugin](#testing-a-plugin)).
- `zod` is a peer dependency for the types only; at run time `z` comes from wallet-cli.

The SDK version is the version of this package. A removed or changed export raises the major, an added one
raises the minor. A plugin declares the SDK versions it works with as a semver range in
`walletCli.plugin.sdkVersion`, and wallet-cli loads it when the SDK version it provides satisfies that range.
By default the stamp step writes `^1.1.0` for this SDK (see [A complete plugin](#a-complete-plugin)).

## A complete plugin

A plugin is an npm package with a `walletCli.plugin` manifest and one bundled ES module. The manifest is the
one description of the plugin: wallet-cli reads the plugin's name, version, SDK range, command groups and
credentials from it, and from nothing else.

`package.json`:

```json
{
  "name": "@example/wallet-cli-plugin-hello",
  "version": "1.0.0",
  "type": "module",
  "files": ["dist"],
  "walletCli": {
    "plugin": {
      "name": "hello",
      "entry": "dist/index.mjs",
      "groups": [{ "name": "hello", "summary": "Say hello", "families": ["tron", "evm"] }],
      "credentials": [{ "key": "helloApiKey", "summary": "API key of the hello service" }]
    }
  },
  "scripts": {
    "build": "node build.mjs",
    "test": "vitest run"
  },
  "devDependencies": {
    "@tron-walletcli/plugin-sdk": "file:../wallet-cli/ts/plugin-sdk",
    "esbuild": "^0.28.1",
    "vitest": "^4.1.9",
    "zod": "^4.6.6"
  }
}
```

- `name` is the installed name that `plugin update` and `plugin uninstall` take: lower-case letters, digits
  and `-`, starting with a letter or digit, at most 64 characters. It is also the first part of the
  plugin's capability keys.
- `version` is the plugin's own version, separate from the SDK version.
- `entry` is the bundled module, relative to the package root.
- Each group is one top-level command word with its help summary; `families` lists the chain families
  (`tron`, `evm`) the group's commands serve, empty when they serve none. A plugin may have several groups,
  and a group word need not equal the plugin name.
- `credentials` is optional (see [Credentials](#credentials)).
- `sdkVersion` is missing here on purpose: the stamp step below writes it.

`index.ts`, the entry module. It exports one thing, the function `register`:

```ts
import type { Host } from "@tron-walletcli/plugin-sdk";
import { z } from "@tron-walletcli/plugin-sdk/cli";

const fields = z.object({ name: z.string().min(1).describe("who to greet") });

export function register(host: Host): void {
  host.command({
    path: ["hello", "greet"],
    network: "none",
    wallet: "none",
    auth: "none",
    summary: "Greet someone",
    fields,
    examples: [{ cmd: "wallet-cli hello greet --name Ada" }],
    formatText: (data: { greeting: string }) => data.greeting,
    run: async (_ctx, _network, input) => ({ greeting: `hello, ${input.name}` }),
  });
}
```

`register` is synchronous and only declares: commands, error codes and capability predicates, through
`host`. It performs no I/O. A command returns its result and the core prints it; a plugin does not write
to stdout or stderr. Capability keys start with the plugin name or a group word, followed by a dot.

### Commands

`host.command(definition)` declares one command with one `run(ctx, network, input)`. `fields` is its one
schema: arity, help, `--json-schema` and validation come from it. An optional `refine(value, ctx)` adds
checks across fields. Whether the command names `families` decides the rest:

- With `families`, for example `["tron", "evm"]`, it is a chain command (`ChainCommand`). It has no
  `network`: the core resolves the network before `run`, refuses a network of another family, and passes
  the network to `run`. A command that runs different code per family branches on `network.family` in one
  place inside `run`. `familyFields` may give a declared family extra `fields`, merged onto the command's,
  and a `refine`. The `exclusive` groups are checked first, then the command's `refine`, then the family's.
  Only this case takes `familyFields`, `rejectsAccount`, `rejectsWaitWith` and `stdinFamily`.
- Without `families`, it is a command of no chain family (`NeutralCommand`). Its `network` is `"none"` or
  `"optional"`, and the network passed to `run` is `undefined` when none is selected. `refine` runs before
  the `exclusive` groups. Only this case takes `requiresAfterAuth` and `commandIdFor`.

A second command in `register` shows the network it runs on. It reads no account, so
it declares `wallet: "none"`. With `wallet: "optional"`, the core selects an account before `run` and
stops with `missing_wallet_address` when none is active.

```ts
host.command({
  path: ["hello", "network"],
  families: ["tron", "evm"],
  wallet: "none",
  auth: "none",
  summary: "Show the network the command runs on",
  fields: z.object({}),
  examples: [
    { cmd: "wallet-cli hello network --network nile" },
    { cmd: "wallet-cli hello network --network bsc-testnet" },
  ],
  formatText: (data: { network: string }) => data.network,
  run: async (_ctx, network) => ({ network: network.id }),
});
```

`Command` is `ChainCommand | NeutralCommand`. TypeScript types `network` in `run` from whether the literal
names `families`. A helper that builds a command in parts, or wraps one, keeps that type when it is typed
as `ChainCommand` or `NeutralCommand`.

`Command<I, O>`, `ChainCommand<I, O>` and `NeutralCommand<I, O>` take the input and result types as
parameters; they are not inferred from `fields`. The host refuses the whole plugin, naming the plugin and the
command, for a declaration whose `run` is missing or not a function; whose `fields` is not a Zod object schema
or whose `refine` is not a function; whose `families` is not a list, is empty, or names an unknown family or
one family twice; with no `families` and a `network` other than `"none"` or `"optional"`; with a field of the
other case; with `familyFields` that is not a plain object, names a family the command does not declare, or
holds anything but `fields` (a Zod object schema) and `refine` (a function); with a wallet management field;
with a path outside the plugin's groups; or with a path declared twice. A refused declaration adds nothing.

`build.mjs` bundles the module with its dependencies, keeps the four runtime entries external, and then
stamps the manifest:

```js
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

await build({
  entryPoints: ["index.ts"],
  outfile: "dist/index.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["domain", "application", "cli", "http"].map((e) => `@tron-walletcli/plugin-sdk/${e}`),
});
execFileSync("npx", ["wallet-cli-plugin-stamp", "package.json"], { stdio: "inherit" });
```

`wallet-cli-plugin-stamp [package.json]` writes `^<major>.<minor>.0` of the installed SDK into
`walletCli.plugin.sdkVersion` (`^1.1.0` for SDK 1.1.x): the plugin works with that SDK minor and every later
one of its major. wallet-cli loads the plugin when its own plugin SDK version satisfies this semver range. It
trusts the value; it cannot tell which SDK built the bundle. So build, type-check and stamp against the same
installed SDK, and rebuild the entry before you pack it, as this script does in one run.

The field accepts any semver range, as `package.json` does (`~1.1.0`, `>=1.1.0 <3`, `^1.1.0 || ^2.0.0`). This
build script runs the stamp on every build and overwrites the field. To ship another range, write it into
`package.json` after the stamp step, or leave the stamp step out and keep the range there yourself.

To try the plugin, publish it to a private or local npm registry, run `wallet-cli config pluginRegistry <url>`
with that registry's URL, and install it by its package name. Run a
`wallet-cli` built from the same checkout as the SDK (`npm run build` in `ts/` makes `ts/dist/index.js`);
an earlier wallet-cli has no `plugin` commands or refuses a plugin that needs SDK `^1.1.0`. The `file:` path in
`package.json` expects the plugin directory next to the wallet-cli checkout. The commands need no account:

```bash
(cd hello && npm install && npm run build && npm publish --registry http://localhost:4873)
wallet-cli config pluginRegistry http://localhost:4873
wallet-cli plugin install @example/wallet-cli-plugin-hello
wallet-cli hello greet --name Ada                 # hello, Ada
wallet-cli hello network --network nile           # tron:3448148188
wallet-cli hello network --network bsc-testnet    # eip155:97
```

### Host services

`host.services` (`HostServices` in `/application`) holds what a command may use. Three of its members
send or sign, and each keeps the core's transaction rules:

- `contracts.tron.send` and `contracts.evm.send` build, sign and send one contract call through the core's
  transaction lifecycle, with its dry-run, build-only and sign-only modes.
- `tronCalls.run` sends a TRON call whose payload the plugin encoded, through the same lifecycle.
- `signing.sign` only signs (a message, typed data or a transaction) with the selected account; the plugin
  sends the result to its own service, after `broadcastGuard.assertAllowed()`.

The declarations in `dist/application.d.ts` list every member and its parameters.

## Credentials

A plugin that needs an API key or another service credential declares the key in its manifest:

```json
"walletCli": { "plugin": { "credentials": [{ "key": "helloApiKey", "summary": "API key of the hello service" }] } }
```

```ts
export function register(host: Host): void {
  const key = host.services.config.credential("helloApiKey");
  // ...
}
```

- A key is a top-level key of `config.yaml`: one word of letters and digits that starts with a lower-case
  letter, at most 64 characters. A key that wallet-cli reads itself (`defaultNetwork`, `defaultOutput`,
  `timeoutMs`, `pluginRegistry`, `networks`, `aliases`, `price`, the TronLink keys) is refused at install.
  The summary is one line; `wallet-cli config --help` shows it.
- `config.credential(key)` returns the configured value, or `undefined` when the user has not set it. It
  throws for a key the manifest does not declare. Declare every key your code reads, including keys read by
  code you bundle from another plugin.
- Several plugins may declare the same key; they then read the same value.
- wallet-cli owns the handling: once the plugin is installed, the user sets the value with
  `printf '%s\n' "$KEY" | wallet-cli config helloApiKey --api-key-stdin`, never on the command line or
  from an environment variable; it is masked in everything wallet-cli writes, including what your commands
  return and log through the host; and a `config.yaml` that holds it must have mode `0600`. Writing it to
  the process streams yourself bypasses the masking.

## Testing a plugin

The package contains a runtime module for each of the four entries, which reads the SDK object that
`/testing` publishes, so plugin unit tests run without wallet-cli; outside wallet-cli and without
`/testing` these modules throw. A plugin that bundles them still works inside wallet-cli, but does not use
the core's answer to the import.

`@tron-walletcli/plugin-sdk/testing` publishes the real plugin SDK in a test process and exports the core
pieces that plugin tests construct (pipeline, signing service, broadcast guard and others). The core types
that `/application` narrows have their own names here: `CoreSigningService`, `TronGatewayPort` and
`EvmGatewayPort`. It inlines its own copy of the core, so it is for tests only:

- It resolves only under the `wallet-cli-testing` export condition. A test runner opts in, for example in
  Vitest:

  ```ts
  import { defaultServerConditions } from "vite";
  import { defineConfig } from "vitest/config";

  export default defineConfig({
    ssr: { resolve: { conditions: ["wallet-cli-testing", ...defaultServerConditions] } },
    // test/setup.ts holds: import "@tron-walletcli/plugin-sdk/testing";
    test: { setupFiles: ["test/setup.ts"] },
  });
  ```

  Node takes `--conditions=wallet-cli-testing`. Without the condition, Node and bundlers cannot resolve it.
  Its type declarations resolve without the condition, so test files type-check.
- A test calls `register` with a host it builds, or reads the manifest with `readFileSync` to check the
  descriptions it holds. `addCommand(registry, command)` adds a command to a `CommandRegistry` in the
  form, and with the checks, of `host.command`, including a path the registry already holds in either form.
  A test registry has no plugin groups, so it does not check the path against them.
- A plugin bundle must not include it. Its dry-run guard and signing service would be a second copy, not
  the host's. Make the production build refuse the import. Inside wallet-cli, where the host has published
  its SDK object, the module throws when it is loaded.
