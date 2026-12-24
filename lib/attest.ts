// The factory's word that a record it reads back is one it wrote: a review, a security review, one of the team's own
// checks, the operator's allowance, a release and what was agreed to for it. They're files in the team's folder, and the merge queue acts on them. With the
// sandbox on (team.json sandbox), the command that records one signs it, after checking who asked, and the merge queue
// takes no other. The key is this machine's, kept where it keeps secrets, which no member in a container can reach.
// Without the sandbox a member could read the key as easily as write the file, so nothing is signed.
//
// What's signed is the whole record with the team, the kind and what it's about, so one can't stand for another.
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import { join } from "node:path";
import type { Team } from "./config.ts";
import { alone } from "./lock.ts";
import { A6G_HOME } from "./paths.ts";
import { platform } from "./platform/index.ts";

const ITEM = ["a6g-records", "machine"] as const;
export type RecordKind = "review" | "security" | "check" | "allowance" | "migration" | "asking" | "release";
export type Signed<T> = T & { sig?: string };

function kept(): KeyObject | null {
  const text = platform.secrets.read(...ITEM);
  if (!text) return null;
  try {
    const key = createPrivateKey({ key: Buffer.from(text, "base64url"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ed25519" ? key : null;
  } catch {
    return null;
  }
}
// This machine's key, made the first time something is signed.
function signingKey(): KeyObject {
  return kept() ?? alone(join(A6G_HOME, "signing-key.lock"), () => kept() ?? newKey());
}
function newKey(): KeyObject {
  const { privateKey } = generateKeyPairSync("ed25519");
  const text = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
  if (!platform.secrets.store(...ITEM, "Anything Factory: key that signs reviews and allowances", text)) throw new Error(platform.vaultFailed);
  // Read back: a record signed with a key that wasn't kept would never be believed.
  const stored = kept();
  if (!stored) throw new Error(platform.vaultFailed);
  return stored;
}

// The same words whatever order a record's fields are in.
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([name, inner]) => [name, inOrder(inner)])
        )
      : value;
function words(team: string, kind: RecordKind, subject: string, record: object): Buffer {
  const { sig: _, ...rest } = record as Signed<object>;
  return Buffer.from(JSON.stringify(["a6g record", team, kind, subject, inOrder(JSON.parse(JSON.stringify(rest)))]));
}

type Whose = Pick<Team, "name" | "sandbox">;
// The record as it's kept: signed on a team with the sandbox on, else as it is.
export const attested = <T extends object>(team: Whose, kind: RecordKind, subject: string, record: T): Signed<T> =>
  team.sandbox ? { ...record, sig: sign(null, words(team.name, kind, subject, record), signingKey()).toString("base64url") } : record;

// Whether the factory wrote it, as far as this team asks: always, without the sandbox.
export function genuine(team: Whose, kind: RecordKind, subject: string, record: object): boolean {
  if (!team.sandbox) return true;
  const { sig } = record as Signed<object>;
  const key = typeof sig === "string" ? kept() : null;
  if (!key) return false;
  try {
    return verify(null, words(team.name, kind, subject, record), createPublicKey(key), Buffer.from(sig as string, "base64url"));
  } catch {
    return false;
  }
}
export const UNSIGNED = "isn't signed by this machine, so it isn't one the factory recorded with the sandbox on";
