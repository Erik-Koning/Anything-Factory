// What the operator asks of a team's lead from the web app, signed by the web app, so that only it can ask. The lead
// reads its asks from the team's store, which more than the web app can write: a member's worker Mac holds the store's
// credentials, and teams share a database. An ask only the operator may make (allowing a commit that checks less,
// storing a secret, changing its map of hand-offs) is acted on only with the web app's signature, checked with the key its machine report's answer
// gave this Mac (lib/app.ts pins the first, over the link that only the web app answers).
//
// The key is the web app's own: Ed25519, derived from its auth secret (BETTER_AUTH_SECRET), so it needs no setting of its
// own and changes only with that secret (then each Mac links again: a6g connect app). What's signed is the ask's
// substance, every field the lead acts on, in a fixed order: never the store's id or version, which it assigns.
//
// Every ask from the web app carries a second one, its proof, over the whole of it. A Mac asks for it once its operator
// said so (a6g connect app --signed, lib/control-trust.ts): from then on nothing in the store pauses a team, resumes it
// or changes a rule but what the web app proves it asked, and what's asked at that Mac's own terminal. The same goes for an
// approval given on the web app, and for each version of an organisation's document: who holds a right, and what's locked.
import { createHash, createPrivateKey, createPublicKey, hkdfSync, type KeyObject, sign, verify } from "node:crypto";
import type { Control } from "./controls.ts";
import { mapAskPart } from "./map.ts";
import type { Task } from "./model.ts";
import type { Sealed } from "./sealed.ts";
import { canonical } from "./trail.ts";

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
type Signed = Pick<Control, "team" | "kind" | "by" | "at" | "action" | "allow" | "check" | "map" | "secret" | "approvals">;
export function signedPart(c: Signed): string | null {
  // Whose yes it carries, where the team's organisation asks for that; nothing more for the rest, whose signature stays
  // what it was.
  const people = c.approvals?.length ? [c.approvals.map((a) => [a.person, a.at])] : [];
  if (c.kind === "action" && c.action === "allow" && c.allow)
    return JSON.stringify(["a6g allow", c.team, c.by, c.at, c.allow.task, c.allow.branch, c.allow.sha, c.allow.why, ...people]);
  if (c.kind === "action" && c.action === "check" && c.check) {
    const { task, check, subject, sha, verdict, note } = c.check;
    return JSON.stringify(["a6g check", c.team, c.by, c.at, task, check, subject, sha, verdict, note, ...people]);
  }
  // Trying a change on the team's history changes nothing, so it needs none.
  if (c.kind === "action" && c.action === "map" && c.map && c.map.only !== "try")
    return JSON.stringify(["a6g map", c.team, c.by, c.at, mapAskPart(c.map), ...people]);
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
      ...people,
    ]);
  return null;
}

// The ask with the web app's signature, when it's one that carries one.
export function signed<T extends Signed>(c: T, key: KeyObject): T & { sig?: string } {
  const part = signedPart(c);
  return part === null ? c : { ...c, sig: sign(null, Buffer.from(part), key).toString("base64") };
}

// Whether the web app whose key is `publicKey` signed this ask.
export const signedBy = (c: Signed & Pick<Control, "sig">, publicKey: string | null | undefined): boolean => holds(signedPart(c), c.sig, publicKey);

function holds(part: string | null, sig: string | undefined, publicKey: string | null | undefined): boolean {
  if (part === null || !sig || !isPublicKeyText(publicKey)) return false;
  try {
    return verify(
      null,
      Buffer.from(part),
      createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }),
      Buffer.from(sig, "base64")
    );
  } catch {
    return false;
  }
}

// What a proof covers: every field of the ask but those the store gives it and its signatures, by name in order. A field
// that's null reads the same as one that isn't there, in whichever store, so both are left out.
type Proven = Omit<Control, "id" | "version">;
const bare = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(bare)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (v === null || v === undefined ? [] : [[k, bare(v)]])))
      : value;
export function provenPart(c: Proven): string {
  const { id: _id, version: _version, sig: _sig, proof: _proof, ...ask } = c as Control;
  return canonical(["a6g ask", bare(ask)]);
}
export const proven = <T extends Proven>(c: T, key: KeyObject): T & { proof: string } => ({
  ...c,
  proof: sign(null, Buffer.from(provenPart(c)), key).toString("base64"),
});
export const provenBy = (c: Proven, publicKey: string | null | undefined): boolean => holds(provenPart(c), c.proof, publicKey);

const signText = (part: string, key: KeyObject): string => sign(null, Buffer.from(part), key).toString("base64");

// What an approval's proof covers: the approval, and what it approved. A task's title, words and kind can't change while
// it's approved without the approval going (a6g task edit); the wording is an accepted direction's. Never the task's id,
// which a new one hasn't got yet: when it was made says which it is.
type Approved = Pick<Task, "team" | "kind" | "title" | "body" | "createdAt" | "approval" | "proposal">;
export function approvalPart(t: Approved): string | null {
  if (!t.approval) return null;
  const { proof: _proof, ...approval } = t.approval;
  return canonical(["a6g approval", t.team, t.createdAt, t.kind, t.title, t.body, t.proposal?.answer?.wording ?? "", bare(approval)]);
}
export function approvalProven<T extends Approved>(t: T, key: KeyObject): T {
  const part = approvalPart(t);
  return part === null || !t.approval ? t : { ...t, approval: { ...t.approval, proof: signText(part, key) } };
}
export const approvalProvenBy = (t: Approved, publicKey: string | null | undefined): boolean => holds(approvalPart(t), t.approval?.proof, publicKey);

// An organisation's document as it's stored, but for its key and the proof itself: every field, so one a later version
// adds is covered by it too. Its version is among them, so an older one can be told from the newest.
export type Stored = Readonly<Record<string, unknown>>;
const documentPart = ({ _id, proof: _proof, ...doc }: Stored): string => canonical(["a6g organisation", String(_id ?? doc["id"]), bare(doc)]);
export const documentProof = (doc: Stored, key: KeyObject): string => signText(documentPart(doc), key);
export const documentProvenBy = (doc: Stored, publicKey: string | null | undefined): boolean =>
  holds(documentPart(doc), typeof doc["proof"] === "string" ? doc["proof"] : undefined, publicKey);
