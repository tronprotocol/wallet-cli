# Getting Started

Create a wallet, fund it on the Nile testnet, check the balance, and send your first transaction — about 10 minutes end to end. Everything here runs on **Nile** (test TRX, no real value).

Prerequisite: wallet-cli is installed — `wallet-cli --version` prints a version number. If it doesn't, see [Install](../../README.md#install).

## 1. Create a wallet

```bash
wallet-cli create --label main
```

You will be prompted for a **master password** — it encrypts all local secrets and cannot be recovered if you lose it. It must be at least 8 characters and include an uppercase letter, a lowercase letter, a digit, and a special character.

Alternatively, supply the password from a password manager instead of the prompt; it keeps the password out of your shell history and plaintext files. The example uses the [1Password CLI](https://developer.1password.com/docs/cli/): install it, sign in, and save the master password as the referenced item first. Run either this command or the one above, not both:

```bash
op read "op://Private/wallet-cli/password" | wallet-cli create --label main --password-stdin
```

`create` does **not** print your recovery phrase — the seed is encrypted locally. To get a written backup, run [`backup`](../commands/backup.md), which writes a `0600` file containing the plaintext BIP39 mnemonic; store that file offline. The mnemonic restores the HD wallet; a [keystore export](../commands/backup.md) restores only the exported account key.

Already have a mnemonic or private key? Use [`import mnemonic`](../commands/import/mnemonic.md) or [`import private-key`](../commands/import/private-key.md) instead.

Confirm the new account exists:

```bash
wallet-cli list
```

```console
HD  wlt_4473p34m
└─ [0] main  TMSgJxtPw29AFEHMXsjGo4kWV7UwbCToHJ  (active)
```

The `T…` string is your TRON address, the same on every TRON network. The account also has an EVM `0x` address, derived from the same seed — `wallet-cli current` prints both, and `list` shows whichever family `--network` selects. `(active)` marks the account commands act on by default; switch with `wallet-cli use <label>`.

## 2. Get test TRX

Open the [Nile faucet](https://nileex.io/join/getJoinPage), enter your `T…` address in the TRX faucet form, and follow its instructions. When the test TRX has arrived, check your balance:

```bash
wallet-cli account balance --network nile
```

```console
Label    main
Balance  1,976.489 TRX
```

Tip: set Nile as your default so you can drop `--network` while learning:

```bash
wallet-cli config defaultNetwork tron:3448148188
```

## 3. Send your first transaction

Sending a transaction takes your master password on stdin via `--password-stdin`. Read it without echoing it (bash or zsh), then pipe it in:

```bash
stty -echo; printf 'Master password: '; IFS= read -r MY_PASSWORD; stty echo; printf '\n'
printf '%s' "$MY_PASSWORD" | wallet-cli tx send --to TSx72ViULFepRGCS4PM5dP4FqD1d8qggCc --amount 1 --network nile --password-stdin
unset MY_PASSWORD
```

If you used 1Password in step 1, pipe the password from the same item instead:

```bash
op read "op://Private/wallet-cli/password" | wallet-cli tx send --to TSx72ViULFepRGCS4PM5dP4FqD1d8qggCc --amount 1 --network nile --password-stdin
```

The transaction is signed, submitted, and followed until it is confirmed or failed. If the command ends with the transaction still **submitted** (its time limit ran out, or you passed `--no-wait`), check where it landed:

```bash
wallet-cli tx status --txid <the txid you got back> --network nile
```

```console
TxID           1789b6e3d420d84f21013fa4e18ecd2c60df1accb7101fd71c2511b75835c0cd
Status         confirmed ✅
Block          #70,604,611
Confirmations  19
```

`pending` means wait and re-run; `failed` means the chain rejected it (see [troubleshooting](../troubleshooting.md)).

Not sure about a transaction? Rehearse it first — `--dry-run` builds and estimates without signing or broadcasting:

```bash
wallet-cli tx send --to TSx72ViULFepRGCS4PM5dP4FqD1d8qggCc --amount 1 --network nile --dry-run
```

## 4. Where to go next

- Send TRC20/TRC10 tokens (e.g. USDT): [Sending tokens](send-tokens.md)
- Manage bandwidth and energy: [Staking and resources](stake-and-resources.md)
- Vote for super representatives and claim voting rewards after staking: [`vote`](../commands/vote/index.md), [`reward`](../commands/reward/index.md)
- Hardware-wallet signing: [Ledger guide](ledger.md)
- Full transaction detail and receipts: [`tx info`](../commands/tx/info.md)
- Your history and holdings: [`account history`](../commands/account/history.md), [`account portfolio`](../commands/account/portfolio.md)
- Automating any of this: [Scripting guide](scripting.md)
- Add protocol command groups: [Plugins](plugins.md)
- What `tron:3448148188` / `tron:728126428` actually are: [Networks](../concepts/networks.md)

> **Before touching mainnet**: mainnet TRX is real money. Re-check the recipient address, prefer `--dry-run` first, and understand that a confirmed transaction cannot be reversed.
