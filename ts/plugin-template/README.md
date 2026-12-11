# wallet-cli plugin template

A complete wallet-cli plugin with two commands, `hello greet` and `hello network`: manifest, entry module,
build, stamp and tests. The [plugin SDK README](https://github.com/tronprotocol/wallet-cli/blob/develop/ts/plugin-sdk/README.md)
explains each part.

## Get a copy

```bash
npx degit tronprotocol/wallet-cli/ts/plugin-template#develop my-plugin
```

Or copy this directory.

## Change the names

In `package.json`:

- `name`: your npm package name.
- `walletCli.plugin.name` and the group `name`, `summary` and `families`: your plugin and its command words.
  Rename the command paths in `index.ts` to match.
- `@tron-walletcli/plugin-sdk`: the SDK is not on npm yet. Build it in a wallet-cli checkout
  (`npm run build:plugin-sdk` in `ts/`), then point the dependency at a packed tarball
  (`npm pack ./plugin-sdk`, then `"file:../tron-walletcli-plugin-sdk-1.0.0.tgz"`) or at the checkout's
  `ts/plugin-sdk` with a `file:` path. Once the SDK is on npm, use `^1.0.0`.

## Build and test

```bash
npm install
npm run build       # dist/index.mjs, and the SDK range stamped into package.json
npm test
npm run typecheck
```

## Try it

Run a wallet-cli built from the same checkout as the SDK. Publish the plugin to a private or local npm
registry, then:

```bash
wallet-cli config pluginRegistry http://localhost:4873
wallet-cli plugin install @example/wallet-cli-plugin-hello
wallet-cli hello greet --name Ada                 # hello, Ada
wallet-cli hello network --network nile           # tron:3448148188
wallet-cli hello network --network bsc-testnet    # eip155:97
wallet-cli plugin uninstall hello
```
