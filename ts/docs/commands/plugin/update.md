# wallet-cli plugin update

Update installed plugins from the registry.

## Synopsis

```
wallet-cli plugin update [<name>] [options]
```

## Description

Fetches each installed plugin again from the registry it was installed from, by the package name and version or dist-tag it was installed with. The new package passes the same checks as an install.

- A plugin installed with an exact version is pinned and stays unchanged. To move it, uninstall it and install the version you want.
- A plugin whose registry yields the same version, the same entry file and the same manifest description (groups, credentials, SDK range) is reported as `unchanged`. A change to any of them is published, also with the same version.
- An update replaces the plugin in one step. A failure before that step leaves the installed version in place. A failure after it is reported, and the new version is installed (`incomplete` below).
- If the installed plugin changed while its update was being fetched (uninstalled, or reinstalled from another package), the update is refused with `plugin_conflict`. If it was uninstalled, install it again; otherwise run the update again.

Without a name every installed plugin is updated, and one failure does not stop the others. A failed update, with or without a name, fails with the first failure's code and reports every plugin it handled in `error.details.results`, including one that was installed before the failure.

## Arguments

| Argument | Meaning |
|---|---|
| `[<name>]` | The installed name of the plugin, as `plugin list` shows it (not a package name); omit to update all |

## Options

No command-specific options; the [global options](../index.md#global-options-every-command) only.

## Examples

```bash
wallet-cli plugin update sunswap
```

```console
sunswap: unchanged at 1.0.0
```

```bash
wallet-cli plugin update -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"plugin.update","data":[{"name":"sunpump","status":"unchanged","version":"1.0.0"},{"name":"sunswap","status":"unchanged","version":"1.0.0"}],"meta":{"durationMs":22,"warnings":[]}}
```

## Output

`data` is an array, one entry per plugin (`error.details.results` has the same shape when the command fails):

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Plugin name |
| `status` | string | `updated`, `unchanged` or `failed` |
| `version` | string | `unchanged`: the installed version |
| `from` / `to` | string | `updated`: the version before and after |
| `incomplete` | string | `updated` only: the plugin was replaced, but the change could not be confirmed on disk; the text says what failed |
| `code` / `message` | string | `failed`: the error for this plugin |

## Exit status

`0` every plugin updated or unchanged · `1` execution failure (`plugin_invalid`, `plugin_incompatible`, `plugin_integrity`, `not_found`, `provider_error` / `provider_rate_limited` / `timeout`, `io_error`, `plugin_load_failed` — the plugin's installation record cannot be read, which `plugin list` shows as `broken`) · `2` usage error (`invalid_value` — the name is not a plugin name; `plugin_not_installed`; `plugin_conflict` — a command group of the new version is taken, the package now holds another plugin, or the installed plugin changed during the update).

## See also

[`plugin install`](install.md) · [`plugin list`](list.md) · [`plugin uninstall`](uninstall.md)
