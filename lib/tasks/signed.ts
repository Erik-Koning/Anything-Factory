// What the operator asks of a team's lead from the web app, signed by the web app, so that only it can ask. The lead
// reads its asks from the team's store, which more than the web app can write: a member's worker Mac holds the store's
// credentials, and teams share a database. An ask only the operator may make (allowing a commit that checks less,
// storing a secret) is acted on only with the web app's signature, checked with the key its machine report's answer
// gave this Mac (lib/app.ts pins the first, over the link that only the web app answers).
//
// The key is the web app's own: Ed25519, derived from its auth secret (BETTER_AUTH_SECRET), so it needs no setting of its
// own and changes only with that secret (then each Mac links again: a6g connect app). What's signed is the ask's
// substance, every field the lead acts on, in a fixed order: never the store's id or version, which it assigns.
import { createHash, createPrivateKey, createPublicKey, hkdfSync, type KeyObject, sign, verify } from "node:crypto";
import type { Control } from "./controls.ts";
import type { Sealed } from "./sealed.ts";

// A sealed value's digest, as an ask for it carries it: its one-off key, nonce and ciphertext.
export const sealedDigest = (sealed: Pick<Sealed, "epk" | "iv" | "ct">): string =>
  createHash("sha256").update(`${sealed.epk}.${sealed.iv}.${sealed.ct}`).digest("base64url");

// The signature's own fingerprint, for the lead's list of those it has acted on: each acts once.
export const signatureMark = (sig: string): string => createHash("sha256").update(sig).digest("base64url").slice(0, 32);

// An Ed25519 private key's PKCS #8 wrapping, before its 32-byte seed.
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

// The web app's signing key, from its auth secret.
export function signingKeyFrom(secret: string): KeyObject {
  const seed = Buffer.from(hkdfSync("sha256", secret, "anything-factory", "operator asks: ed25519 seed", 32));
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
}

// Its public half, as the report's answer carries it and the Mac keeps it: base64 of its SPKI.
export const publicKeyText = (key: KeyObject): string => createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64");
const SPKI = /^[A-Za-z0-9+/]{40,80}={0,2}$/;
export function isPublicKeyText(text: unknown): text is string {
  if (typeof text !== "string" || !SPKI.test(text)) return false;
  try {
    return createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" }).asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}

// What a signature covers, for the asks that carry one; null for any other.
export function signedPart(c: Pick<Control, "team" | "kind" | "by" | "at" | "action" | "allow" | "secret">): string | null {
  if (c.kind === "action" && c.action === "allow" && c.allow)
    return JSON.stringify(["a6g allow", c.team, c.by, c.at, c.allow.task, c.allow.branch, c.allow.sha, c.allow.why]);
  if (c.kind === "secret" && c.secret)
    return JSON.stringify([
      "a6g secret",
      c.team,
      c.by,
      c.at,
      c.secret.task,
      c.secret.destination,
      c.secret.machine,
      c.secret.kid,
      c.secret.at,
      c.secret.sealed ?? "",
    ]);
  return null;
}

// The ask with the web app's signature, when it's one that carries one.
export function signed<T extends Pick<Control, "team" | "kind" | "by" | "at" | "action" | "allow" | "secret">>(
  c: T,
  key: KeyObject
): T & { sig?: string } {
  const part = signedPart(c);
  return part === null ? c : { ...c, sig: sign(null, Buffer.from(part), key).toString("base64") };
}

// Whether the web app whose key is `publicKey` signed this ask.
export function signedBy(
  c: Pick<Control, "team" | "kind" | "by" | "at" | "action" | "allow" | "secret" | "sig">,
  publicKey: string | null | undefined
): boolean {
  const part = signedPart(c);
  if (part === null || !c.sig || !isPublicKeyText(publicKey)) return false;
  try {
    return verify(
      null,
      Buffer.from(part),
      createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }),
      Buffer.from(c.sig, "base64")
    );
  } catch {
    return false;
  }
}
