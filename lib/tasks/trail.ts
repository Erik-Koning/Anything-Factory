// The audit trail: what people, code, agents and machines did, in the order it was done, so that anyone can check later
// that nothing was changed, taken out, moved or cut off. One chain of entries for each team, and one for each organisation
// (`organisation:<id>`) for what's its own and no team's. An entry carries the hash of the one before it, so the last one's
// hash stands for the whole chain.
//
// It says who by an id only, never a name or an address (Article 8): those stay with the accounts, apart from here, so
// erasing a person leaves the chain as it was. What was changed is there by its hash before and after, not its text.
//
// Pure: the stores keep the entries (files.ts, mongo.ts), lib/trail.ts writes a machine's, web/server/trail.ts the site's.
import { createHash, randomUUID } from "node:crypto";
import type { Control } from "./controls.ts";
import { type Doc, type Event, MERGE, OPERATOR, type Task, WATCHDOG } from "./model.ts";
import type { Collection, Store } from "./store.ts";

// --- What an entry says ----------------------------------------------------------------------------------------------

export interface TrailEvent {
  // Its own, so that writing it twice is seen.
  id: string;
  at: string;
  // "operator", "person:<their account's id>", "role:builder", "code:watchdog" or "machine:studio"; and on whose behalf.
  who: string;
  for: string | null;
  // Where it was done: "machine:studio", or "site".
  where: string;
  // What was done, to what: "task.moved" to "task 12".
  does: string;
  target: string | null;
  // A few words of the factory's own ("review → done"), never anyone's text.
  detail: string | null;
  // The hash of what was changed, before and after, and the commit it was at.
  before: string | null;
  after: string | null;
  commit: string | null;
  // The version of the team's map of hand-offs in force (lib/handoffs.ts).
  map: string | null;
}
export interface TrailEntry extends TrailEvent {
  chain: string;
  // 1, 2, … without a gap.
  seq: number;
  // The hash of the entry before it ("" for the first), and its own, over everything else here.
  prev: string;
  hash: string;
}
export interface TrailHead {
  seq: number;
  hash: string;
}

// The same value always gives the same text, whatever order its fields came in.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item === undefined ? null : item)).join(",")}]`;
  if (typeof value === "object" && value !== null && !(value instanceof Date))
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const digest = (value: unknown): string => createHash("sha256").update(canonical(value)).digest("hex");

const cut = (text: string | null | undefined, most = 200): string | null => (text ? text.slice(0, most) : null);
// Never from a day to come: one that said so would look too new to let go of for as long.
const byNow = (at: string, now = new Date().toISOString()): string => (at > now ? now : at);
export const trailEvent = (e: Partial<TrailEvent> & Pick<TrailEvent, "who" | "where" | "does">, at = new Date().toISOString()): TrailEvent => ({
  id: e.id ?? randomUUID(),
  at: byNow(e.at ?? at),
  who: e.who.slice(0, 100),
  for: cut(e.for, 100),
  where: e.where.slice(0, 100),
  does: e.does.slice(0, 80),
  target: cut(e.target),
  // Room for everyone who holds a right, each by their account's id.
  detail: cut(e.detail, 1000),
  before: cut(e.before),
  after: cut(e.after),
  commit: cut(e.commit),
  map: cut(e.map),
});

// The entry's own hash covers every field but itself, whatever is added to it.
export const entryHash = ({ hash: _own, ...rest }: TrailEntry): string => digest(rest);
export function chained(chain: string, head: TrailHead | null, event: TrailEvent): TrailEntry {
  const entry = { ...event, chain, seq: (head?.seq ?? 0) + 1, prev: head?.hash ?? "", hash: "" };
  return { ...entry, hash: entryHash(entry) };
}

export const organisationChain = (id: string): string => `organisation:${id}`;

// Who `by` is, as the task graph writes it: the operator, a person on the web app ("web:s3", their stakeholder record
// on the team, which whoever writes the entry reads their account from), the factory's own code, a machine, or a role.
const CODE = [MERGE, WATCHDOG, "dispatcher", "budget", "reset", "import"];
export function actorOf(by: string): string {
  if (by === OPERATOR || /^(person|code|role|machine|web):/.test(by)) return by;
  if (CODE.includes(by)) return `code:${by}`;
  return by === "stakeholder" ? "person:stakeholder" : `role:${by}`;
}

// --- What's kept, and by whom ----------------------------------------------------------------------------------------

export interface TrailStore {
  // Adds each to the end, in order, and resolves to them as they stand. Several machines may at once.
  append(events: TrailEvent[]): Promise<TrailEntry[]>;
  // Whether an event is in already, by its id: one whose writer stopped before it could say so.
  has(id: string): Promise<boolean>;
  // The entries numbered from..to, in the order they're kept.
  read(from: number, to: number): Promise<TrailEntry[]>;
  // The last entry as the store remembers it, apart from the entries, and the first one still kept.
  head(): Promise<(TrailHead & { from: number }) | null>;
  // Drops the entries up to and including `to`, the oldest first.
  drop(to: number): Promise<void>;
  // Puts entries back as they were written, with where the trail ended, for a team that has none (lib/backup.ts). One
  // that's there already stays.
  putBack(entries: TrailEntry[], head: TrailHead & { from: number }): Promise<void>;
}

const PAGE = 1000;
// Every entry from the first kept, a page at a time; and any past what the store remembers as its last.
export async function* everyEntry(trail: TrailStore, since = 1): AsyncGenerator<TrailEntry> {
  const head = await trail.head();
  for (let from = Math.max(since, head?.from ?? 1); ; from += PAGE) {
    const page = await trail.read(from, from + PAGE - 1);
    yield* page;
    if (!page.length && from > (head?.seq ?? 0)) return;
  }
}

// Lets go of what's older than `before`, from the front and without a gap, and says so in the trail first. The last
// entry always stays. One that says it's from a day to come goes with those after it: a date nothing can have stops
// nothing. `before` may depend on the entry's number (null: it's kept), where part of a trail is another organisation's.
// `noting` is told how far it goes before anything does. Resolves to how many went.
export async function letGo(
  trail: TrailStore,
  before: string | ((seq: number) => string | null),
  note: Omit<TrailEvent, "id" | "at" | "does" | "target" | "after">,
  noting: (last: TrailHead) => Promise<void> = () => Promise.resolve()
): Promise<number> {
  const head = await trail.head();
  if (!head) return 0;
  const now = new Date().toISOString();
  let last: TrailEntry | null = null;
  for await (const entry of everyEntry(trail)) {
    const day = typeof before === "string" ? before : before(entry.seq);
    if (day === null || entry.seq >= head.seq) break;
    if (entry.at > now) continue;
    if (entry.at >= day) break;
    last = entry;
  }
  if (!last) return 0;
  await noting({ seq: last.seq, hash: last.hash });
  await trail.append([trailEvent({ ...note, does: LET_GO, target: `1-${last.seq}`, after: last.hash })]);
  await trail.drop(last.seq);
  return last.seq - head.from + 1;
}
const LET_GO = "trail.let-go";

// --- Checking it -----------------------------------------------------------------------------------------------------

export interface TrailProblem {
  kind: "changed" | "removed" | "reordered" | "cut";
  seq: number;
  says: string;
}
export interface TrailReport {
  chain: string;
  entries: number;
  from: number | null;
  to: number | null;
  since: string | null;
  until: string | null;
  // What was let go on purpose, as the trail itself says.
  letGo: { to: number; at: string } | null;
  problems: TrailProblem[];
}
const spanWords = (from: number, to: number): string => (from === to ? `entry ${from}` : `entries ${from} to ${to}`);
const MOST_PROBLEMS = 50;

// Reads a chain entry by entry, in the order it's kept, and says everything that isn't as it was written. `known`: last
// entries someone saw before and kept apart from the trail (the store's own note of it, this machine's), which it must
// still hold: that's what finds a trail cut short, or written anew. `went`: how far it was let go of, as whoever lets go
// of it knows apart from the trail (null: not at all). Without it, the trail's own word is all there is.
export function trailCheck(
  chain: string,
  known: { head: TrailHead; whose: string }[] = [],
  { startsAt = null, went }: { startsAt?: TrailHead | null; went?: TrailHead | null | undefined } = {}
) {
  const problems: TrailProblem[] = [];
  const say = (kind: TrailProblem["kind"], seq: number, says: string): void => {
    if (problems.length < MOST_PROBLEMS) problems.push({ kind, seq, says });
  };
  const missing = new Set<number>();
  const dropped: { to: number; hash: string | null; at: string }[] = [];
  let first: TrailEntry | null = null;
  let last: TrailEntry | null = null;
  let entries = 0;
  let since: string | null = null;
  let until: string | null = null;
  return {
    take(entry: TrailEntry): void {
      entries++;
      if (!Number.isInteger(entry.seq) || entry.seq < 1 || typeof entry.hash !== "string" || typeof entry.prev !== "string")
        return say("changed", (last?.seq ?? 0) + 1, `what stands after entry ${last?.seq ?? 0} isn't an entry`);
      const { seq } = entry;
      const own = entryHash(entry) === entry.hash;
      if (!own) say("changed", seq, `entry ${seq} was changed after it was written`);
      else if (entry.chain !== chain) say("changed", seq, `entry ${seq} belongs to another trail (${entry.chain})`);
      for (const { head, whose } of known)
        if (head.seq === seq && head.hash !== entry.hash)
          say("changed", seq, `entry ${seq} isn't the one ${whose} has there: the trail was written anew from there or before`);
      if (entry.does === LET_GO) dropped.push({ to: Number(/^1-(\d+)$/.exec(entry.target ?? "")?.[1] ?? 0), hash: entry.after, at: entry.at });
      since = since === null || entry.at < since ? entry.at : since;
      until = until === null || entry.at > until ? entry.at : until;
      if (!last) {
        first = last = entry;
        return;
      }
      if (seq <= last.seq) {
        // Out of its place: it was missed when the one after it came, or it's there twice.
        say("reordered", seq, missing.delete(seq) || (first && seq < first.seq) ? `entry ${seq} is out of its place` : `entry ${seq} is there twice`);
        if (first && seq < first.seq) first = entry;
        return;
      }
      if (seq === last.seq + 1) {
        if (own && entry.prev !== last.hash && entryHash(last) === last.hash)
          say("changed", last.seq, `entry ${last.seq} isn't the one entry ${seq} was written after`);
      } else for (let n = last.seq + 1; n < seq && missing.size < 100_000; n++) missing.add(n);
      last = entry;
    },
    end(): TrailReport {
      const gone = [...missing].sort((a, b) => a - b);
      for (let i = 0; i < gone.length;) {
        let j = i;
        while (j + 1 < gone.length && gone[j + 1] === (gone[j] as number) + 1) j++;
        const [from, to] = [gone[i] as number, gone[j] as number];
        say("removed", from, `${spanWords(from, to)} ${from === to ? "is" : "are"} missing`);
        i = j + 1;
      }
      const at = first?.seq ?? 0;
      const let_ = dropped.filter((d) => d.to >= at - 1).at(-1) ?? null;
      if (first && at === 1 && first.prev !== "") say("changed", 1, "entry 1 says something came before it");
      const upTo = went?.seq ?? 0;
      if (first && went !== undefined && at - 1 > upTo)
        say(
          "removed",
          upTo + 1,
          `${spanWords(upTo + 1, at - 1)} ${at - 1 === upTo + 1 ? "is" : "are"} missing, and the site let go of none${upTo ? ` after ${upTo}` : ""}, whatever the trail says`
        );
      else if (first && went && at - 1 === upTo && first.prev !== went.hash)
        say("changed", at, `entry ${at} wasn't written after the last one the site let go of`);
      else if (first && at > 1) {
        const start = startsAt?.seq === at - 1 ? startsAt.hash : let_ && (let_.to > at - 1 ? first.prev : let_.hash);
        if (!start) say("removed", 1, `${spanWords(1, at - 1)} ${at === 2 ? "is" : "are"} missing, and nothing says they were let go`);
        else if (start !== first.prev) say("changed", at, `entry ${at} wasn't written after the last one that was let go`);
      }
      for (const { head, whose } of known)
        if (head.seq > (last?.seq ?? 0)) say("cut", head.seq, `it ends at entry ${last?.seq ?? 0}, and ${whose} has seen entry ${head.seq}`);
      return {
        chain,
        entries,
        from: first?.seq ?? null,
        to: last?.seq ?? null,
        since,
        until,
        letGo: at > 1 && let_ ? { to: let_.to, at: let_.at } : null,
        problems: problems.sort((a, b) => a.seq - b.seq),
      };
    },
  };
}

// A whole trail checked. `seen`: the last entry whoever asks had seen (lib/trail.ts); `went`: what it knows was let go.
export async function checkTrail(
  chain: string,
  trail: TrailStore,
  seen: { head: TrailHead; whose: string }[] = [],
  went?: TrailHead | null
): Promise<TrailReport> {
  const head = await trail.head();
  const check = trailCheck(chain, [...(head ? [{ head, whose: "the store" }] : []), ...seen], { went });
  for await (const entry of everyEntry(trail)) check.take(entry);
  return check.end();
}
export function reportWords(report: TrailReport): string[] {
  const { entries, from, to, since, until, letGo: gone, problems } = report;
  if (!entries && !problems.length) return ["Nothing is in it yet."];
  return [
    `${entries} ${entries === 1 ? "entry" : "entries"}${from === null ? "" : `, ${from} to ${to}`}${since ? `, from ${since.slice(0, 10)} to ${until?.slice(0, 10)}` : ""}.`,
    ...(gone ? [`Entries up to ${gone.to} were let go on ${gone.at.slice(0, 10)}, as older than it's kept.`] : []),
    ...(problems.length
      ? problems.map((p) => `${p.says.charAt(0).toUpperCase()}${p.says.slice(1)}.`)
      : ["Each follows the one before: none was changed, taken out, moved or cut off."]),
  ];
}

// --- Taking it elsewhere ---------------------------------------------------------------------------------------------

// An export's last line, so that one cut short is seen too: where it starts and ends, and the hash each hangs on.
export interface TrailClose {
  closes: string;
  from: number;
  after: string;
  to: number;
  entries: number;
  hash: string;
}
export const closeOf = (chain: string, first: TrailEntry | null, last: TrailEntry | null, entries: number): TrailClose => ({
  closes: chain,
  from: first?.seq ?? 0,
  after: first?.prev ?? "",
  to: last?.seq ?? 0,
  entries,
  hash: last?.hash ?? "",
});
// An export as someone holds it (JSON lines), checked by itself.
export function checkExport(text: string): TrailReport {
  const lines = text.split("\n").filter((line) => line.trim());
  const parsed = lines.map((line): Record<string, unknown> | null => {
    try {
      const value: unknown = JSON.parse(line);
      return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  });
  const end = parsed.at(-1);
  const close = end && typeof end["closes"] === "string" ? (parsed.pop(), end as unknown as TrailClose) : null;
  const chain = close?.closes ?? String(parsed[0]?.["chain"] ?? "");
  const check = trailCheck(chain, close?.to ? [{ head: { seq: close.to, hash: close.hash }, whose: "its last line" }] : [], {
    startsAt: close && close.from > 1 ? { seq: close.from - 1, hash: close.after } : null,
  });
  for (const entry of parsed) check.take((entry ?? {}) as unknown as TrailEntry);
  const report = check.end();
  if (!close)
    report.problems.push({ kind: "cut", seq: (report.to ?? 0) + 1, says: "its last line, which says where it ends, is missing: it may be cut short" });
  return report;
}

export const CSV_COLUMNS = [
  "chain",
  "seq",
  "at",
  "who",
  "for",
  "where",
  "does",
  "target",
  "detail",
  "before",
  "after",
  "commit",
  "map",
  "id",
  "prev",
  "hash",
] as const satisfies readonly (keyof TrailEntry)[];
// One a spreadsheet would run as a formula is kept as text.
const cell = (value: unknown): string => {
  const text = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
export const csvHead = CSV_COLUMNS.join(",");
export const csvLine = (entry: TrailEntry): string => CSV_COLUMNS.map((column) => cell(entry[column])).join(",");

// --- What's written to the task graph --------------------------------------------------------------------------------

// What a write to one of the store's collections says in the trail: all but who wrote it, where the document doesn't say.
export type Written = Pick<TrailEvent, "does" | "target" | "detail" | "before" | "after" | "commit" | "for"> & { who: string | null };
type Kept = "tasks" | "requests" | "cycles" | "controls" | "decisions";
const ONE: Record<Kept, string> = { tasks: "task", requests: "request", cycles: "cycle", controls: "control", decisions: "decision" };
type Loose = Doc & {
  status?: string;
  by?: string;
  sha?: string | null;
  history?: Event[];
  notes?: { by: string }[];
  approval?: Task["approval"];
  request?: string | null;
  tasks?: string[];
};

// Whose yes work goes ahead on: the person's, where the organisation names who may give it.
const behind = (approval: Task["approval"] | undefined): string | null =>
  approval?.people?.[0] ? `person:${approval.people[0].person}` : approval?.by === OPERATOR ? OPERATOR : null;
// What joins a request to the work that came of it: the request a new task is for, and the tasks a request became.
function joins(name: Kept, before: Loose | null, after: Loose): string | null {
  if (name === "tasks") return !before && after.request ? `for request ${after.request}` : null;
  const fresh = name === "requests" ? (after.tasks ?? []).filter((id) => !before?.tasks?.includes(id)) : [];
  return fresh.length ? tasksWords(fresh) : null;
}
export const tasksWords = (ids: readonly string[]): string => `${ids.length === 1 ? "task" : "tasks"} ${ids.join(", ")}`;
const yeses = (people: { person: string }[] | undefined): string =>
  people?.length ? `, yes by ${people.map((p) => `person:${p.person}`).join(" and ")}` : "";

export function written(name: Kept, was: Doc | null, now: Doc): Written {
  const [before, after] = [was as Loose | null, now as Loose];
  const one = ONE[name];
  const base = { target: `${one} ${now.id}`, before: was && digest(was), after: digest(now), commit: null, detail: null };
  if (name === "controls") {
    const control = now as Control;
    return {
      ...base,
      who: actorOf(control.by),
      for: null,
      does: `control.${control.kind}`,
      detail:
        `${control.action ?? control.acted?.outcome ?? control.scope ?? ""}${control.acted ? ` of control ${control.acted.of}` : ""}${yeses(control.approvals)}`.replace(
          /^, /,
          ""
        ) || null,
      commit: control.allow?.sha ?? null,
    };
  }
  // Who: the newest thing its history says of itself, or the newest note's writer; a new document's own.
  const event = after.history && after.history.at(-1) !== undefined && !same(after.history.at(-1), before?.history?.at(-1)) ? after.history.at(-1) : null;
  const note = (after.notes?.length ?? 0) > (before?.notes?.length ?? 0) ? after.notes?.at(-1) : null;
  const by = event?.by ?? note?.by ?? (before ? null : after.by) ?? null;
  const moved = before && before.status !== after.status;
  // The operator's yes, where named people gave it, is theirs.
  const people = after.approval?.people && !same(after.approval, before?.approval) ? after.approval.people : undefined;
  const who = by === OPERATOR && people?.[0] ? `person:${people[0].person}` : by && actorOf(by);
  const whose = name === "tasks" ? behind(after.approval) : null;
  return {
    ...base,
    who,
    for: whose === who ? null : whose,
    does: `${one}.${before ? (moved ? "moved" : "changed") : name === "cycles" ? "closed" : name === "decisions" ? "recorded" : "added"}`,
    detail: `${[moved ? `${before.status} → ${after.status}` : before ? null : after.status, joins(name, before, after)].filter(Boolean).join(", ")}${yeses(people)}`.replace(/^, /, "") || null, // prettier-ignore
    commit: event?.sha ?? (after.sha && after.sha !== before?.sha ? after.sha : null),
  };
}
const same = (a: unknown, b: unknown): boolean => canonical(a ?? null) === canonical(b ?? null);

// The store with each write to its graph said to `note`, which never throws and never waits. A document is read once
// more just before it's replaced: a replace goes through only over the very version the writer read, so that read is
// what was there. `keeps`: whether the team keeps a trail now, for a store that outlives the answer.
export function recorded(store: Store, note: (event: Written) => void, keeps?: () => Promise<boolean>): Store {
  const say = (name: Kept, was: Doc | null, now: Doc | null): void => {
    if (!now) return;
    try {
      note(written(name, was, now));
    } catch {}
  };
  const watched = <T extends Doc>(name: Kept, c: Collection<T>): Collection<T> => ({
    ...c,
    create: async (fields) => {
      const doc = await c.create(fields);
      say(name, null, doc);
      return doc;
    },
    createAs: async (id, fields) => {
      const doc = await c.createAs(id, fields);
      say(name, null, doc);
      return doc;
    },
    replace: async (doc) => {
      const was = !keeps || (await keeps()) ? await c.get(doc.id).catch(() => null) : null;
      const now = await c.replace(doc);
      say(name, was, now);
      return now;
    },
  });
  return {
    ...store,
    tasks: watched("tasks", store.tasks),
    requests: watched("requests", store.requests),
    cycles: watched("cycles", store.cycles),
    controls: watched("controls", store.controls),
    decisions: watched("decisions", store.decisions),
  };
}
