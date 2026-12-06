// Values match java-tron's PQ1 release (Tron.proto `PQScheme`, PQSchemeRegistry) byte for byte.
export const PQ_SCHEMES = ["FN_DSA_512", "ML_DSA_44"] as const;
export type PqSchemeName = (typeof PQ_SCHEMES)[number];

export interface PqSchemeSpec {
  readonly name: PqSchemeName;
  /** `PQAuthSig.scheme` wire value; 0 is reserved and never valid. */
  readonly wireValue: number;
  /** Public key bytes as carried in `PQAuthSig.public_key`, without a header byte. */
  readonly publicKeyLength: number;
  /** Secret key bytes as the signer consumes them, without a header byte. */
  readonly secretKeyLength: number;
  /** Secret key bytes as the Java CLI persists them in a keystore. */
  readonly persistedKeyLength: number;
  readonly signatureMinLength: number;
  readonly signatureMaxLength: number;
  /** `getchainparameters` key that must be 1 before nodes accept the scheme. */
  readonly chainParameter: string;
}

export const PQ_SCHEME_SPECS: Readonly<Record<PqSchemeName, PqSchemeSpec>> = Object.freeze({
  FN_DSA_512: {
    name: "FN_DSA_512",
    wireValue: 1,
    publicKeyLength: 896,
    secretKeyLength: 1280,
    // f ‖ g ‖ F ‖ h: the public key is kept because BouncyCastle cannot derive h from f, g.
    persistedKeyLength: 1280 + 896,
    // header + nonce + minimal compressed s2 .. the cap nodes enforce after rejection sampling.
    signatureMinLength: 617,
    signatureMaxLength: 667,
    chainParameter: "getAllowFnDsa512",
  },
  ML_DSA_44: {
    name: "ML_DSA_44",
    wireValue: 2,
    publicKeyLength: 1312,
    secretKeyLength: 2560,
    persistedKeyLength: 2560,
    signatureMinLength: 2420,
    signatureMaxLength: 2420,
    chainParameter: "getAllowMlDsa44",
  },
});

export function isPqSchemeName(value: unknown): value is PqSchemeName {
  return typeof value === "string" && (PQ_SCHEMES as readonly string[]).includes(value);
}
