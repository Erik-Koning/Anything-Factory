// Signed events in: the one way anything outside reaches the factory's connections unasked. An event is taken only from
// a source the operator connected (a6g connect events --from <source>), only with that source's signature over it, only
// while it's fresh, and only once. What it may then do is small:
//
//   a6g            one of your own tools: {"type": "request.add", "data": {"title", "body"}} adds a request
//   github, gitlab, jira, linear   nothing but a look at once: what changed is read from the service itself, so the
//                  words of an event are never acted on
//   sentry         an error in the live app, as one item with people's details taken out (lib/release/items.ts); the
//                  event itself is kept nowhere
//   slack, teams   an answer in chat, kept for the chat connection, which checks who sent it (chat.ts)
//
// Anything else is refused, and says why. The listener (listen.ts) is a thin layer over receive().
//
// What was taken waits as files, and an answer among them is the operator's. So each keeps what its sender signed, and is
// checked again as it's used, as of when it came: a file somebody else's program put there is nobody's answer.
import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromSentry, type Item } from "../release/items.ts";
import { readJson, writeJson } from "../util.ts";
import { apart, type Failures } from "./apart.ts";
import { connectionOf, listOf, readKeyOf, workOf } from "./connections.ts";
import { checkSignature, isSource, sealed, type Source } from "./signatures.ts";

export const MAX_BODY = 1024 * 1024;
export const REQUEST_LIMITS = { title: 200, body: 20_000 };
const KEEP_MS = 30 * 86_400_000;

// What an event asks for: a request to add, an answer from chat, what went wrong live, or nothing but a look at the
// service.
export interface Event {
  source: Source;
  request?: { title: string; body: string };
  chat?: string;
  item?: Item;
}
// An event as it waits: what was signed, and when it came. Sentry's holds people's details, so only what's left of it
// without them is kept, under a seal of our own (signatures.ts): its signature is over what we threw away.
export interface Taken {
  source: Source;
  key: string;
  at: number;
  headers?: Record<string, string>;
  // As it came, byte for byte (base64).
  body?: string;
  item?: Item;
  seal?: string;
}
export type Received = { status: 202; taken: Taken } | { status: 400 | 401 | 404 | 409 | 413 | 422; why: string };

const seenDir = (team: string): string => workOf(team, "events", "seen");

function clearOld(dir: string, now: number): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (now - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { force: true });
    } catch {}
  }
}

// Takes an event's key, once: false when it was taken before. A file made only if it isn't there, so two at the same
// moment can't both have it. Kept a month: past that a signed time refuses it, and GitHub's, which signs none, only
// asks for a look.
function takeOnce(team: string, key: string, now: number): boolean {
  const dir = seenDir(team);
  clearOld(dir, now);
  try {
    writeFileSync(join(dir, key), "", { flag: "wx" });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

type SecretOf = (team: string, source: Source) => string | null;
const secretFor: SecretOf = (team, source) => readKeyOf(team, `in-${source}`);

// What an event asks for, once it's known whose it is; or why it's nothing for us.
function understood(source: Source, headers: Record<string, string | undefined>, body: Buffer): Event | string {
  if (source === "a6g") {
    const asked = requestIn(body);
    return typeof asked === "string" ? asked : { source, request: asked };
  }
  if (source === "sentry") {
    let event: unknown;
    try {
      event = JSON.parse(body.toString("utf8"));
    } catch {
      return "it isn't JSON";
    }
    // One there's nothing to do for is still taken: a sender that's refused too often stops sending.
    const item = fromSentry(headers["sentry-hook-resource"] ?? "", event);
    return typeof item === "string" ? { source } : { source, item };
  }
  return source === "slack" || source === "teams" ? { source, chat: body.toString("utf8") } : { source };
}

export function receive(
  team: string,
  source: string,
  headers: Record<string, string | undefined>,
  body: Buffer,
  now = Date.now(),
  secretOf: SecretOf = secretFor
): Received {
  // A team or a source that isn't connected is answered alike, so the address says nothing about what's here.
  const nothing: Received = { status: 404, why: "nothing here takes that" };
  if (!isSource(source) || !listOf(connectionOf(team, "events"), "from").includes(source)) return nothing;
  if (body.length > MAX_BODY) return { status: 413, why: "it's too big" };
  const secret = secretOf(team, source);
  if (!secret) return nothing;
  const checked = checkSignature(source, secret, headers, body, now);
  if (!checked.ok) return { status: 401, why: checked.why };

  // What it asks, read before it's taken: one that asks for nothing we do isn't kept as seen.
  const event = understood(source, headers, body);
  if (typeof event === "string") return { status: 422, why: event };
  if (!takeOnce(team, checked.key, now)) return { status: 409, why: "it was taken before" };
  const taken = { source, key: checked.key, at: now };
  if (source !== "sentry") return { status: 202, taken: { ...taken, headers: signedWith(headers), body: body.toString("base64") } };
  const kept = { ...taken, ...(event.item ? { item: event.item } : {}) };
  return { status: 202, taken: { ...kept, seal: sealed(secret, team, kept) } };
}
// The headers a signature is read from, by any of the schemes; no others are kept.
const signedWith = (headers: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) =>
      value !== undefined && /^authorization$|signature|timestamp|^webhook-/i.test(name) ? [[name, value]] : []
    )
  );

// An event that waited, checked as if it had only just come; or why it's nobody's.
function checkedAgain(team: string, taken: Taken, now: number, secretOf: SecretOf): Event | string {
  const { source, at, headers = {}, body = "", seal, ...rest } = taken;
  if (!isSource(source) || typeof at !== "number") return "it isn't an event";
  if (now - at > KEEP_MS) return "it's over a month old";
  const secret = secretOf(team, source);
  if (!secret) return `${source} isn't connected any more`;
  if (source === "sentry") {
    if (seal !== sealed(secret, team, { source, at, ...rest })) return "it isn't sealed by this machine";
    return { source, ...(rest.item ? { item: rest.item } : {}) };
  }
  const bytes = Buffer.from(body, "base64");
  const checked = checkSignature(source, secret, headers, bytes, at);
  if (!checked.ok) return checked.why;
  return checked.key === rest.key ? understood(source, headers, bytes) : "it isn't the event it says it is";
}

function requestIn(body: Buffer): { title: string; body: string } | string {
  let event: { type?: unknown; data?: { title?: unknown; body?: unknown } };
  try {
    event = JSON.parse(body.toString("utf8")) as typeof event;
  } catch {
    return "it isn't JSON";
  }
  if (event?.type !== "request.add") return 'the only event taken here is "request.add"';
  const { title, body: words = "" } = event.data ?? {};
  if (typeof title !== "string" || !title.trim() || title.length > REQUEST_LIMITS.title)
    return `data.title: what's wanted in a line, up to ${REQUEST_LIMITS.title} characters`;
  if (typeof words !== "string" || words.length > REQUEST_LIMITS.body) return `data.body: up to ${REQUEST_LIMITS.body} characters`;
  return { title: title.trim(), body: words };
}

// What was taken waits here for the team's next run (run.ts), which starts at once.
const inbox = (team: string): string => workOf(team, "events", "in");
export function keep(team: string, taken: Taken): void {
  const name = `${taken.at}-${Math.random().toString(36).slice(2, 10)}.json`;
  writeFileSync(join(inbox(team), name), JSON.stringify(taken), { mode: 0o600 });
}
const USED = "used";

// Oldest first, each apart from the others (apart.ts). One is taken away once `use` has dealt with it, and noted as used,
// so a copy of it is worth nothing; one set aside is kept a month beside the inbox, for whoever looks into it.
export async function drain(
  team: string,
  use: (event: Event) => Promise<void>,
  { log, now = Date.now(), secretOf = secretFor }: { log: (text: string) => void; now?: number; secretOf?: SecretOf }
): Promise<void> {
  if (!connectionOf(team, "events")) return;
  const dir = inbox(team);
  const file = join(workOf(team, "events"), "failed.json");
  const failed = readJson<Failures>(file, {});
  const things = apart(failed, now, { say: (text) => log(`events: ${text}`), keep: () => writeJson(file, failed) });
  const aside = workOf(team, "events", "aside");
  clearOld(aside, now);
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (!name.endsWith(".json")) continue;
    await things.each(name, "an event that came in", async () => {
      const taken = readTaken(path);
      const seen = taken && /^[0-9a-f]{64}$/.test(taken.key) ? join(seenDir(team), taken.key) : null;
      const event = !taken || !seen ? "it doesn't read as an event" : wasUsed(seen) ? "it was used before" : checkedAgain(team, taken, now, secretOf);
      if (typeof event === "string") log(`events: passed over a file in the inbox: ${event}`);
      else {
        await use(event);
        writeFileSync(seen as string, USED);
      }
      rmSync(path, { force: true });
    });
    if (failed[name]?.aside) renameSync(path, join(aside, name));
  }
  things.end();
}
function readTaken(path: string): Taken | null {
  try {
    const taken = JSON.parse(readFileSync(path, "utf8")) as Taken;
    return typeof taken?.key === "string" ? taken : null;
  } catch {
    return null;
  }
}
const wasUsed = (path: string): boolean => {
  try {
    return readFileSync(path, "utf8") === USED;
  } catch {
    return false;
  }
};
