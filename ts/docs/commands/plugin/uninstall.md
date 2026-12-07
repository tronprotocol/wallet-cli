# wallet-cli plugin uninstall

Uninstall a plugin.

## Synopsis

```
wallet-cli plugin uninstall <name> [options]
```

## Description

Uninstalls a plugin and its command groups. From the next command on, its group words fail with `unknown_command`.

Settings the plugin read from `config.yaml` are left as written, so installing the plugin again restores its behaviour. When `config.yaml` still holds credentials the plugin declares, the result names them in `credentialsLeft` and a warning says so. Both reflect `config.yaml` as it was read when the command started; a `config` command run at the same time is not seen. They stay protected and masked (see [`config`](../config.md)); remove one with `wallet-cli config <key> --unset`. The files of uninstalled versions stay under the wallet-cli home directory (`plugins/<name>/versions/`); delete that directory to reclaim the space.

## Arguments

| Argument | Meaning |
|---|---|
| `<name>` | The installed name of the plugin, as `plugin list` shows it (not a path or a package name) |

## Options

No command-specific options; the [global options](../index.md#global-options-every-command) only.

## Examples

```bash
wallet-cli plugin uninstall sunpump
```

```console
uninstalled sunpump 1.0.0
```

```bash
wallet-cli plugin uninstall sunpump -o json
```

```json
{"schema":"wallet-cli.result.v1","success":false,"command":"plugin.uninstall","error":{"code":"plugin_not_installed","message":"no installed plugin named sunpump; run plugin list to see the installed plugins"},"meta":{"durationMs":15,"warnings":[]}}
```

## Output

| Field | Type | Meaning |
|---|---|---|
| `name` | string | The uninstalled plugin |
| `version` | string | The version that was installed; absent when the installation could not be read |
| `uninstalled` | boolean | Always `true` |
| `credentialsLeft` | string[] | Credential keys the plugin declares that `config.yaml` held when the command started; absent when there are none or the installation could not be read |

## Exit status

`0` success · `1` execution failure (`io_error` — the plugin could not be uninstalled, or it was uninstalled and the change could not be confirmed on disk; the message says which) · `2` usage error (`invalid_value` — the name is not a plugin name; `plugin_not_installed`).

## See also

[`plugin install`](install.md) · [`plugin list`](list.md) · [`plugin update`](update.md)
