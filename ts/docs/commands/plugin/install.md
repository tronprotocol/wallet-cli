# wallet-cli plugin install

Install a plugin and its command groups.

## Synopsis

```
wallet-cli plugin install <source> [options]
```

## Description

Fetches a plugin package, checks it, and adds its command groups to wallet-cli. The plugin is usable from the next command on.

`<source>` is one of:

| Form | Example | Meaning |
|---|---|---|
| npm package | `@scope/name`, `name` | That package, from the registry, by its name as npm spells it |
| Local directory | `./my-plugin`, `/abs/path`, `~/my-plugin` | A package directory: an absolute path, or a path starting with `.` or `~` |
| Local archive | `my-plugin-1.0.0.tgz` | Any path ending in `.tgz` or `.tar.gz` |

A registry package takes an optional exact version or dist-tag: `@scope/name@1.2.0`, `name@latest`. Text that is neither a path nor an archive and is not an npm package name is refused with `invalid_value`. An exact version pins the plugin: [`plugin update`](update.md) leaves it unchanged.

Registry packages come from the registry named by the `pluginRegistry` config key (default `https://registry.npmjs.org`). The download must match the SHA-512 integrity value the registry publishes, or nothing is installed. npm is never run, and a package's install scripts are never executed.

Before anything is published, the package is refused when:

- it has no plugin manifest, or a file is missing or too large (`plugin_invalid`);
- its `sdkVersion` range does not include this wallet-cli's plugin SDK version (`plugin_incompatible`);
- a plugin of that name is already installed, or one of its command groups belongs to wallet-cli or another installed plugin (`plugin_conflict`).

A refused install, or one that fails or is interrupted before the plugin's new record replaces the old one, leaves the installed plugins as they were. A failure after that point is reported as an `io_error` whose message says the plugin is installed; run [`plugin list`](list.md) before you retry.

**Trust.** Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust.

## Arguments

| Argument | Meaning |
|---|---|
| `<source>` | The plugin to install: a directory, a `.tgz` archive, or an npm package name (`@scope/name` or `name`) |

## Options

No command-specific options; the [global options](../index.md#global-options-every-command) only.

## Examples

From the registry, once the package is published there (the SunSwap plugin is not on npm yet):

```bash
wallet-cli plugin install @sun-protocol/wallet-cli-sunswap-plugin
```

```console
installed sunswap 1.0.0
  groups: sunswap
  source: registry @sun-protocol/wallet-cli-sunswap-plugin

Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust.
```

```bash
wallet-cli plugin install ./packages/sunpump -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"plugin.install","data":{"name":"sunpump","version":"1.0.0","sdkVersion":"^1.1.0","groups":["sunpump"],"source":{"type":"directory","path":"/home/me/sun-protocol/wallet-cli-plugins/packages/sunpump"},"installedAt":"2026-11-23T11:18:59.556Z","notice":"Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust."},"meta":{"durationMs":70,"warnings":[]}}
```

## Output

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Plugin name |
| `version` | string | Installed version |
| `sdkVersion` | string | The semver range of plugin SDK versions the plugin declares it works with |
| `groups` | string[] | Command groups the plugin adds |
| `source` | object | Where it came from: `{type: "registry", spec, registry}`, or `{type: "directory" \| "archive", path}` |
| `installedAt` | string | ISO 8601 time of the install |
| `notice` | string | The trust statement |

## Exit status

`0` success · `1` execution failure (`plugin_invalid`, `plugin_incompatible`, `plugin_integrity` — the download does not match the registry's integrity value, `not_found` — the registry has no such package or version, `provider_error` / `provider_rate_limited` / `timeout` — the registry could not be reached, answered 429, or did not answer in time, `io_error` — the plugin could not be written) · `2` usage error (`plugin_conflict`, `invalid_value` — the source is not a valid plugin source, `file_not_found` — no package at that path).

## See also

[`plugin list`](list.md) · [`plugin update`](update.md) · [`plugin uninstall`](uninstall.md) · [Plugin guide](../../guide/plugins.md) · [`config`](../config.md)
