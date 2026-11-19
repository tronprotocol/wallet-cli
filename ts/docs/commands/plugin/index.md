# wallet-cli plugin

Install, list, update and uninstall plugins.

## Synopsis

```
wallet-cli plugin COMMAND
```

## Description

A plugin adds one or more command groups to wallet-cli. Plugins are added with `plugin install`, kept under the wallet-cli home directory (`plugins/`), and uninstalled with `plugin uninstall`.

Plugins run inside wallet-cli with the wallet's privileges: nothing isolates them, and packages are neither signed nor reviewed. Install plugins only from sources you trust. See the [plugin guide](../../guide/plugins.md).

## Commands

| Command | Description |
|---|---|
| [`plugin install`](install.md) | Install a plugin |
| [`plugin list`](list.md) | List installed plugins |
| [`plugin update`](update.md) | Update installed plugins from their sources |
| [`plugin uninstall`](uninstall.md) | Uninstall a plugin |

## See also

[Plugin guide](../../guide/plugins.md) · [machine interface: plugins](../../machine-interface.md#plugins) · [`config`](../config.md) (`pluginRegistry`)
