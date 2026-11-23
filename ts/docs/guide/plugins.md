# Plugins

A plugin adds command groups to wallet-cli. This guide shows how to install one, keep it up to date, uninstall it, and what to check before you trust it.

## What a plugin is

wallet-cli ships with no plugins. You add one with `wallet-cli plugin install`, from a package directory, an archive or the npm registry, and you update and uninstall it yourself.

An installed plugin behaves like any other command group: the same global options, the same JSON envelope, the same exit codes. wallet-cli keeps your wallets, accounts, configuration and signing; a plugin supplies the commands of one protocol.

## Before you install: trust

**A plugin runs inside wallet-cli with the wallet's privileges.** Nothing isolates it, and packages are neither signed nor reviewed.

- A plugin does not receive your private keys, mnemonic or master password. It asks wallet-cli to sign, and wallet-cli signs with the account you selected.
- That is a design boundary, not a sandbox. A plugin is code running in the same process and with your user's file access; a malicious one can do what any program you run can do.
- Install a plugin only when you trust its publisher and its source, as you would any software that can move funds.

`plugin install` repeats this statement every time.

## Install

The SunSwap and SunPump plugins are in [sun-protocol/wallet-cli-plugins](https://github.com/sun-protocol/wallet-cli-plugins), and the GasFree, x402, B.AI and ERC-8004 plugins in [BofAI/wallet-cli-plugins](https://github.com/BofAI/wallet-cli-plugins). They are not on npm yet, so install one from a checkout of its repository after building it as the repository's README describes. In the checkout:

```bash
wallet-cli plugin install ./packages/sunswap
```

```console
installed sunswap 1.0.0
  groups: sunswap
  source: directory /home/me/sun-protocol/wallet-cli-plugins/packages/sunswap

Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust.
```

Once a plugin is published to npm, it installs by its package name:

```bash
wallet-cli plugin install @sun-protocol/wallet-cli-sunswap-plugin
```

```console
installed sunswap 1.0.0
  groups: sunswap
  source: registry @sun-protocol/wallet-cli-sunswap-plugin

Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust.
```

The new group works at once:

```bash
wallet-cli sunswap --help
wallet-cli sunswap price TRX --network tron
```

A registry source is the npm package name as npm spells it (`@scope/name` or `name`), with an optional exact version or dist-tag. You can also name a local directory or a packed archive:

```bash
wallet-cli plugin install @example/wallet-cli-plugin@1.2.0
wallet-cli plugin install ./my-plugin
wallet-cli plugin install ./my-plugin-1.0.0.tgz
```

Registry packages are downloaded directly from the registry and must match the SHA-512 integrity value it publishes. npm is not needed and is never run, and install scripts in a package are never executed. To use another registry:

```bash
wallet-cli config pluginRegistry https://registry.example.com
```

See [`plugin install`](../commands/plugin/install.md) for every source form and refusal.

## See what is installed

```bash
wallet-cli plugin list
```

```console
NAME     VERSION  STATE  SOURCE
sunpump  1.0.0    ok     directory /home/me/sun-protocol/wallet-cli-plugins/packages/sunpump
sunswap  1.0.0    ok     directory /home/me/sun-protocol/wallet-cli-plugins/packages/sunswap
```

`STATE` is `ok`, `incompatible` (wallet-cli's plugin SDK version is outside the range the plugin declares; the reason, on a line under the table, names the range, wallet-cli's SDK version and, when one is sure to help, the side to update) or `broken` (the reason says why). `SOURCE` is where the plugin's code came from, which `plugin update` fetches again. A plugin that is not `ok` affects only its own commands. An installation that cannot be read is `broken` and shows no version or source. The SDK version and the command groups of each plugin are in `wallet-cli plugin list -o json`.

## Credentials

A plugin that calls a service with an API key declares the key. Once the plugin is installed, `wallet-cli config --help` lists its keys, and you set one the same way as a core credential, from stdin:

```bash
printf '%s\n' "$EXAMPLE_KEY" | wallet-cli config exampleApiKey --api-key-stdin
```

The value is never accepted on the command line or from an environment variable, it is masked in every output, and `config.yaml` must keep mode `0600`. Plugins that use the same service may declare the same key; they share its value. See [`config`](../commands/config.md).

## Update

```bash
wallet-cli plugin update sunswap   # one plugin
wallet-cli plugin update           # every installed plugin
```

An update fetches the plugin again from where it was installed. A plugin installed from the registry with an exact version (`@sun-protocol/wallet-cli-sunswap-plugin@1.0.0`) is pinned and stays as it is. An update that fails before the new version is recorded leaves the installed version in place; a failure after that point is reported, and the new version is installed. Run `wallet-cli plugin list` before you retry.

After you upgrade wallet-cli itself, run `wallet-cli plugin list`. A plugin keeps working while this wallet-cli's plugin SDK version is in the range the plugin declares (`^1.1.0` covers 1.1.0 and every later 1.x). Otherwise it shows as `incompatible`, and the reason names the side to update when one is sure to help.

## Uninstall

```bash
wallet-cli plugin uninstall sunswap
```

The group is gone from the next command on. Settings the plugin read from `config.yaml` stay as written, credentials included: they stay in the file until you delete their lines, and the plugin finds them again when you install it again. While no plugin declares a credential key, `config` does not know it, and wallet-cli no longer checks the file's mode for it or masks its value.

## When a command is not found

```console
error [unknown_command]: unknown command: sunswap price; run 'wallet-cli plugin list' to see the installed plugins; if a plugin provides it, add it with 'wallet-cli plugin install <source>'
```

The first word is not a wallet-cli command and not the group of an installed plugin. Install the package that provides that command group, by its npm package name or from a directory or archive; the plugin's documentation names it. If you did install it, run `wallet-cli plugin list`: a plugin shown as `broken` because its installation record cannot be read no longer provides its commands; uninstall it and install it again.

## For scripts and agents

- `wallet-cli --json-schema` lists the commands and error codes of installed plugins together with the core ones.
- The envelope of an installed plugin's command carries `meta.plugin` with the plugin's `name` and `version`.
- A script that depends on a plugin should check `wallet-cli plugin list -o json` first and install the plugin when it is missing.

See [machine interface: plugins](../machine-interface.md#plugins).

## Where plugins are stored

Installed plugins live under the wallet-cli home directory (`~/.wallet-cli` unless `WALLET_CLI_HOME` is set), in `plugins/<name>/`. `active.json` names the version in use, and `versions/` holds the files. Uninstalling or updating a plugin leaves its earlier version files in place; delete `plugins/<name>/versions/` entries you no longer need, or the whole `plugins/<name>/` directory after an uninstall.

## Writing a plugin

A plugin is one bundled ES module built against the `@tron-walletcli/plugin-sdk` package. The [SDK's README](../../plugin-sdk/README.md) holds a complete example plugin (manifest, entry module, build, stamp and test setup) and describes the SDK version rule and the host services.

## See also

[`plugin`](../commands/plugin/index.md) · [machine interface](../machine-interface.md#plugins) · [`config`](../commands/config.md)
