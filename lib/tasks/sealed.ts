// A secret the operator sets from the web app for a team that's blocked on it (a payment key, an API key), sealed in
// their browser so that only the team's lead, the Mac that runs its planner, can ever read it. The web server and its
// database hold what comes out and nothing else. Shared by the browser, the web server and the CLI: pure, over
// WebCrypto (globalThis.crypto.subtle), which browsers and Node both have.
//
// The lead keeps an ECDH P-256 key pair: its private half only in the macOS Keychain (lib/seal-key.ts), its public half
// in the machine's report to the web app (lib/fleet.ts). For each secret the browser makes a key pair of its own,
// derives a key from its private half and the lead's public one (ECDH, then HKDF-SHA-256), and encrypts the value with
// AES-256-GCM. What the secret is bound to goes in as the cipher's associated data: the team, the task, the store
// command it goes to, when it was sealed, and the lead's key (SealBinding). Moved onto another task or destination, or
// opened with another key, it doesn't open. The server keeps it for SEALED_MINUTES; the lead's watchdog opens it, checks
// the destination again and runs it with the value on standard input (lib/secret-set.ts), then it's deleted.
import type { Control } from "./controls.ts";
import { nowIso } from "./model.ts";

// How long a sealed secret waits for the lead: the web app's database drops it after this, applied or not.
export const SEALED_MINUTES = 60;
// How far the sealing browser's clock may be from the server's and the lead's.
export const CLOCK_SKEW_MINUTES = 15;
// The most a secret may be, in UTF-8 bytes (a private key in PEM, a service account's JSON, fit), and a destination in
// characters.
export const SECRET_LIMITS = { value: 16_384, destination: 300 } as const;

// The lead's public key, as a JSON Web Key: P-256, its point's coordinates in base64url.
export interface SealKey {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}
// Its private half, which never leaves the lead's Keychain but to be used there.
export interface SealPrivateKey extends SealKey {
  d: string;
}
// A sealed secret: the key it was sealed to (kid, its thumbprint), the browser's one-off public key (epk, the point
// uncompressed), the nonce and the ciphertext with its tag, each in base64url.
export interface Sealed {
  v: 1;
  kid: string;
  epk: string;
  iv: string;
  ct: string;
}
// What a sealed secret is bound to, as the cipher's associated data.
export interface SealBinding {
  team: string;
  task: string;
  destination: string;
  at: string;
  kid: string;
}

// The operator's ask to set a secret, as the team's log keeps it (a control of kind "secret", lib/tasks/controls.ts):
// for which task, where it goes, to which Mac and key, and when it was sealed. Never the value, sealed or not.
export interface SecretAsk {
  task: string;
  destination: string;
  machine: string;
  kid: string;
  at: string;
  // The sealed value's digest (signed.ts sealedDigest): what the web app's signature over the ask covers, so the value
  // that comes with it is the one the operator sealed, not another sealed to the same key by whoever can write the
  // database.
  sealed?: string;
}
// What waits for the lead in the web app's database (the "sealed" collection, beside the team's controls), under the
// control that asked for it, until the lead applies it or it expires.
export interface SealedSecret {
  control: string;
  team: string;
  task: string;
  destination: string;
  machine: string;
  at: string;
  sealed: Sealed;
  expires: string;
}
// Where a team's sealed secrets wait: the web app puts one, the lead gets it and removes it.
export interface SealedStore {
  put(secret: SealedSecret): Promise<void>;
  get(control: string): Promise<SealedSecret | null>;
  remove(control: string): Promise<boolean>;
  all(): Promise<SealedSecret[]>;
}

const B64U = /^[A-Za-z0-9_-]+$/;
const KID = /^[A-Za-z0-9_-]{43}$/;
const COORD = /^[A-Za-z0-9_-]{43}$/;
const TEAM = /^[a-z][a-z0-9-]{0,62}$/;
const TASK = /^[1-9]\d{0,8}$/;
// The browser's one-off public key: an uncompressed P-256 point, 65 bytes.
const EPK_CHARS = 87;
const IV_CHARS = 16;
// The ciphertext: at least one byte and the 16-byte tag, at most the largest value and its tag.
const CT_CHARS = { min: 23, max: Math.ceil(((SECRET_LIMITS.value + 16) * 4) / 3) };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const exactly = (value: Record<string, unknown>, keys: string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
};

// A public key as a machine's report may carry it: those four members and nothing else.
export const isSealKey = (value: unknown): value is SealKey =>
  isObject(value) &&
  exactly(value, ["kty", "crv", "x", "y"]) &&
  value["kty"] === "EC" &&
  value["crv"] === "P-256" &&
  typeof value["x"] === "string" &&
  COORD.test(value["x"]) &&
  typeof value["y"] === "string" &&
  COORD.test(value["y"]);

export const isSealPrivateKey = (value: unknown): value is SealPrivateKey =>
  isObject(value) && typeof value["d"] === "string" && COORD.test(value["d"]) && isSealKey(publicOf(value as unknown as SealPrivateKey));

export const publicOf = (key: SealPrivateKey | SealKey): SealKey => ({ kty: key.kty, crv: key.crv, x: key.x, y: key.y });

// A sealed secret as a form or the database gives it: rebuilt from its members, or null when any is wrong.
export function parseSealed(value: unknown): Sealed | null {
  if (!isObject(value) || !exactly(value, ["v", "kid", "epk", "iv", "ct"]) || value["v"] !== 1) return null;
  const { kid, epk, iv, ct } = value;
  if (typeof kid !== "string" || !KID.test(kid)) return null;
  if (typeof epk !== "string" || epk.length !== EPK_CHARS || !B64U.test(epk)) return null;
  if (typeof iv !== "string" || iv.length !== IV_CHARS || !B64U.test(iv)) return null;
  if (typeof ct !== "string" || ct.length < CT_CHARS.min || ct.length > CT_CHARS.max || !B64U.test(ct)) return null;
  return { v: 1, kid, epk, iv, ct };
}

// Why a binding isn't one, or null.
export function bindingProblem(binding: SealBinding): string | null {
  if (!TEAM.test(binding.team)) return "not a team's name";
  if (!TASK.test(binding.task)) return "not a task's number";
  if (!binding.destination || binding.destination.length > SECRET_LIMITS.destination) return "no destination";
  if (Number.isNaN(Date.parse(binding.at))) return "no time it was sealed";
  if (!KID.test(binding.kid)) return "no key";
  return null;
}

// Why a value can't be sealed, in the operator's words, or null.
export function valueProblem(value: string): string | null {
  if (!value) return "Type the secret first.";
  if (new TextEncoder().encode(value).byteLength > SECRET_LIMITS.value)
    return `That's longer than a secret this sets (${SECRET_LIMITS.value.toLocaleString("en")} bytes): set it at the team's Mac.`;
  return null;
}

// The associated data: every part of the binding, in order, under a label and a version.
const bindingBytes = (b: SealBinding): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(JSON.stringify(["a6g sealed secret", 1, b.team, b.task, b.destination, b.at, b.kid]));

function toB64u(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64u(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(
    text
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(text.length / 4) * 4, "=")
  );
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const subtle = () => globalThis.crypto.subtle;
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;

// A key's id: its JWK thumbprint (RFC 7638), SHA-256, in base64url. The lead's report carries the key; the web app,
// the browser and the lead each work its id out the same way.
export async function keyId(key: SealKey): Promise<string> {
  const canonical = JSON.stringify({ crv: key.crv, kty: key.kty, x: key.x, y: key.y });
  return toB64u(new Uint8Array(await subtle().digest("SHA-256", new TextEncoder().encode(canonical))));
}

// A key's id as a person compares it, on the web app and at the Mac (a6g connect): its first ten bytes, in hex, in
// fours.
export function shownKeyId(kid: string): string {
  const hex = [...fromB64u(kid).subarray(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{4}/g)?.join(" ") ?? hex;
}

// The AES-GCM key two halves agree on: ECDH, then HKDF-SHA-256 salted with the browser's one-off public key and bound
// to the lead's key by its id.
async function agreed(own: CryptoKey, other: CryptoKey, epk: Uint8Array<ArrayBuffer>, kid: string, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const shared = await subtle().deriveBits({ name: "ECDH", public: other }, own, 256);
  const ikm = await subtle().importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: epk, info: new TextEncoder().encode(`a6g sealed secret v1 ${kid}`) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    [use]
  );
}

// Seals `value` to the lead's `key`, bound to `binding` (whose kid must be the key's): what the browser does before
// anything leaves it.
export async function seal(key: SealKey, value: string, binding: SealBinding): Promise<Sealed> {
  const problem = valueProblem(value) ?? bindingProblem(binding);
  if (problem) throw new Error(problem);
  if (!isSealKey(key) || binding.kid !== (await keyId(key))) throw new Error("the binding names another key");
  const lead = await subtle().importKey("jwk", { kty: key.kty, crv: key.crv, x: key.x, y: key.y }, CURVE, false, []);
  const own = await subtle().generateKey(CURVE, false, ["deriveBits"]);
  const epk = new Uint8Array(await subtle().exportKey("raw", own.publicKey));
  const aes = await agreed(own.privateKey, lead, epk, binding.kid, "encrypt");
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv, additionalData: bindingBytes(binding), tagLength: 128 }, aes, new TextEncoder().encode(value))
  );
  return { v: 1, kid: binding.kid, epk: toB64u(epk), iv: toB64u(iv), ct: toB64u(ct) };
}

// Thrown when a sealed secret doesn't open: another key, another binding, or changed on the way.
export class SealError extends Error {}

// Opens a sealed secret with the lead's private key, bound to `binding`: what only the lead can do.
export async function unseal(key: SealPrivateKey, sealed: Sealed, binding: SealBinding): Promise<string> {
  const parsed = parseSealed(sealed);
  if (!parsed || bindingProblem(binding)) throw new SealError("it isn't a sealed secret");
  const kid = await keyId(publicOf(key));
  if (parsed.kid !== kid || binding.kid !== kid) throw new SealError("it was sealed to another key");
  try {
    const own = await subtle().importKey("jwk", { kty: key.kty, crv: key.crv, x: key.x, y: key.y, d: key.d }, CURVE, false, ["deriveBits"]);
    const epk = fromB64u(parsed.epk);
    const theirs = await subtle().importKey("raw", epk, CURVE, false, []);
    const aes = await agreed(own, theirs, epk, kid, "decrypt");
    const plain = await subtle().decrypt(
      { name: "AES-GCM", iv: fromB64u(parsed.iv), additionalData: bindingBytes(binding), tagLength: 128 },
      aes,
      fromB64u(parsed.ct)
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    throw new SealError("it doesn't open with this key and what it's bound to");
  }
}

// --- The ask, and where it stands -----------------------------------------------------------------------------------

// The operator's ask to set a secret, for the team's log; `by` is "web:<stakeholder id>".
export const secretControl = (team: string, by: string, ask: SecretAsk, at = nowIso()): Omit<Control, "id" | "version"> => ({
  team,
  kind: "secret",
  by,
  at,
  note: "",
  scope: null,
  tasks: [],
  journeys: [],
  limits: null,
  secret: ask,
});

// Where an ask stands: the lead's newest word on it (lib/tasks/controls.ts acted), or "asked" while it has said nothing;
// "expired" for one the lead didn't finish within SEALED_MINUTES, whose sealed value the database has dropped.
export type SecretOutcome = "asked" | "started" | "done" | "failed" | "expired";
export interface SecretState {
  control: Control;
  ask: SecretAsk;
  outcome: SecretOutcome;
  said: string;
  at: string;
}

// Each task's newest ask to set its secret, and where it stands. Controls oldest first, as the store lists them.
export function secretsOf(controls: readonly Control[], now = Date.now()): Map<string, SecretState> {
  const words = new Map<string, Control>();
  for (const c of controls) if (c.kind === "acted" && c.acted) words.set(c.acted.of, c);
  const states = new Map<string, SecretState>();
  for (const control of controls) {
    if (control.kind !== "secret" || !control.secret) continue;
    const word = words.get(control.id);
    const said = word?.acted?.outcome;
    const open = !said || said === "started" || said === "waiting";
    const late = now - Date.parse(control.at) > SEALED_MINUTES * 60_000;
    states.set(control.secret.task, {
      control,
      ask: control.secret,
      outcome:
        open && late
          ? "expired"
          : said === "done"
            ? "done"
            : said === "failed"
              ? "failed"
              : said === "started" || said === "waiting"
                ? "started"
                : "asked",
      said:
        open && late
          ? said
            ? `${control.secret.machine} didn't say what came of it within the hour: set it again, or look at the team's watchdog log on that Mac.`
            : `${control.secret.machine} didn't pick it up within the hour, so it was dropped unread: set it again.`
          : (word?.acted?.said ?? ""),
      at: word?.at ?? control.at,
    });
  }
  return states;
}
