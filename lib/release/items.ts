// One thing that came back from the live app, in the one shape all of it is taken in (intake.ts), and how a sender's own
// words become one. Only what's named here is read, with people's details and secrets taken out, before anything is kept.
import { withoutPeople } from "../personal.ts";
import { keysOut } from "../secrets.ts";
import { plain } from "../untrusted.ts";
import { hash } from "../util.ts";

export const KINDS = ["error", "uptime", "support", "usage"] as const;
export type Kind = (typeof KINDS)[number];
export interface Item {
  kind: Kind;
  title: string;
  body: string;
  // Where in the app: a file and function, a page, or the check that failed.
  place: string;
  at: string;
  // How many it stands for; and for a service that says how many there have been in all, that.
  count: number;
  total?: number;
  // The release or commit the sender says it came from, if it does.
  release?: string;
  // The sender's own name for this one, so it's taken once, and for the fault it's of.
  id?: string;
  group?: string;
}
// So one bad hour, or someone making errors on purpose, can't bury the team: what's past these is counted and said. New
// ones looked at in one go, and new ones of a sort (errors, outages, requests) in an hour and in a day, however they come.
export const MOST = { items: 500, hour: 20, day: 60 };
const TITLE = 200;
const BODY = 4000;

const clean = (text: string, most: number): string => withoutPeople(keysOut(text)).slice(0, most).trim();
const oneLine = (text: string): string => plain(text).replace(/\s+/g, " ").trim();

// One item as it's kept, or what's wrong with it. Only what's named here is read: whatever else a sender puts beside it
// (a user, a request) goes no further.
export function itemOf(raw: unknown, now = Date.now()): Item | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "it isn't an object";
  const of = raw as Record<string, unknown>;
  const words = (key: string): string => (typeof of[key] === "string" ? (of[key] as string) : "");
  // Most services' own are numbers.
  const name = (key: string): string => (typeof of[key] === "number" ? String(of[key]) : words(key));
  const number = (key: string): number | null => (Number.isInteger(of[key]) && (of[key] as number) > 0 ? Math.min(of[key] as number, 1e9) : null);
  const kind = of["kind"];
  if (!(KINDS as readonly unknown[]).includes(kind)) return `kind is one of ${KINDS.join(", ")}`;
  const title = oneLine(clean(words("title").slice(0, 4 * TITLE), TITLE));
  if (!title) return "it has no title";
  // A time in words, or as a number of seconds or milliseconds.
  const clock = of["at"];
  const at = typeof clock === "number" ? clock * (clock < 1e11 ? 1000 : 1) : Date.parse(words("at"));
  const total = number("total");
  return {
    kind: kind as Kind,
    title,
    body: clean(words("body").slice(0, 4 * BODY), BODY),
    place: oneLine(clean(words("place").slice(0, 4 * TITLE), TITLE)),
    // A time ahead of now is a clock that's wrong.
    at: new Date(!(at > 0) || at > now ? now : at).toISOString(),
    count: number("count") ?? 1,
    ...(total ? { total } : {}),
    ...(/^[\w.@+:/-]{1,100}$/.test(words("release")) ? { release: words("release") } : {}),
    // Kept as hashes: a sender's id may be a person's.
    ...(name("id") ? { id: hash("id", name("id")).slice(0, 24) } : at > 0 ? { id: hash("item", JSON.stringify(raw)).slice(0, 24) } : {}),
    ...(name("group") ? { group: hash("group", name("group")).slice(0, 24) } : {}),
  };
}
export interface Printed {
  items: Item[];
  // What was wrong with each that couldn't be taken.
  wrong: string[];
  // Lines that aren't items at all: its own words.
  others: number;
}
// What a collect command printed: one JSON object a line, or one list of them; anything else is its own words.
export function itemsIn(out: string, now = Date.now()): Printed {
  const [items, wrong]: [Item[], string[]] = [[], []];
  const take = (raw: unknown): void => {
    const item = itemOf(raw, now);
    if (typeof item === "string") wrong.push(item);
    else items.push(item);
  };
  if (/^\s*\[/.test(out))
    try {
      const all = JSON.parse(out) as unknown[];
      all.forEach(take);
      return { items, wrong, others: 0 };
    } catch {}
  let others = 0;
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    if (!line.trim().startsWith("{")) {
      others++;
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      wrong.push("a line isn't JSON");
      continue;
    }
    take(raw);
  }
  return { items, wrong, others };
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
const str = (value: unknown): string => (typeof value === "string" ? value : "");
// The item in one of Sentry's webhooks (docs.sentry.io, integrations/integration-platform/webhooks), or why there's none. Who had the error (user, request, tags) is never read.
export function fromSentry(resource: string, payload: unknown): Item | string {
  const { action, data } = obj(payload);
  if (resource === "issue") {
    if (action !== "created" && action !== "unresolved") return `nothing to do for an issue that's ${str(action) || "changed"}`;
    const issue = obj(obj(data)["issue"]);
    return itemOf({
      kind: "error",
      title: str(issue["title"]),
      place: str(issue["culprit"]),
      at: str(issue["lastSeen"]) || str(issue["firstSeen"]),
      total: Number(issue["count"]) || 1,
      group: `sentry ${str(issue["id"])}`,
      id: `sentry issue ${str(issue["id"])} ${str(action)} ${str(issue["lastSeen"])}`,
    });
  }
  if (resource === "event_alert" || resource === "error") {
    const event = obj(resource === "error" ? obj(data)["error"] : obj(data)["event"]);
    const values = obj(event["exception"])["values"];
    const last = obj(Array.isArray(values) ? values.at(-1) : null);
    const frames = obj(last["stacktrace"])["frames"];
    const stack = (Array.isArray(frames) ? frames : [])
      .map(obj)
      .slice(-8)
      .reverse()
      .map((f) => `at ${str(f["function"]) || "?"} (${str(f["filename"])}${typeof f["lineno"] === "number" ? `:${f["lineno"]}` : ""})`);
    return itemOf({
      kind: "error",
      title: str(event["title"]) || [str(last["type"]), str(last["value"])].filter(Boolean).join(": "),
      place: str(event["culprit"]),
      body: stack.join("\n"),
      at: str(event["datetime"]),
      release: str(event["release"]),
      ...(event["issue_id"] ? { group: `sentry ${String(event["issue_id"])}` } : {}),
      id: `sentry event ${str(event["event_id"])}`,
    });
  }
  return `nothing to do for Sentry's ${resource || "unnamed"} events`;
}
