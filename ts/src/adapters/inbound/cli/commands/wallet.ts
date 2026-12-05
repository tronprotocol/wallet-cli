import { existsSync } from "node:fs";
import { z } from "zod";
import type { CommandDefinition, ExclusiveGroup } from "../contracts/index.js";
import { Schemas } from "../schemas/index.js";
import { CommandRegistry } from "../registry/index.js";
import { accountRef, camelToKebab, ciEnum } from "../arity/index.js";
import type { QrDisplay, QrEncoder } from "../../../../application/ports/qr-encoder.js";
import type { BackupOperation } from "../../../../application/ports/backup-records.js";
import type { WalletService } from "../../../../application/use-cases/wallet-service.js";
import { DEFAULT_SCAN_LIMIT } from "../../../../application/services/ledger-account.js";
import { ChainFamily, CHAIN_FAMILIES, FAMILIES } from "../../../../domain/family/index.js";
import { errorMessage, UsageError } from "../../../../domain/errors/index.js";
import { passwordPolicyErrors } from "../../../../domain/wallet/password-policy.js";
import { readBoundedTextFile } from "./artifact.js";
import { pqKeyPairFromSecretHex, type PqSchemeName } from "../../../../domain/pq/index.js";
import { CliError } from "../../../../domain/errors/index.js";
import { TextFormatters } from "../render/index.js";

const LEDGER_APP_BY_FAMILY: Partial<Record<ChainFamily, string>> = Object.fromEntries(
  CHAIN_FAMILIES.flatMap((f) => (FAMILIES[f].ledger ? [[f, FAMILIES[f].ledger!.app]] : [])),
);
const FAMILY_BY_LEDGER_APP: Record<string, ChainFamily> = Object.fromEntries(
  (Object.entries(LEDGER_APP_BY_FAMILY) as [ChainFamily, string][]).map(([f, app]) => [app, f]),
);
const LEDGER_APPS = CHAIN_FAMILIES.map((f) => LEDGER_APP_BY_FAMILY[f]).filter(
  (a): a is string => a !== undefined,
) as [string, ...string[]];
export const walletImportLedgerFields = z.object({
  app: ciEnum(LEDGER_APPS).describe(
    // Device app selection is independent of --network.
    "Ledger app to open on the device; selects the chain family",
  ),
  index: z.coerce
    .number()
    .int()
    .nonnegative()
    .optional()
    // A schema default would count as a second locator when --path or --address is supplied.
    .describe(
      "Ledger Live account index (m/44'/<coin>'/<index>'/0/0); defaults to 0 when no locator is given",
    ),
  path: z.string().optional().describe("explicit derivation path"),
  address: z.string().optional().describe("known address to locate by bounded scan"),
  scanLimit: z.coerce
    .number()
    .int()
    .positive()
    .default(DEFAULT_SCAN_LIMIT)
    .describe("how many indexes to scan when using --address"),
  label: Schemas.label()
    .optional()
    .describe("human-friendly unique account label, 1-64 chars; omit to auto-generate"),
});
export const walletImportLedgerExclusive: ExclusiveGroup[] = [
  {
    label: "where the account is on the device; omit all three for index 0",
    flags: ["index", "path", "address"],
    select: "at-most-one",
  },
];
const PQ_SCHEME_BY_FLAG: Record<string, PqSchemeName> = {
  "fn-dsa-512": "FN_DSA_512",
  "ml-dsa-44": "ML_DSA_44",
};
const PQ_SCHEME_FLAGS = Object.keys(PQ_SCHEME_BY_FLAG) as [string, ...string[]];
const pqSchemeField = () =>
  ciEnum(PQ_SCHEME_FLAGS).describe(
    "post-quantum signature scheme: fn-dsa-512 (Falcon-512) or ml-dsa-44 (Dilithium2)",
  );

const PQ_CREATED_NOTES = [
  "Post-quantum key is encrypted locally and was not printed. It has no recovery phrase.",
  "It signs TRON transactions only, on networks that enable its scheme.",
  "Run `backup` before funding it and store the file offline.",
];

const KEYSTORE_MAX_BYTES = 64 * 1024;

function readKeystoreFile(path: string): unknown {
  if (!existsSync(path))
    throw new UsageError("keystore_not_found", errorMessage`no keystore file at ${path}`);
  const raw = readBoundedTextFile(path, KEYSTORE_MAX_BYTES, "keystore file");
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new UsageError("invalid_keystore", errorMessage`${path} is not valid JSON`);
  }
}

// UTC bounds are inclusive instants; a bare date means midnight, not the whole day.
const UTC_DATETIME = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/;

function utcInstant(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const [, y, mo, d, h = "00", mi = "00", s = "00"] = UTC_DATETIME.exec(value)!;
  return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
}

function utcDateTime(describe: string) {
  return z
    .string()
    .refine((v) => {
      const m = UTC_DATETIME.exec(v);
      if (!m) return false;
      // Date normalizes invalid calendar values; require an exact round trip.
      const iso = utcInstant(v)!;
      const parsed = new Date(iso);
      return (
        !Number.isNaN(parsed.getTime()) && parsed.toISOString().replace(/\.\d{3}Z$/, "Z") === iso
      );
    }, "expected YYYY-MM-DD or 'YYYY-MM-DD HH:mm:ss' (UTC)")
    .optional()
    .describe(`${describe}; format YYYY-MM-DD or 'YYYY-MM-DD HH:mm:ss', parsed as UTC`);
}

// A pipe or file has no columns.
function stdoutDisplay(): QrDisplay {
  return { isTTY: process.stdout.isTTY === true, columns: process.stdout.columns ?? 0 };
}

// Records name each export by the command that made it.
const BACKUP_OPERATION_SPELLING: Record<BackupOperation, string> = {
  "native-export": "backup",
  "keystore-export": "backup --keystore",
};

export function registerWalletCommands(
  reg: CommandRegistry,
  services: {
    walletService: WalletService;
    qr?: QrEncoder;
  },
): void {
  const wallets = services.walletService;
  const empty = z.object({});

  const createFields = z.object({
    label: Schemas.label()
      .optional()
      .describe("human-friendly unique account label, 1-64 chars; omit to auto-generate"),
    scheme: pqSchemeField()
      .optional()
      .describe(
        "create a post-quantum TRON account with this scheme (fn-dsa-512 or ml-dsa-44) instead of an HD wallet",
      ),
  });
  reg.add({
    path: ["create"],
    network: "none",
    wallet: "none",
    auth: "required",
    passwordMode: "establish",
    interactive: true,
    promptHints: { label: "default-label" },
    summary: "Create a new HD wallet (BIP39 seed), or a post-quantum TRON account",
    description:
      "Create a new HD wallet (BIP39 seed). Derives one address per chain family\n" +
      "from the same seed; the recovery phrase is encrypted locally and never printed.\n" +
      "With --scheme, create a post-quantum TRON account instead: one random FN-DSA-512 or\n" +
      "ML-DSA-44 key with no recovery phrase, so back it up before funding it.",
    fields: createFields,
    input: createFields,
    examples: [
      { cmd: "wallet-cli create --label main" },
      { cmd: "wallet-cli create --scheme fn-dsa-512 --label pq" },
    ],
    formatText: (data, ctx) =>
      TextFormatters.walletCreated(
        "Created",
        (data as { type?: unknown }).type === "pq"
          ? PQ_CREATED_NOTES
          : [
              "Recovery phrase is encrypted locally and was not printed.",
              "Run `backup` soon and store the file offline.",
            ],
      )(data, ctx),
    run: async (_ctx, _net, input) => {
      return input.scheme === undefined
        ? wallets.create(input.label)
        : wallets.createPq(PQ_SCHEME_BY_FLAG[input.scheme]!, input.label);
    },
  } satisfies CommandDefinition);

  const importMnemonicFields = z.object({
    label: Schemas.label()
      .optional()
      .describe(
        "human-friendly unique account label, 1-64 chars; omit to auto-generate; the mnemonic is entered interactively (hidden)",
      ),
  });
  reg.add({
    path: ["import", "mnemonic"],
    network: "none",
    wallet: "none",
    auth: "required",
    passwordMode: "establish",
    interactive: true,
    secretsTtyOnly: true,
    promptHints: { label: "default-label" },
    summary: "Import a BIP39 mnemonic phrase",
    description:
      "Import a BIP39 mnemonic phrase. Derives one address per chain family from the same\n" +
      "seed, the same as `create`. The recovery phrase and master password are read\n" +
      "interactively from the TTY (hidden input); they never touch argv or stdin.",
    fields: importMnemonicFields,
    input: importMnemonicFields,
    examples: [{ cmd: "wallet-cli import mnemonic --label main" }],
    formatText: TextFormatters.walletCreated("Imported", [
      "Recovery phrase was read from hidden input and was not printed.",
    ]),
    run: async (ctx, _net, input) => {
      const secret = await ctx.secrets.resolveSecret("mnemonic");
      return wallets.importMnemonic(secret, input.label);
    },
  } satisfies CommandDefinition);

  const importPrivateKeyFields = z.object({
    label: Schemas.label()
      .optional()
      .describe(
        "human-friendly unique account label, 1-64 chars; omit to auto-generate; the private key is entered interactively (hidden)",
      ),
  });
  reg.add({
    path: ["import", "private-key"],
    network: "none",
    wallet: "none",
    auth: "required",
    passwordMode: "establish",
    interactive: true,
    secretsTtyOnly: true,
    promptHints: { label: "default-label" },
    summary: "Import a raw private key",
    description:
      "Import a raw private key. The private key and master password are read\n" +
      "interactively from the TTY (hidden input); they never touch argv or stdin.\n" +
      "One key yields an address on every chain family.",
    fields: importPrivateKeyFields,
    input: importPrivateKeyFields,
    examples: [{ cmd: "wallet-cli import private-key --label hot" }],
    formatText: TextFormatters.walletCreated("Imported", [
      "Private key was read from hidden input and was not printed.",
    ]),
    run: async (ctx, _net, input) => {
      const secret = await ctx.secrets.resolveSecret("privateKey");
      return wallets.importPrivateKey(secret, input.label);
    },
  } satisfies CommandDefinition);

  const importPqKeyFields = z.object({
    scheme: pqSchemeField(),
    label: Schemas.label()
      .optional()
      .describe(
        "human-friendly unique account label, 1-64 chars; omit to auto-generate; the key is entered interactively (hidden)",
      ),
  });
  reg.add({
    path: ["import", "pq-key"],
    network: "none",
    wallet: "none",
    auth: "required",
    passwordMode: "establish",
    interactive: true,
    secretsTtyOnly: true,
    promptHints: { label: "default-label" },
    summary: "Import a post-quantum (FN-DSA-512 / ML-DSA-44) TRON key",
    description:
      "Import a post-quantum secret key as a TRON account. Paste it as hex: the bare secret key,\n" +
      "or the bytes the Java wallet-cli saves (for FN-DSA-512, the secret key followed by the\n" +
      "public key). The key and master password are read interactively from the TTY (hidden\n" +
      "input); they never touch argv or stdin.",
    fields: importPqKeyFields,
    input: importPqKeyFields,
    examples: [{ cmd: "wallet-cli import pq-key --scheme fn-dsa-512 --label pq" }],
    formatText: TextFormatters.walletCreated("Imported", [
      "Post-quantum key was read from hidden input and was not printed.",
    ]),
    run: async (ctx, _net, input) => {
      const scheme = PQ_SCHEME_BY_FLAG[input.scheme]!;
      const secret = await ctx.secrets.resolvePqKey((hex) => {
        try {
          pqKeyPairFromSecretHex(scheme, hex).secretKey.fill(0);
          return null;
        } catch (e) {
          if (e instanceof CliError) return e.message;
          throw e;
        }
      });
      return wallets.importPqKey(scheme, secret, input.label);
    },
  } satisfies CommandDefinition);

  // Read and parse the file before prompting; passwordMode would prompt during dispatch.
  const importKeystoreFields = z.object({
    path: z.string().min(1).describe("path to the keystore JSON file"),
    label: Schemas.label()
      .optional()
      .describe("human-friendly unique account label, 1-64 chars; omit to auto-generate"),
  });
  reg.add({
    path: ["import", "keystore"],
    network: "none",
    wallet: "none",
    auth: "required",
    interactive: true,
    secretsTtyOnly: true,
    positionals: [{ field: "path" }],
    promptHints: { label: "default-label" },
    requires: ["the keystore file's own password — entered interactively in a TTY"],
    summary: "Import a Web3 keystore file",
    description:
      "Import a single account from a standard Web3 keystore JSON (TronLink, `backup --keystore`).\n" +
      "It carries one private key, so nothing can be derived from it. The master password and the\n" +
      "keystore's own password are read interactively from the TTY (hidden input); they never touch\n" +
      "argv or stdin.",
    fields: importKeystoreFields,
    input: importKeystoreFields,
    examples: [
      { cmd: "wallet-cli import keystore ./tronlink-export.json" },
      { cmd: "wallet-cli import keystore ./tronlink-export.json --label imported" },
    ],
    formatText: TextFormatters.walletCreated("Imported", [
      "The keystore password was read from hidden input and was not printed.",
    ]),
    run: async (ctx, _net, input) => {
      const file = readKeystoreFile(input.path);
      const mode = wallets.isInitialized() ? "verify" : "set";
      await ctx.secrets.primePassword({ mode, verify: (pw) => wallets.verifyPassword(pw) });
      const keystorePassword = await ctx.prompt.hidden({
        label: "Keystore file password (hidden)",
      });
      return wallets.importKeystore(file, keystorePassword, input.label);
    },
  } satisfies CommandDefinition);

  reg.add({
    path: ["import", "ledger"],
    network: "none",
    wallet: "none",
    auth: "none",
    interactive: true,
    promptHints: {
      label: "default-label",
      index: "skip",
      path: "skip",
      address: "skip",
      scanLimit: "skip",
    },
    requires: ["a connected, unlocked Ledger with the selected app (--app) open"],
    summary: "Register a Ledger account (signs on the device)",
    fields: walletImportLedgerFields,
    input: walletImportLedgerFields,
    exclusive: walletImportLedgerExclusive,
    examples: [
      { cmd: "wallet-cli import ledger --app tron --index 0 --label cold" },
      { cmd: "wallet-cli import ledger --app ethereum --index 0 --label cold-evm" },
    ],
    formatText: TextFormatters.walletLedger,
    run: async (ctx, _net, input) => {
      const family: ChainFamily = FAMILY_BY_LEDGER_APP[input.app]!;
      const hasLocator =
        input.index !== undefined || input.path !== undefined || input.address !== undefined;
      const path =
        hasLocator || !ctx.prompt.isTTY()
          ? await wallets.ledgerPath(ctx.deadline, family, input)
          : await wallets.selectLedgerPath(
              ctx.deadline,
              family,
              ctx.prompt,
              `Select ${family} account (Ledger Live template; use --path for another scheme)`,
            );
      ctx.emit({ type: "deriving-address" });
      return wallets.importLedger(ctx.deadline, family, path, input.label);
    },
  } satisfies CommandDefinition);

  const importWatchFields = z.object({
    address: z
      .string()
      .min(1)
      .describe(
        "watch-only address to track; TRON base58 (T...) or EVM hex (0x...), detected from the value",
      ),
    label: Schemas.label()
      .optional()
      .describe("human-friendly unique account label, 1-64 chars; omit to auto-generate"),
  });
  reg.add({
    path: ["import", "watch"],
    network: "none",
    wallet: "none",
    auth: "none",
    interactive: true,
    promptHints: { label: "default-label" },
    summary: "Register a watch-only address",
    description:
      "Register a watch-only address (no secret). The chain family is detected from the\n" +
      "address format; the account is usable only on networks of that family.",
    fields: importWatchFields,
    input: importWatchFields,
    examples: [{ cmd: "wallet-cli import watch --address T... --label team-vault" }],
    formatText: TextFormatters.walletWatch,
    run: async (_ctx, _net, input) => {
      return wallets.importWatch(input.address, input.label);
    },
  } satisfies CommandDefinition);

  reg.add({
    path: ["list"],
    // Network selects the display family; listing requires no active account.
    network: "optional",
    wallet: "none",
    auth: "none",
    summary: "List wallets/accounts (no unlock needed)",
    description:
      "List every local account, grouped by HD seed and by type; no unlock needed. The address " +
      "column shows the family of the selected network; JSON output always carries every " +
      "family's address.",
    fields: empty,
    input: empty,
    examples: [
      { cmd: "wallet-cli list" },
      { cmd: "wallet-cli list --network sepolia" },
      { cmd: "wallet-cli list --output json" },
    ],
    formatText: TextFormatters.walletList,
    run: async (context, network) => {
      const unreadable = wallets.unreadableWallets();
      if (unreadable.length > 0) {
        context.warn(
          `${unreadable.length} account(s) use a wallet format this version does not understand ` +
            `and were skipped: ${unreadable.join(", ")}. Upgrade wallet-cli to use them.`,
        );
      }
      const accounts = wallets.list();
      if (context.output === "text" && network) {
        const hidden = accounts.filter((a) => !a.addresses[network.family]).length;
        if (hidden > 0) {
          context.warn(
            `${hidden} account(s) have no ${network.family} address and are not shown; ` +
              "use --network to switch, or --output json to see every family",
          );
        }
      }
      return accounts;
    },
  } satisfies CommandDefinition);

  const setActiveFields = z.object({
    account: z
      .string()
      .min(1)
      .describe("accountId, label, or address to make active for future commands"),
  });
  reg.add({
    path: ["use"],
    network: "none",
    wallet: "none",
    auth: "none",
    positionals: [{ field: "account" }],
    summary: "Set the active account",
    fields: setActiveFields,
    input: setActiveFields,
    examples: [{ cmd: "wallet-cli use main" }],
    formatText: TextFormatters.walletUse,
    run: async (_ctx, _net, input) => {
      return wallets.use(input.account);
    },
  } satisfies CommandDefinition);

  const currentFields = z.object({
    qr: z
      .boolean()
      .default(false)
      .describe(
        "render a terminal receive QR containing exactly the receive address for the selected network; text TTY only",
      ),
  });
  reg.add({
    path: ["current"],
    network: "optional",
    wallet: "optional",
    auth: "none",
    summary: "Show the current active account",
    description:
      "Show the selected account locally, with one address line per chain family it has. --qr " +
      "appends a scannable receive-address QR in text mode, for the family of the selected " +
      "network. Neither unlocks the keystore nor contacts the node.",
    fields: currentFields,
    input: currentFields,
    examples: [
      { cmd: "wallet-cli current" },
      { cmd: "wallet-cli current --qr" },
      { cmd: "wallet-cli current --qr --account main" },
      { cmd: "wallet-cli current --qr --network sepolia" },
    ],
    formatText: TextFormatters.walletCurrent,
    run: async (context, network, input) => {
      const descriptor = wallets.current(context.activeAccount);
      if (!input.qr) return descriptor;
      const address = network ? descriptor.addresses[network.family] : undefined;
      if (!address) {
        // Never fall back to another family for a receive address.
        throw new UsageError(
          "family_mismatch",
          `selected account has no ${network?.family} address; ${network?.id} cannot receive to it`,
        );
      }
      // Validate the receive family for every output format before rendering.
      if (context.output !== "text") return { ...descriptor, receiveAddress: address };
      const qr = services.qr?.encode(address, stdoutDisplay()) ?? null;
      if (!qr) {
        context.warn(
          "terminal is non-interactive or too narrow for a complete QR code; showing the full address only",
        );
        return descriptor;
      }
      return {
        ...descriptor,
        receiveQr: qr,
        receiveAddress: address,
      };
    },
  } satisfies CommandDefinition);

  const renameFields = z.object({
    account: z.string().min(1).describe("accountId, current label, or address to rename"),
    label: Schemas.label().describe("new unique label, 1-64 chars"),
  });
  reg.add({
    path: ["rename"],
    network: "none",
    wallet: "none",
    auth: "none",
    positionals: [{ field: "account" }],
    summary: "Rename an account label",
    fields: renameFields,
    input: renameFields,
    examples: [{ cmd: "wallet-cli rename main --label primary" }],
    formatText: TextFormatters.walletRename,
    run: async (_ctx, _net, input) => {
      return wallets.rename(input.account, input.label);
    },
  } satisfies CommandDefinition);

  const addAccountFields = z.object({
    seedId: z
      .string()
      .min(1)
      .optional()
      .describe("seed id (wlt_…) of the HD wallet to derive from; takes precedence over --account"),
    account: accountRef(
      "accountId, label, or address belonging to the HD wallet; defaults to the active account",
      { optional: true },
    ),
    index: z.coerce
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("address index in m/44'/<coin>'/0'/0/<index>; omit to use the next free index"),
    label: Schemas.label()
      .optional()
      .describe(
        "label for the new derived account, 1-64 chars, unique; omit to auto-generate <wallet-name>-<index>",
      ),
  });
  reg.add({
    path: ["derive"],
    network: "none",
    wallet: "none",
    auth: "required",
    summary: "Derive the next HD account from a seed wallet",
    description: "Derive one address per family using m/44'/<coin>'/0'/0/<index>.",
    fields: addAccountFields,
    input: addAccountFields,
    examples: [
      { cmd: "wallet-cli derive" },
      { cmd: "wallet-cli derive --account main" },
      { cmd: "wallet-cli derive --seed-id wlt_ab12cd34" },
    ],
    formatText: TextFormatters.walletDerive,
    run: async (ctx, _net, input) => {
      return wallets.derive(input, (message) => ctx.warn(message));
    },
  } satisfies CommandDefinition);

  const deleteFields = z.object({
    account: accountRef("account or wallet to delete, addressed by accountId, label, or address"),
    yes: z
      .boolean()
      .default(false)
      .describe("skip the interactive confirmation; required for non-TTY deletion"),
  });
  reg.add({
    path: ["delete"],
    network: "none",
    wallet: "none",
    auth: "none",
    interactive: true,
    positionals: [{ field: "account" }],
    summary: "Delete a wallet/account and clean orphan labels",
    fields: deleteFields,
    input: deleteFields,
    examples: [{ cmd: "wallet-cli delete old --yes" }],
    formatText: TextFormatters.walletDelete,
    run: async (ctx, _net, input) => {
      const deletionWarning = wallets.deletionWarning(input.account);
      if (deletionWarning) ctx.warn(deletionWarning);
      if (!input.yes) {
        if (!ctx.prompt.isTTY()) {
          throw new UsageError(
            "tty_required",
            "deletion needs confirmation: pass --yes or run in a terminal",
          );
        }
        const d = wallets.describe(input.account);
        const expect = d.label ?? d.accountId;
        const kind = d.label ? "label" : "account";
        const ok = await ctx.prompt.confirm({
          label: `Delete ${expect}? Type the exact ${kind} "${expect}" to confirm`,
          expect,
        });
        if (!ok) throw new UsageError("aborted", "deletion not confirmed");
      }
      return wallets.delete(input.account, (warning) => ctx.warn(warning));
    },
  } satisfies CommandDefinition);

  // Check exportability before asking for a password; Ledger-only stores may have none.
  const backupFields = z.object({
    account: accountRef(
      "account or wallet to export, addressed by accountId, label, or address; with --records, the account whose exports to list",
      { optional: true },
    ),
    keystore: z
      .boolean()
      .optional()
      .describe(
        "export as a standard Web3 keystore JSON instead of the native format; omit in an interactive terminal to choose",
      ),
    out: z
      .string()
      .optional()
      .describe(
        "output file path; omit to write ./<accountId>-<timestamp>.json in the current directory (.keystore.json with --keystore); file is created with mode 0600 and never overwritten",
      ),
    records: z
      .boolean()
      .default(false)
      .describe("list past secret exports instead of exporting anything"),
    from: utcDateTime("with --records: only records at or after this UTC time"),
    to: utcDateTime("with --records: only records at or before this UTC time"),
    limit: z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .describe("with --records: maximum records to return; omit for all"),
    // Leave omission distinguishable from explicit zero so the --records guard can reject it.
    offset: z.coerce.number().int().min(0).optional().describe("with --records: pagination offset"),
  });
  const RECORD_FILTERS = ["from", "to", "limit", "offset"] as const;
  const backupInput = backupFields.superRefine((v, c) => {
    if (v.records) {
      for (const flag of ["keystore", "out"] as const) {
        if (v[flag] !== undefined && v[flag] !== false) {
          c.addIssue({
            code: "custom",
            path: [flag],
            message: `--${camelToKebab(flag)} exports a file; it cannot be combined with --records`,
            params: { errorCode: "invalid_option" },
          });
        }
      }
      return;
    }
    if (v.account === undefined) {
      c.addIssue({
        code: "custom",
        path: ["account"],
        message: "an account is required unless --records is given",
      });
    }
    for (const flag of RECORD_FILTERS) {
      if (v[flag] !== undefined) {
        c.addIssue({
          code: "custom",
          path: [flag],
          message: `--${flag} filters the export log; it needs --records`,
        });
      }
    }
  });
  reg.add({
    path: ["backup"],
    // The selected network chooses which family key a keystore export contains.
    network: "optional",
    wallet: "none",
    auth: "required",
    interactive: true,
    positionals: [{ field: "account" }],
    summary: "Export an account's secret (native or --keystore); audit exports with --records",
    description:
      "Export an account's secret to a 0600 file — the native backup format, or a standard Web3\n" +
      "keystore JSON with --keystore (importable by TronLink and others, encrypted with your master\n" +
      "password). A keystore holds a single private key, so an HD account exports only its current\n" +
      "derived key; use the native backup to move a whole seed.\n\n" +
      "The secret is written only to the file, never to stdout; watch-only and Ledger accounts have\n" +
      "none to export. Files default to the CURRENT DIRECTORY — do not run this in a shared directory\n" +
      "or a git repository.\n\n" +
      "With --records and no account, nothing is exported: it shows the local audit log of past\n" +
      "exports instead — one row per 'backup' and 'backup --keystore', newest first, with the file\n" +
      "each secret went to. Imports are not logged. The log keeps the most recent 1000 entries.",
    fields: backupFields,
    input: backupInput,
    promptHints: { from: "skip", to: "skip", limit: "skip", offset: "skip" },
    skipGapFill: (argv) => (argv.records ? ["account", "out"] : []),
    commandIdFor: (input) => (input.records ? "backup.records" : "backup"),
    examples: [
      { cmd: "wallet-cli backup main --out ~/main-backup.json --password-stdin" },
      { cmd: "wallet-cli backup main --keystore --password-stdin" },
      { cmd: "wallet-cli backup --records --limit 20" },
      { cmd: "wallet-cli backup --records --account main --from 2026-08-01" },
    ],
    formatText: TextFormatters.walletBackup,
    run: async (ctx, network, input) => {
      if (input.records) {
        const { records, pagination } = wallets.backupRecords({
          from: utcInstant(input.from),
          to: utcInstant(input.to),
          limit: input.limit,
          offset: input.offset,
          account: input.account,
        });
        return {
          records: records.map((r) => ({
            ...r,
            operation: BACKUP_OPERATION_SPELLING[r.operation],
          })),
          pagination,
        };
      }
      const account = input.account!;
      wallets.assertExportable(account);
      const family = (network ?? ctx.networkRegistry.resolveDefault()).family;
      // Password-stdin skips format prompts and defaults to native backup.
      const keystore =
        input.keystore ??
        (ctx.prompt.isTTY() && !ctx.secrets.has("password")
          ? await ctx.prompt.select({
              label: "Backup format",
              choices: [
                {
                  value: false,
                  label: "Native wallet backup (recovery phrase for the whole HD wallet)",
                },
                {
                  value: true,
                  label: `Web3 keystore (single ${family.toUpperCase()} private key)`,
                },
              ],
            })
          : false);
      await ctx.secrets.primePassword({
        mode: "verify",
        verify: (pw) => wallets.verifyPassword(pw),
      });
      return keystore
        ? wallets.backupKeystore(account, input.out, ctx.secrets.read("password"), family)
        : wallets.backup(account, input.out, (m) => ctx.warn(m));
    },
  } satisfies CommandDefinition);

  const changePasswordFields = z.object({
    yes: z
      .boolean()
      .default(false)
      .describe("skip the confirmation prompt; required in non-TTY use"),
  });
  reg.add({
    path: ["change-password"],
    network: "none",
    wallet: "none",
    auth: "required",
    passwordMode: "verify",
    interactive: true,
    secretsTtyOnly: true,
    requiresAfterAuth: ["the new master password — entered interactively in a TTY"],
    summary: "Change the master password (re-encrypt keystores)",
    description:
      "Change the master password. Re-encrypts every software wallet keystore with the\n" +
      "new password (Ledger / watch-only accounts are unaffected). Passwords are read\n" +
      "interactively from the TTY (hidden input); they never touch argv or stdin.\n" +
      "If a write fails, the error says which password is in effect.",
    fields: changePasswordFields,
    input: changePasswordFields,
    examples: [{ cmd: "wallet-cli change-password" }],
    formatText: TextFormatters.passwordChanged,
    run: async (ctx, _net, input) => {
      // Dispatch has verified and primed the current password from the TTY.
      const oldPassword = ctx.secrets.read("password");

      const newPassword = await ctx.prompt.hidden({
        label: "New master password (hidden)",
        confirm: true,
        confirmLabel: "Confirm new password",
        validate: (s) => {
          const e = passwordPolicyErrors(s);
          return e.length ? e.join("; ") : null;
        },
      });
      if (newPassword === oldPassword) {
        throw new UsageError("invalid_value", "the new password must differ from the current one");
      }

      if (!input.yes) {
        if (!ctx.prompt.isTTY()) {
          throw new UsageError(
            "tty_required",
            "password change needs confirmation: pass --yes or run in a terminal",
          );
        }
        const count = wallets.softwareWalletCount();
        const ok = await ctx.prompt.confirm({
          label: `Re-encrypt ${count} software wallet(s) with the new password?`,
        });
        if (!ok) throw new UsageError("aborted", "password change not confirmed");
      }
      return wallets.changePassword(oldPassword, newPassword);
    },
  } satisfies CommandDefinition);
}
