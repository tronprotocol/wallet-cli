# wallet-cli contract call

Read-only contract call.

## Synopsis

```
wallet-cli contract call --contract <address> --method <sig> [--params <json>] [options]
```

## Description

Calls a contract method as a constant (read-only) call on TRON or EVM: nothing is signed, nothing is broadcast, no fee is spent. No account is needed, and yours is never used as the caller — TRON calls from a fixed placeholder address, EVM sends no `from` — so a method that reads `msg.sender` does not answer for you.

The function signature and parameter types are supplied explicitly — no ABI is fetched or consulted. Parameters are a JSON array of `{type, value}` objects matching the method signature.

## Options

| Option | Description |
|---|---|
| `--contract <string>` | **Required.** Contract address — base58 on TRON, `0x` on EVM |
| `--method <string>` | **Required.** Function signature, e.g. `balanceOf(address)` |
| `--params <string>` | JSON array of ABI parameters as `{type,value}`; omit to pass none |

Plus the [global options](../index.md#global-options-every-command).

## Examples

```bash
wallet-cli contract call --contract TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf --method "balanceOf(address)" --params '[{"type":"address","value":"TMSgJxtPw29AFEHMXsjGo4kWV7UwbCToHJ"}]' --network nile
```

```console
Method  balanceOf
Result  - 0000000000000000000000000000000000000000000000000000000000000000 (raw)
```

```bash
wallet-cli contract call --contract TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf --method "balanceOf(address)" --params '[{"type":"address","value":"TMSgJxtPw29AFEHMXsjGo4kWV7UwbCToHJ"}]' --network nile -o json
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"contract.call","data":{"contract":"TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf","method":"balanceOf(address)","result":["0000000000000000000000000000000000000000000000000000000000000000"]},"meta":{"durationMs":15,"warnings":[]},"chain":{"family":"tron","network":"tron:3448148188","chainId":"3448148188"}}
```

On TRON, `data.result` contains the node's `constant_result` array. A single element can span multiple 32-byte ABI words. For the same `balanceOf(address)` call on an EVM network, `data.result` is a single `0x`-prefixed string.

```bash
wallet-cli contract call --contract 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238 --method "balanceOf(address)" --params '[{"type":"address","value":"0x541B10b92b45C08513e67bb8209f035D810212B6"}]' --network sepolia
```

```console
Method  balanceOf
Result  0x0000000000000000000000000000000000000000000000000000000000000000 (raw)
```

```json
{"schema":"wallet-cli.result.v1","success":true,"command":"contract.call","data":{"contract":"0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238","method":"balanceOf(address)","result":"0x0000000000000000000000000000000000000000000000000000000000000000"},"meta":{"durationMs":236,"warnings":[]},"chain":{"family":"evm","network":"eip155:11155111","chainId":"11155111"}}
```

## Output

| Field | Type | Meaning |
|---|---|---|
| `contract` | string | Contract address called |
| `method` | string | Method signature invoked |
| `result` | string[] \| string | Raw ABI-encoded return data. On TRON it is the node's `constant_result` array verbatim — the CLI does no splitting or re-chunking; on EVM, a single `0x` string. Decode per the method's return type |

## Exit status

`0` success · `1` execution failure (`rpc_error`; `execution_reverted` — the call reverted, with `error.details.revertData` when the node returned any; `invalid_node_response` — a malformed reply) · `2` usage error (`invalid_value` — bad signature or params JSON).

## See also

[`contract send`](send.md) · [`contract info`](info.md) · [`token balance`](../token/balance.md)
