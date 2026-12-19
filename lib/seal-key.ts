// This Mac's key pair for the secrets the operator sets from the web app (lib/tasks/sealed.ts). It's made here the first
// time a report needs it (the watchdog's, or a6g connect app's), on a Mac that leads a team the web app shows. Its
// private half is kept only in the macOS Keychain, where the watchdog reads it without a prompt and the guard keeps
// agents from it, and is read only to open a secret sealed to it (lib/secret-set.ts); its public half goes with every
// report (lib/fleet.ts), and the web app seals to it. Forgetting the Keychain item makes a new pair at the next report:
// what was sealed to the old one then doesn't open, and is set again.
import { createHash, generateKeyPairSync } from "node:crypto";
import { readSecret, storeSecret } from "./keychain.ts";
import { isSealPrivateKey, publicOf, type SealKey, type SealPrivateKey } from "./tasks/sealed.ts";

export const SEAL_KEYCHAIN = ["a6g-seal", "machine"] as const;

// Where the private half is kept: the Keychain, or a stand-in the tests give.
export interface Vault {
  read(): string | null;
  store(text: string): boolean;
}
export const keychainVault: Vault = {
  read: () => readSecret(...SEAL_KEYCHAIN),
  // Through security's interactive mode (lib/keychain.ts), so the key is in no process's arguments.
  store: (text) => storeSecret(...SEAL_KEYCHAIN, "Anything Factory: key for secrets set from the web app", text),
};

// The private half as the vault keeps it: its JSON Web Key, in base64url (a Keychain item's text takes only some
// characters).
const encoded = (key: SealPrivateKey): string => Buffer.from(JSON.stringify(key)).toString("base64url");
function decoded(text: string | null): SealPrivateKey | null {
  if (!text) return null;
  try {
    const key: unknown = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
    return isSealPrivateKey(key) ? { kty: key.kty, crv: key.crv, x: key.x, y: key.y, d: key.d } : null;
  } catch {
    return null;
  }
}

// The private half, to open a secret with: null when there's none.
export const sealPrivateKey = (vault: Vault = keychainVault): SealPrivateKey | null => decoded(vault.read());

// The public half, for the report: made with its pair when there's none yet (unless `make` is false). Null when the
// vault won't keep a new one.
export function machineSealKey(vault: Vault = keychainVault, { make = true }: { make?: boolean } = {}): SealKey | null {
  const kept = sealPrivateKey(vault);
  if (kept) return publicOf(kept);
  if (!make) return null;
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  const key = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d };
  if (!isSealPrivateKey(key) || !vault.store(encoded(key))) return null;
  // Read back, so a report never carries a key whose private half isn't kept.
  const stored = sealPrivateKey(vault);
  return stored && stored.d === key.d ? publicOf(stored) : null;
}

// A key's id (its JWK thumbprint, RFC 7638), worked out here without WebCrypto's promise: the same as sealed.ts keyId.
export const keyIdOf = (key: SealKey): string =>
  createHash("sha256")
    .update(JSON.stringify({ crv: key.crv, kty: key.kty, x: key.x, y: key.y }))
    .digest("base64url");
