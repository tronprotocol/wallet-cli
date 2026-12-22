<h1 align="center">wallet-cli</h1>

<h4 align="center">
  A command-line wallet for <a href="https://tron.network">TRON</a> and selected EVM networks — interactive in Java, agent-first in TypeScript
</h4>

<p align="center">
  <a href="https://github.com/tronprotocol/wallet-cli/issues"><img src="https://img.shields.io/github/issues/tronprotocol/wallet-cli.svg"></a>
  <a href="https://github.com/tronprotocol/wallet-cli/pulls"><img src="https://img.shields.io/github/issues-pr/tronprotocol/wallet-cli.svg"></a>
  <a href="https://github.com/tronprotocol/wallet-cli/graphs/contributors"><img src="https://img.shields.io/github/contributors/tronprotocol/wallet-cli.svg"></a>
  <a href="https://www.npmjs.com/package/@tron-walletcli/wallet-cli"><img src="https://img.shields.io/npm/v/@tron-walletcli/wallet-cli.svg"></a>
  <a href="https://github.com/tronprotocol/wallet-cli/blob/master/LICENSE"><img src="https://img.shields.io/github/license/tronprotocol/wallet-cli.svg"></a>
</p>

This repository holds **two independent implementations** that share the same purpose but target different users:

- **[Java](java/README.md)** — the original CLI. An interactive prompt (REPL) you drive by hand.
- **[TypeScript](ts/README.md)** — an agent-first rewrite for automation. Standard subcommands with a stable JSON envelope, built for scripts, CI, and AI agents.

Both manage TRON wallets, but they are independent implementations rather than interchangeable account stores. Do not assume every derived account has the same address across implementations: check the recorded BIP44 path when migrating. The TypeScript implementation additionally supports selected EVM networks.

## At a glance

|                        | [**Java**](java/README.md) — the original                                                                    | [**TypeScript**](ts/README.md) — agent-first rewrite                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **What it is**         | The original CLI.                                                                                            | A newer rewrite focused on programmatic integration.                                                                                                                                                                                                                                                                                               |
| **Runtime**            | JVM — built with Gradle, run as a `.jar`. Uses the [Trident](https://github.com/tronprotocol/trident) SDK.   | [Node.js](https://nodejs.org); supported versions are listed in the [TypeScript prerequisites](ts/README.md#install).                                                                                                                                                                                                                              |
| **Install**            | `git clone` + `cd wallet-cli/java && ./gradlew build` (see [Setup](java/README.md#setup))                    | `npm install -g @tron-walletcli/wallet-cli`                                                                                                                                                                                                                                                                                                        |
| **How you drive it**   | An **interactive prompt only** — start it, then type commands at `>`.                                        | **One-shot subcommands** — `wallet-cli <command>` from your shell. Only a few wallet commands prompt, for secrets, choices or confirmations.                                                                                                                                                                                                       |
| **Command style**      | PascalCase verbs: `RegisterWallet`, `SendCoin`, `GetBalance`. Amounts in **SUN** (1 TRX = 1,000,000 SUN).    | Noun-verb subcommands: `create`, `tx send`, `account balance`, with `--flags`.                                                                                                                                                                                                                                                                     |
| **Output for scripts** | Human-readable text.                                                                                         | Stable JSON via `-o json` ([`wallet-cli.result.v1`](ts/docs/machine-interface.md)) + fixed exit codes (`0`/`1`/`2`).                                                                                                                                                                                                                               |
| **Config / networks**  | `config.conf` endpoints, or `SwitchNetwork` at runtime. Mainnet · Nile · Shasta · custom.                    | `--network` flag / `config` command. Three TRON networks plus Ethereum, Sepolia, BNB Smart Chain, Base, and their testnets.                                                                                                                                                                                                                        |
| **Signing**            | Software keystore · Ledger.                                                                                  | Encrypted local keystore · Ledger. Secrets enter via stdin/TTY, never argv or dedicated secret environment variables.                                                                                                                                                                                                                              |
| **Feature scope**      | Wallets and transfers, staking, voting and rewards, governance, contracts, TRC10, and the on-chain exchange. | HD wallets, TRX/TRC20/TRC10 transfers, staking & delegation, voting & rewards, governance proposals & super-representative operation, contract call/deploy/governance, TRC10 issuance, the on-chain Bancor exchange, multi-sig, message signing, and on-chain queries; separately installed [plugins](ts/README.md#plugins) add protocol commands. |
| **Best for**           | People working in an interactive terminal session.                                                           | Scripting, CI pipelines, and AI agents.                                                                                                                                                                                                                                                                                                            |
| **Full docs**          | [java/README.md](java/README.md)                                                                             | [ts/README.md](ts/README.md)                                                                                                                                                                                                                                                                                                                       |

## Java — get a taste

Interactive only. Build it, start the prompt, then type commands:

```console
$ git clone https://github.com/tronprotocol/wallet-cli.git
$ cd wallet-cli/java && ./gradlew build && cd build/libs
$ java -jar wallet-cli.jar        # opens the interactive prompt
> RegisterWallet                  # prompts twice for the password, then for mnemonic length
> Login                           # unlock it
> GetAddress                      # your TRON address
> GetBalance                      # TRX balance
```

Full setup (config.conf, connecting to a node), the complete A–Z command list, and features like GasFree and multi-sig live in **[java/README.md](java/README.md)** — jump to [Setup](java/README.md#setup), [Quickstart](java/README.md#quickstart), [Commands](java/README.md#commands), or [GasFree](java/README.md#contracts-gasfree--chain-data).

## TypeScript — get a taste

Install from npm, then run subcommands directly from your shell:

```console
$ npm install -g @tron-walletcli/wallet-cli
$ wallet-cli create --label main               # prompts for a master password
$ wallet-cli account balance --network tron:3448148188
$ wallet-cli account balance -o json           # one wallet-cli.result.v1 JSON frame
```

Start at **[ts/README.md](ts/README.md)**, then:

- [Getting started](ts/docs/guide/getting-started.md) — create a wallet and send your first transaction
- [Command reference](ts/docs/commands/index.md) — every command, A–Z
- [Machine interface](ts/docs/machine-interface.md) — JSON envelope, exit codes, script safety
- [Plugins](ts/docs/guide/plugins.md) — install and manage additional command groups

## Which should I use?

- **Scripting, CI, or building an AI agent?** → the [TypeScript version](ts/README.md) — the JSON envelope and deterministic exit codes exist for exactly this.
- **Working interactively** — one long-running session at a `>` prompt, with the wallet unlocked once for the whole session? → the [Java version](java/README.md).
- **Just sending TRX/tokens or staking from your own machine?** → either works; the TypeScript CLI is the lighter install (`npm install -g`, no build step).

## Integrity Check

Starting with wallet-cli-4.7.0, files attached to the [GitHub releases](https://github.com/tronprotocol/wallet-cli/releases) are signed with a GPG key pair, and each file has a `.sig` signature file next to it. Verify the signature with the public key for the release. In each key below, the `sub` key signs the release files and the `pub` key is the primary key that certifies it:

- wallet-cli-4.7.0 up to and including wallet-cli-5.0.0:
  ```
  pub: 07B2 3298 AEA4 E006 BD9A 42DE 785F B96D 2C7C 3CA5
  sub: 1254 F859 D2B1 BD9F 66E7 107D F859 BCB4 4A28 290B
  uid: build@tron.network
  ```
- After wallet-cli-5.0.0:
  ```
  pub: EF0D EC5E 3371 0887 3D7F 6CD8 F250 6255 6682 1CF5
  sub: A00C 68FF 75A2 E766 F17F 4E89 5537 B049 7A79 1BAA
  uid: build@tron.network
  ```

The new key is confirmed by a [migration statement](./gpg-transition.asc) signed with the old key. To verify it, download the file and run:

```
gpg --keyserver hkps://keyserver.ubuntu.com --recv-keys 1254F859D2B1BD9F66E7107DF859BCB44A28290B
gpg --verify gpg-transition.asc
```

The output should contain `Good signature` and `using RSA key 1254F859D2B1BD9F66E7107DF859BCB44A28290B`, the old signing subkey, and the new keys named in the statement should match the fingerprints above. From January 3, 2027, gpg also prints `Note: This key has expired!`. This is expected, as the statement was signed before the old signing subkey expired.

To verify release files signed with the new key, fetch it with:

```
gpg --keyserver hkps://keyserver.ubuntu.com --recv-keys EF0DEC5E337108873D7F6CD8F250625566821CF5
```
