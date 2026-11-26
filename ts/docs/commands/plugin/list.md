# wallet-cli plugin list

List installed plugins.

## Synopsis

```
wallet-cli plugin list [options]
```

## Description

Shows every installed plugin with its version, its state and where it was installed from:

| State | Meaning |
|---|---|
| `ok` | The plugin loads and its commands are available |
| `incompatible` | The plugin SDK version of this wallet-cli is outside the range the plugin declares; `reason` names the range, this wallet-cli's SDK version and, when one is sure to help, the side to update |
| `broken` | The plugin could not be read, loaded or registered; `reason` says why. A plugin installed from a local directory or archive is `broken`: uninstall it and install it by its npm package name |

A plugin that is not `ok` affects only its own command groups. This command loads every installed plugin to report its state.

In text output, the columns are `NAME`, `VERSION`, `STATE` and `SOURCE`, and a line under the table gives the reason of each plugin that is not `ok`. `SOURCE` is `registry <spec>`, where `<spec>` is the package name with the version or dist-tag that [`plugin install`](install.md) recorded. The plugin SDK range, the command groups and the SHA-512 integrity value are in the JSON output only (`sdkVersion`, `groups`, `integrity`).

## Options

No command-specific options; the [global options](../index.md#global-options-every-command) only.

## Examples

```bash
wallet-cli plugin list
```

```console
NAME     VERSION  STATE  SOURCE
sunpump  1.0.0    ok     registry @sun-protocol/wallet-cli-sunpump-plugin@latest
sunswap  1.0.0    ok     registry @sun-protocol/wallet-cli-sunswap-plugin@1.0.0
```

```bash
wallet-cli plugin list -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"plugin.list","data":[{"name":"sunpump","version":"1.0.0","sdkVersion":"^1.1.0","groups":["sunpump"],"state":"ok","source":{"type":"registry","spec":"@sun-protocol/wallet-cli-sunpump-plugin@latest","registry":"https://registry.npmjs.org"},"integrity":"sha512-…","installedAt":"2026-11-23T11:18:59.556Z"},{"name":"sunswap","version":"1.0.0","sdkVersion":"^1.1.0","groups":["sunswap"],"state":"ok","source":{"type":"registry","spec":"@sun-protocol/wallet-cli-sunswap-plugin@1.0.0","registry":"https://registry.npmjs.org"},"integrity":"sha512-…","installedAt":"2026-11-23T11:19:00.033Z"}],"meta":{"durationMs":163,"warnings":[]}}
```

## Output

`data` is an array, one entry per plugin:

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Plugin name |
| `version` | string | Plugin version; absent when the installation cannot be read |
| `sdkVersion` | string | The semver range of plugin SDK versions the plugin declares it works with; absent when the installation cannot be read |
| `groups` | string[] | Its command groups |
| `state` | string | `ok`, `incompatible` or `broken` |
| `reason` | string | Present when `state` is not `ok` |
| `source` | object | Where it was installed from; absent when the installation cannot be read |
| `integrity` | string | The SHA-512 integrity value of the installed package |
| `installedAt` | string | ISO 8601 time of the install or last update |

## Exit status

`0` success, also when a plugin is `incompatible` or `broken` · `1` execution failure (`io_error` — the plugin directory could not be read).

## See also

[`plugin install`](install.md) · [`plugin update`](update.md) · [`plugin uninstall`](uninstall.md)
