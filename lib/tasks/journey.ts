// Whole journeys (docs/plans/whole-journeys.md): what a journey says about itself, who reads it before it's built, and
// who has to pass the finished thing. A journey's record lists the people in it, every state it can be in (stops and
// failures too), and for each person in each state what they see, what they can do next and who tells them, so a cell
// nobody thought about is something code can find. Each member reads it once from its own ground; then its features can
// be claimed. Once its work is merged and its tests pass, a panel uses the running product, each seat on one question,
// and any seat holds the journey with a blocker or a major.
//
// Pure, and on the graph alone: a journey that works this way carries the mark (Task.journey), so a claim, the pace,
// the web app and another machine all agree without reading team.json. The commands are lib/commands/journey.ts; the
// proof asks this module from lib/commands/e2e.ts (journeyProofFor).
import type { Task } from "./model.ts";

// --- The record -------------------------------------------------------------------------------------------------

export const STATE_KINDS = ["start", "step", "end", "stop", "failure"] as const;
export type StateKind = (typeof STATE_KINDS)[number];
export const DEVICES = ["phone", "desktop"] as const;
export type Device = (typeof DEVICES)[number];

// One person in one state: what they see, what they can do next, and how they come to know. Or why they aren't in it.
export interface Cell {
  sees: string;
  next: string;
  told: string;
}
export type JourneyCell = Cell | { none: string };
export interface JourneyPerson {
  id: string;
  who: string;
  // What they came to get done, in their own words: all a walker is told of the journey.
  wants: string;
  // What a real one would know on the way in, and nothing the team knows besides.
  knows: string;
  // Where they begin: a path on the app, or an address.
  opens: string;
  // The harness's sign-in they use (auth.states), or null signed out.
  as: string | null;
  device: Device;
  // Where their messages can be read on the team's app (a mail catcher's address), if anywhere.
  inbox?: string;
  // Whether a walker walks as them: false for somebody who only waits, or is only told.
  walks: boolean;
}
export interface JourneyState {
  id: string;
  what: string;
  kind: StateKind;
  cells: Record<string, JourneyCell>;
  // Why no test can put the product in this state, where that's so: every other state has one, tagged @state-<id>.
  noSpec?: string;
}
// What differs from one time to the next, and the ordinary values it takes: how many, how much, signed in or not, the
// second time. The usual one is what everybody tries; the others are where a finished journey still breaks.
export interface JourneyVary {
  id: string;
  what: string;
  values: string[];
}
export interface JourneyRecord {
  goal: string;
  people: JourneyPerson[];
  states: JourneyState[];
  varies: JourneyVary[];
  needs: {
    // What it leans on outside the product, and the state people are in when that's down.
    services: { name: string; down: string }[];
    // What it needs set, by name, and what happens without it.
    settings: { name: string; without: string }[];
  };
  measure: { what: string; where: string };
  leaves: string[];
}

// --- What a journey keeps besides ---------------------------------------------------------------------------------

export interface JourneyGap {
  id: string;
  role: string;
  text: string;
  edition: number;
  at: string;
  state: "open" | "taken" | "left";
  why?: string;
}
export interface JourneyRead {
  role: string;
  edition: number;
  at: string;
  // What it checked, where it found nothing to add.
  checked?: string;
  gaps: string[];
}
export const SEAT_VERDICTS = ["pass", "issues"] as const;
export type SeatVerdict = (typeof SEAT_VERDICTS)[number];
export interface JourneyVerdict {
  // A role, or walker:<person>.
  seat: string;
  verdict: SeatVerdict;
  // What they did and what they saw, and for a walker the words on the screen that told them they were done.
  did: string;
  saw?: string;
  // The walk the factory recorded (lib/walk.ts), by its id.
  walk?: string;
  found: string[];
  // What varies in the journey (JourneyRecord.varies, by id) that they tried each value of.
  tried?: string[];
  sha: string;
  // The journey's finished tasks in the commit they judged, each as it was merged (mergeOf): what merges after, one of
  // them built again included, is what they haven't seen.
  covers: string[];
  edition: number;
  round: number;
  at: string;
}
export interface JourneyWhole {
  // How many times what the journey is has changed since it was first ready: each is read and walked again.
  edition: number;
  why?: string;
  // When this edition began, and when the record was last saved: a walk from before the one, or a gap "taken" since
  // the other, stands for nothing.
  since?: string;
  savedAt?: string;
  // The team stopped keeping records (team.json journeys.whole turned off): the journey is a title over its tasks
  // again, until it's turned back on (ops.ts inStep).
  off?: boolean;
  record: JourneyRecord | null;
  // The people and states it had once it was ready: what a later record is compared with (shapeChange).
  shape?: Shape;
  // The roles that read it and sit on its panel: the team's, as it was when a command last touched this.
  seats: string[];
  reads: JourneyRead[];
  gaps: JourneyGap[];
  verdicts: JourneyVerdict[];
}

// The people of a record (true: walked), its states (true: a test is asked for), and how many values each thing that
// varies has.
export interface Shape {
  people: Record<string, boolean>;
  states: Record<string, boolean>;
  varies?: Record<string, number>;
}

export const newWhole = (seats: string[]): JourneyWhole => ({ edition: 1, record: null, seats, reads: [], gaps: [], verdicts: [] });
// Whether a journey works this way: it carries the mark, and the team still keeps records.
export const isWhole = (t: Pick<Task, "kind" | "journey">): t is Task & { journey: JourneyWhole } =>
  t.kind === "journey" && Boolean(t.journey) && !t.journey?.off;

// The ones begun or to be, and not closed: they're finished before anything new is thought of.
export const unfinishedWhole = (t: Task): t is Task & { journey: JourneyWhole } =>
  isWhole(t) && ["triage", "proposed", "approved", "building", "review"].includes(t.status);

// --- The seats ----------------------------------------------------------------------------------------------------

export const WALKER = "walker";
// The seat that tries what varies.
const TESTER = "tester";
export interface Seat {
  // What it answers about the finished thing, by using it.
  asks: string;
  // What it reads the record for, before anything is built. The walker never reads it.
  reads?: string;
  // What it does to find out: evidence no other seat brings.
  how: string;
  // The merged work that makes its pass out of date.
  renews: (t: Task) => boolean;
  // The same, in words.
  after: string;
}
const feature = (t: Task): boolean => t.kind === "feature";
// In the order they're shown. Walkers sit first (seatsNext); the rest sit together.
export const PANEL: Record<string, Seat> = {
  [WALKER]: {
    asks: "Can I finish this, knowing only what I know?",
    how: "walks it as one person in the factory's browser, told only who they are and what they want",
    renews: feature,
    after: "a feature",
  },
  tester: {
    asks: "Is every screen true, in every state, for everyone in it?",
    reads:
      "states nobody listed (an expired link, a second click, two people at once, money or stock that ran out, a person who comes back next week), and ordinary differences nobody listed (the smallest amount, several instead of one, signed in halfway, a second try)",
    how: "puts the product in each state, and through each thing that varies, and reads what every person is shown and sent, against what is really so in the data",
    renews: feature,
    after: "a feature",
  },
  "ux-specialist": {
    asks: "Is it clear and good all the way through, on a phone and on a desktop?",
    reads: "a person who would be lost: nothing to do next, a wait with no word of how long, words only the team would use",
    how: "goes through it end to end at both sizes, with the keyboard too, and judges the steps between pages, not only the pages",
    renews: (t) => (t.kind === "feature" || t.kind === "bug" || t.kind === "ux") && t.ui !== false,
    after: "a feature or a fix that changes what people see",
  },
  "security-reviewer": {
    asks: "Can anyone see or do what they shouldn't, at any point in it?",
    reads: "what each person could learn about another, or do in their place, in each state",
    how: "tries each step as the wrong person, by address and through the API, and works out what the figures shown give away",
    renews: (t) => Boolean(t.security?.files.length || t.security?.sent || t.security?.seen) || t.critical.length > 0,
    after: "work on a security path",
  },
  scaffolder: {
    asks: "Does it hold with production's settings, and when each service it needs fails?",
    reads: "a service or a setting it depends on that isn't listed, and what people meet when it's missing",
    how: "runs it with only what production has set (a6g release status lists what's missing), and with each service made to fail",
    renews: (t) => t.kind === "feature" || t.kind === "scaffold" || t.kind === "test-infra",
    after: "a feature or harness work",
  },
  architect: {
    asks: "Does it fit the codebase, or is there now a second version of something?",
    reads: "what already does part of this and should be built on, and what has to change first",
    how: "reads what was merged for it as one change: what's repeated, what bypasses the shared way, what can't be undone",
    renews: (t) => t.kind === "feature" || t.kind === "chore",
    after: "a feature or a chore",
  },
  "business-lead": {
    asks: "Does it do the job it was built for, and will the measure say so?",
    reads: "whether finishing it gets the person what they came for, and whether the measure would show it if it didn't",
    how: "goes through it as the person it's for, and reads the measure where the record says it is",
    renews: feature,
    after: "a feature",
  },
};
// The seats a team has, of the roles it has.
export const seatsOf = (roles: Iterable<string>): string[] => {
  const has = new Set(roles);
  return Object.keys(PANEL).filter((role) => has.has(role));
};
export const readersOf = (seats: string[]): string[] => seats.filter((role) => PANEL[role]?.reads);
export const seatName = (role: string, person?: string): string => (person ? `${role}:${person}` : role);
export const seatRole = (seat: string): string => seat.split(":")[0] ?? seat;
export const seatPerson = (seat: string): string | null => (seat.includes(":") ? seat.slice(seat.indexOf(":") + 1) : null);
// The panel of one journey: a walker for each person who walks it, and each other seat once.
export function panelOf(whole: JourneyWhole, seats = whole.seats): string[] {
  const walkers = seats.includes(WALKER) ? (whole.record?.people ?? []).filter((p) => p.walks).map((p) => seatName(WALKER, p.id)) : [];
  return [...walkers, ...seats.filter((role) => role !== WALKER)];
}

// --- Reading a record from JSON -----------------------------------------------------------------------------------

export const RECORD_LIMITS = { people: 8, states: 32, text: 400, services: 12, settings: 24, leaves: 12, varies: 12, values: 8 } as const;
const PERSON_ID = /^[a-z][a-z0-9-]{0,30}$/;
const NOT_INVOLVED = /^not involved\s*[:,-]\s*/i;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// A record from its JSON, or everything wrong with it at once. `signIns`: the names the team's harness makes, when the
// caller knows them. What's only missing isn't wrong: recordGaps says that, of a record that could be read.
export function recordFrom(input: unknown, { signIns }: { signIns?: string[] } = {}): JourneyRecord | { problems: string[] } {
  const problems: string[] = [];
  const bad = (where: string, what: string): void => void problems.push(`${where}: ${what}`);
  if (!isObject(input)) return { problems: ["the record is a JSON object (a6g journey help record shows its shape)"] };
  const text = (value: unknown, where: string): string => {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string") return (bad(where, "text"), "");
    const said = value.replace(/\s+/g, " ").trim();
    if (said.length > RECORD_LIMITS.text) bad(where, `${said.length} characters: keep it to ${RECORD_LIMITS.text}`);
    return said;
  };
  const only = (value: Record<string, unknown>, keys: string[], where: string): void => {
    for (const key of Object.keys(value)) if (!keys.includes(key)) bad(where ? `${where}.${key}` : key, `not one of ${keys.join(", ")}`);
  };
  const list = (value: unknown, where: string, most: number): Record<string, unknown>[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return (bad(where, "a list"), []);
    if (value.length > most) bad(where, `${value.length} of them: at most ${most}, or it's more than one journey`);
    return value.filter((item, i): item is Record<string, unknown> => isObject(item) || (bad(`${where}[${i}]`, "an object"), false));
  };
  const named = (value: unknown, where: string, taken: Set<string>): string => {
    const id = typeof value === "string" ? value : "";
    if (!PERSON_ID.test(id)) bad(`${where}.id`, "a short name in lowercase letters, digits and - (it names a seat or a test's tag)");
    else if (taken.has(id)) bad(`${where}.id`, `"${id}" is there twice`);
    taken.add(id);
    return id;
  };

  only(input, ["goal", "people", "states", "varies", "needs", "measure", "leaves"], "");
  const ids = new Set<string>();
  const people = list(input.people, "people", RECORD_LIMITS.people).map((raw, i): JourneyPerson => {
    const id = named(raw.id, `people[${i}]`, ids);
    const at = `people ${id || i}`;
    only(raw, ["id", "who", "wants", "knows", "opens", "as", "device", "inbox", "walks"], at);
    const as = raw.as === undefined || raw.as === null || raw.as === "signed-out" ? null : text(raw.as, `${at}.as`);
    if (as && signIns && !signIns.includes(as))
      bad(
        `${at}.as`,
        `the harness makes no sign-in "${as}" (it makes ${signIns.join(", ") || "none yet"}): a test-infra task adds it (.a6g/harness.json auth.states)`
      );
    const device = raw.device ?? "phone";
    if (!(DEVICES as readonly unknown[]).includes(device)) bad(`${at}.device`, DEVICES.join(" or "));
    if (raw.walks !== undefined && typeof raw.walks !== "boolean") bad(`${at}.walks`, "true or false");
    const opens = text(raw.opens, `${at}.opens`);
    if (opens && !/^(\/|https?:\/\/)/.test(opens)) bad(`${at}.opens`, "where they begin: a path on the app starting with /, or an address");
    const inbox = text(raw.inbox, `${at}.inbox`);
    if (inbox && !/^(\/|https?:\/\/)/.test(inbox))
      bad(`${at}.inbox`, "where their messages can be read: a path on the app, or an address on this machine");
    return {
      id,
      who: text(raw.who, `${at}.who`),
      wants: text(raw.wants, `${at}.wants`),
      knows: text(raw.knows, `${at}.knows`),
      opens,
      as,
      device: device as Device,
      ...(inbox ? { inbox } : {}),
      walks: raw.walks !== false,
    };
  });
  const stateIds = new Set<string>();
  const states = list(input.states, "states", RECORD_LIMITS.states).map((raw, i): JourneyState => {
    const id = named(raw.id, `states[${i}]`, stateIds);
    const at = `state ${id || i}`;
    only(raw, ["id", "what", "kind", "cells", "noSpec"], at);
    if (!(STATE_KINDS as readonly unknown[]).includes(raw.kind)) bad(`${at}.kind`, STATE_KINDS.join(", "));
    const cells: Record<string, JourneyCell> = {};
    if (raw.cells !== undefined && !isObject(raw.cells)) bad(`${at}.cells`, "an object: a person's id, and what the state is for them");
    for (const [who, cell] of Object.entries(isObject(raw.cells) ? raw.cells : {})) {
      const where = `${at}, ${who}`;
      if (!ids.has(who)) bad(where, "nobody in people has that id");
      else if (typeof cell === "string") {
        if (!NOT_INVOLVED.test(cell)) bad(where, 'say sees, next and told, or "not involved: <why>"');
        else cells[who] = { none: text(cell, where).replace(NOT_INVOLVED, "") };
      } else if (isObject(cell) && typeof cell["none"] === "string") {
        // As the record is kept, and as a6g journey show --json prints it.
        only(cell, ["none"], where);
        cells[who] = { none: text(cell["none"], where) };
      } else if (!isObject(cell)) bad(where, 'say sees, next and told, or "not involved: <why>"');
      else {
        only(cell, ["sees", "next", "told"], where);
        cells[who] = { sees: text(cell.sees, `${where}.sees`), next: text(cell.next, `${where}.next`), told: text(cell.told, `${where}.told`) };
      }
    }
    const noSpec = text(raw.noSpec, `${at}.noSpec`);
    return { id, what: text(raw.what, `${at}.what`), kind: raw.kind as StateKind, cells, ...(noSpec ? { noSpec } : {}) };
  });
  const varyIds = new Set<string>();
  const varies = list(input.varies, "varies", RECORD_LIMITS.varies).map((raw, i): JourneyVary => {
    const id = named(raw.id, `varies[${i}]`, varyIds);
    const at = `varies ${id || i}`;
    only(raw, ["id", "what", "values"], at);
    if (raw.values !== undefined && !Array.isArray(raw.values)) bad(`${at}.values`, "a list of the values worth trying");
    const values = Array.isArray(raw.values) ? raw.values : [];
    if (values.length > RECORD_LIMITS.values) bad(`${at}.values`, `${values.length} of them: the ${RECORD_LIMITS.values} that differ most`);
    return { id, what: text(raw.what, `${at}.what`), values: values.map((value, n) => text(value, `${at}.values[${n}]`)).filter(Boolean) };
  });
  if (input.needs !== undefined && !isObject(input.needs)) bad("needs", "an object with services and settings");
  const needs = isObject(input.needs) ? input.needs : {};
  only(needs, ["services", "settings"], "needs");
  const services = list(needs.services, "needs.services", RECORD_LIMITS.services).map((raw, i) => {
    only(raw, ["name", "down"], `needs.services[${i}]`);
    return { name: text(raw.name, `needs.services[${i}].name`), down: text(raw.down, `needs.services[${i}].down`) };
  });
  const settings = list(needs.settings, "needs.settings", RECORD_LIMITS.settings).map((raw, i) => {
    only(raw, ["name", "without"], `needs.settings[${i}]`);
    return { name: text(raw.name, `needs.settings[${i}].name`), without: text(raw.without, `needs.settings[${i}].without`) };
  });
  if (input.measure !== undefined && !isObject(input.measure)) bad("measure", 'an object: "what" the number is, and "where" it\'s read');
  const measure = isObject(input.measure) ? input.measure : {};
  only(measure, ["what", "where"], "measure");
  if (input.leaves !== undefined && !Array.isArray(input.leaves)) bad("leaves", "a list of what it leaves out on purpose");
  const leaves = (Array.isArray(input.leaves) ? input.leaves : []).slice(0, RECORD_LIMITS.leaves).map((item, i) => text(item, `leaves[${i}]`));
  const record: JourneyRecord = {
    goal: text(input.goal, "goal"),
    people,
    states,
    varies,
    needs: { services, settings },
    measure: { what: text(measure.what, "measure.what"), where: text(measure.where, "measure.where") },
    leaves: leaves.filter(Boolean),
  };
  return problems.length ? { problems } : record;
}

// --- What's missing -----------------------------------------------------------------------------------------------

// Words that fill a cell without saying anything.
const EMPTY = /^(n\/?a|none|nil|tbd|tbc|todo|to do|same|same as above|see above|as above|unknown|\?+|-+|\.+|…)\.?$/i;
const blank = (said: string | undefined): boolean => !said?.trim() || EMPTY.test(said.trim());
// A person whose next step is only to wait, or nothing; and a wait the product ends without anybody ("wait: the page moves
// on by itself within a minute"), which leaves nobody stuck.
const WAITS = /^(nothing|no next step|waits?\b|they wait|just wait)/i;
const ENDS_ITSELF = /\b(by itself|on its own)\b/i;
export const involved = (cell: JourneyCell | undefined): cell is Cell => cell !== undefined && !("none" in cell);

// What keeps a record from being complete, in the order it's read. Empty when it is.
export function recordGaps(record: JourneyRecord): string[] {
  const gaps: string[] = [];
  if (blank(record.goal)) gaps.push("goal: why anybody starts it, and what is true when it's over");
  if (!record.people.length) gaps.push("people: everyone in it, those who only wait or are told included");
  for (const p of record.people) {
    if (blank(p.who)) gaps.push(`${p.id}: who they are`);
    if (p.walks && blank(p.wants)) gaps.push(`${p.id}: what they came to get done (wants)`);
    if (p.walks && blank(p.knows)) gaps.push(`${p.id}: what a real one knows on the way in (knows)`);
    if (p.walks && blank(p.opens)) gaps.push(`${p.id}: where they begin (opens)`);
  }
  if (record.people.length && !record.people.some((p) => p.walks)) gaps.push("people: nobody walks it (every one says walks: false)");
  const kinds = new Set(record.states.map((s) => s.kind));
  if (!kinds.has("start")) gaps.push("states: where it starts (kind start)");
  if (!kinds.has("end")) gaps.push("states: where it ends well (kind end)");
  if (!kinds.has("stop") && !kinds.has("failure"))
    gaps.push("states: no way it can stop or fail (kinds stop and failure): refused, expired, cancelled, a service down");
  for (const s of record.states) {
    if (blank(s.what)) gaps.push(`${s.id}: what is so in this state`);
    const inIt: Cell[] = [];
    for (const p of record.people) {
      const cell = s.cells[p.id];
      if (!cell) gaps.push(`${s.id}, ${p.id}: nothing said (what they see, do next and are told, or "not involved: <why>")`);
      else if ("none" in cell) {
        if (blank(cell.none)) gaps.push(`${s.id}, ${p.id}: why they aren't involved`);
      } else {
        const missing = [
          ...(blank(cell.sees) ? ["what they see"] : []),
          ...(blank(cell.next) ? ["what they can do next"] : []),
          ...(blank(cell.told) ? ["how they're told, or why they aren't"] : []),
        ];
        if (missing.length) gaps.push(`${s.id}, ${p.id}: ${missing.join("; ")}`);
        inIt.push(cell);
      }
    }
    if (record.people.length && record.people.every((p) => s.cells[p.id]) && !inIt.length) gaps.push(`${s.id}: nobody is in it`);
    // A state everyone can only wait in never ends by itself: somebody has the next step, or it says what moves it on.
    if (s.kind !== "end" && inIt.length && inIt.every((cell) => !blank(cell.next) && WAITS.test(cell.next) && !ENDS_ITSELF.test(cell.next)))
      gaps.push(
        `${s.id}: a dead end, since everyone in it only waits: who moves it on, and what do they press? If the product does, say it moves on "by itself", and how soon`
      );
  }
  if (!record.varies?.length)
    gaps.push(
      "varies: what differs from one time to the next, and the ordinary values worth trying (how many, the smallest and the largest amount, signed in or not, a second try)"
    );
  for (const v of record.varies ?? []) {
    if (blank(v.what)) gaps.push(`${v.id}: what it is that varies`);
    if (new Set(v.values.map((value) => value.toLowerCase())).size < 2) gaps.push(`${v.id}: two values or more, or it doesn't vary`);
  }
  const failures = new Set(record.states.filter((s) => s.kind === "failure" || s.kind === "stop").map((s) => s.id));
  for (const service of record.needs.services) {
    if (blank(service.name)) gaps.push("needs.services: a service with no name");
    else if (!failures.has(service.down))
      gaps.push(
        `${service.name}: the state people are in when it's down ("down" names a state of kind failure or stop${service.down ? `; "${service.down}" isn't one` : ""})`
      );
  }
  for (const setting of record.needs.settings)
    if (blank(setting.name)) gaps.push("needs.settings: a setting with no name");
    else if (blank(setting.without)) gaps.push(`${setting.name}: what happens without it`);
  if (blank(record.measure.what)) gaps.push("measure: the number that says it does its job");
  else if (blank(record.measure.where)) gaps.push("measure: where that number is read");
  return gaps;
}

// The states a test has to put the product in.
export const statesToProve = (record: JourneyRecord | null): string[] => (record?.states ?? []).filter((s) => !s.noSpec).map((s) => s.id);

// --- Before it's built --------------------------------------------------------------------------------------------

const some = (items: string[], n = 3): string => `${items.slice(0, n).join("; ")}${items.length > n ? `; and ${items.length - n} more` : ""}`;
// The roles that still have to read this edition of the record.
export const unread = (whole: JourneyWhole, seats = whole.seats): string[] =>
  readersOf(seats).filter((role) => !whole.reads.some((read) => read.role === role && read.edition === whole.edition));
export const openGaps = (whole: JourneyWhole): JourneyGap[] => whole.gaps.filter((gap) => gap.state === "open");

// Why a journey's features can't be claimed yet, or null when its record is ready.
export function notReady(whole: JourneyWhole, seats = whole.seats): string | null {
  if (!whole.record) return "it has no record yet: who is in it, and every state it can be in";
  const missing = recordGaps(whole.record);
  if (missing.length) return `its record is missing ${missing.length} thing${missing.length === 1 ? "" : "s"}: ${some(missing)}`;
  const waiting = unread(whole, seats);
  if (waiting.length) return `its record waits to be read by the ${waiting.join(", the ")}`;
  const open = openGaps(whole);
  return open.length
    ? `${open.length} gap${open.length === 1 ? "" : "s"} in its record to settle: ${some(open.map((gap) => `${gap.id} (${gap.role}) ${gap.text}`))}`
    : null;
}

// What of a journey a new record changes that has to be read again: people and states gone or added, a state no test is
// asked for any more, or something that varies left untried. The words of a cell are the planner's to sharpen, and one
// more thing that varies only sends the tester back (panelStands).
export function shapeChange(before: Shape | undefined, record: JourneyRecord): string[] {
  if (!before) return [];
  const after = shapeOf(record);
  const said: string[] = [];
  for (const [what, was, now, dropped] of [
    ["person", before.people, after.people, "isn't walked any more"],
    ["state", before.states, after.states, "asks for no test any more"],
  ] as const) {
    for (const id of Object.keys(now)) if (!Object.hasOwn(was, id)) said.push(`${what} ${id} is new`);
    for (const id of Object.keys(was)) if (!Object.hasOwn(now, id)) said.push(`${what} ${id} is gone`);
    for (const id of Object.keys(now)) if (was[id] && !now[id]) said.push(`${what} ${id} ${dropped}`);
  }
  for (const [id, values] of Object.entries(before.varies ?? {})) {
    const left = after.varies?.[id] ?? 0;
    if (left < values) said.push(left ? `${id} is tried with ${left} values, not ${values}` : `${id}, which varies, is gone`);
  }
  return said;
}
export const shapeOf = (record: JourneyRecord): Shape => ({
  people: Object.fromEntries(record.people.map((p) => [p.id, p.walks])),
  states: Object.fromEntries(record.states.map((s) => [s.id, !s.noSpec])),
  varies: Object.fromEntries((record.varies ?? []).map((v) => [v.id, v.values.length])),
});
// The journey with its shape kept once it's ready.
export const settledShape = (whole: JourneyWhole): JourneyWhole =>
  whole.record && !whole.shape && !notReady(whole) ? { ...whole, shape: shapeOf(whole.record) } : whole;

// --- Once it's built ----------------------------------------------------------------------------------------------

// The journey's tasks whose work is merged: what a verdict covers. One folded into another has no merge of its own.
export const mergedUnder = (journey: Pick<Task, "id">, all: Task[]): Task[] =>
  all.filter((t) => t.parent === journey.id && t.status === "done" && Boolean(t.sha));
// The seats a journey is judged by: the team's as it is now, or, once it's done, those that passed it. A role that joins
// later reopens nothing.
export const seatsFor = (t: Pick<Task, "status"> & { journey: JourneyWhole }, seats: string[]): string[] =>
  t.status === "done" ? t.journey.seats : seats;

// A finished task as it was merged: built again, it's another.
export const mergeOf = (t: Pick<Task, "id" | "sha">): string => `${t.id}@${t.sha}`;
const isOpen = (t: Task): boolean => t.status !== "done" && t.status !== "rejected";
const serious = (t: Task): boolean => t.severity === "blocker" || t.severity === "major";

export type SeatState = "due" | "issues" | "again" | "passed";
export interface SeatStanding {
  seat: string;
  state: SeatState;
  why: string;
  // How many times it has sat.
  round: number;
  last: JourneyVerdict | null;
}
// Where each seat stands. "due": it hasn't sat. "issues": it holds the journey, and what it found is still being fixed.
// "again": it has to look again, since what it found is fixed, or what merged since bears on its question. "passed".
export function panelStands(journey: Task & { journey: JourneyWhole }, all: Task[], seats = journey.journey.seats): SeatStanding[] {
  const whole = journey.journey;
  const byId = new Map(all.map((t) => [t.id, t]));
  const merged = mergedUnder(journey, all);
  return panelOf(whole, seats).map((seat): SeatStanding => {
    const role = seatRole(seat);
    const mine = whole.verdicts.filter((v) => v.seat === seat);
    const last = mine.at(-1) ?? null;
    const base = { seat, last, round: mine.length };
    if (!last) return { ...base, state: "due", why: "it hasn't sat yet" };
    if (last.verdict === "issues") {
      const open = last.found.filter((id) => {
        const t = byId.get(id);
        return t && isOpen(t) && serious(t);
      });
      return open.length
        ? { ...base, state: "issues", why: `it found ${open.map((id) => `#${id}`).join(", ")}, still open` }
        : { ...base, state: "again", why: "what it found is settled: it looks again" };
    }
    if (last.edition < whole.edition && (role === WALKER || role === "tester"))
      return { ...base, state: "again", why: "the journey has changed since it passed" };
    const untried = role === TESTER ? notTried(whole.record, last.tried) : [];
    if (untried.length) return { ...base, state: "again", why: `it hasn't tried what varies: ${some(untried)}` };
    const since = merged.filter((t) => !last.covers.includes(mergeOf(t)) && PANEL[role]?.renews(t));
    if (since.length)
      return {
        ...base,
        state: "again",
        why: `merged since it passed: ${some(
          since.map((t) => `#${t.id}`),
          5
        )}`,
      };
    return { ...base, state: "passed", why: `at ${last.sha.slice(0, 9)}` };
  });
}
// What varies in a journey that isn't among what somebody tried.
const notTried = (record: JourneyRecord | null, tried: string[] = []): string[] =>
  (record?.varies ?? []).map((v) => v.id).filter((id) => !tried.includes(id));
// Who sits now: the walkers while any is due, then everyone else who is.
export function seatsNext(stands: SeatStanding[]): SeatStanding[] {
  const waiting = stands.filter((s) => s.state === "due" || s.state === "again");
  const walkers = waiting.filter((s) => seatRole(s.seat) === WALKER);
  return walkers.length ? walkers : stands.some((s) => seatRole(s.seat) === WALKER && s.state === "issues") ? [] : waiting;
}

// Why a journey isn't whole yet, its tests aside, or null when it is. Null for a journey without the mark.
export function notWhole(journey: Task, all: Task[], seats?: string[]): string | null {
  if (!isWhole(journey)) return null;
  const on = seats ?? journey.journey.seats;
  const early = notReady(journey.journey, on);
  if (early) return `journey ${journey.id} isn't ready: ${early} (a6g journey show ${journey.id})`;
  const waiting = panelStands(journey, all, on).filter((s) => s.state !== "passed");
  return waiting.length
    ? `journey ${journey.id} waits for ${waiting.length} of its panel: ${some(
        waiting.map((s) => `${s.seat} (${s.why})`),
        4
      )}`
    : null;
}

// Whether a finished journey has to be opened again: work merged under it that its panel hasn't seen.
export const outdated = (journey: Task, all: Task[]): boolean =>
  isWhole(journey) && journey.status === "done" && panelStands(journey, all).some((s) => s.state !== "passed");

// Why a seat can't record this verdict, or null when it can.
export function verdictRefusal(
  journey: Task & { journey: JourneyWhole },
  all: Task[],
  { seat, verdict, did, found, covers, tried = [] }: Pick<JourneyVerdict, "seat" | "verdict" | "did" | "found" | "covers" | "tried">,
  seats = journey.journey.seats
): string | null {
  const early = notReady(journey.journey, seats);
  if (early) return `journey ${journey.id} isn't ready to be judged: ${early}`;
  const panel = panelOf(journey.journey, seats);
  if (!panel.includes(seat)) return `journey ${journey.id}'s panel has no ${seat} (it has ${panel.join(", ")})`;
  const open = all.filter((t) => t.parent === journey.id && isOpen(t));
  const merged = mergedUnder(journey, all);
  if (!merged.length) return `nothing built for journey ${journey.id} is merged yet`;
  const unseen = merged.filter((t) => !covers.includes(mergeOf(t)));
  if (unseen.length)
    return `the commit you judged doesn't hold ${some(
      unseen.map((t) => `#${t.id}`),
      5
    )}, merged for journey ${journey.id}: judge the app as it runs now`;
  if (did.trim().length < DID_LEAST)
    return `say what you did and what you saw, step by step (--did, ${DID_LEAST} characters or more): it's the evidence the journey is closed on`;
  const byId = new Map(all.map((t) => [t.id, t]));
  const strange = found.filter((id) => !byId.has(id));
  if (strange.length)
    return `--found: no task ${strange.join(", ")}: file each finding first (a6g task add "…" --kind bug|ux --sev … --parent ${journey.id})`;
  const varies = (journey.journey.record?.varies ?? []).map((v) => v.id);
  const unknown = tried.filter((id) => !varies.includes(id));
  if (unknown.length) return `--tried: nothing called ${unknown.join(", ")} varies in journey ${journey.id} (what does: ${varies.join(", ")})`;
  const role = seatRole(seat);
  if (verdict === "issues") {
    if (!found.some((id) => serious(byId.get(id) as Task) && isOpen(byId.get(id) as Task)))
      return `issues holds the journey for a blocker or a major that's still open: name one with --found <ids>. With only minor findings, it's a pass`;
    return null;
  }
  const unbuilt = open.filter((t) => t.kind === "feature");
  if (unbuilt.length)
    return `it isn't finished: ${some(
      unbuilt.map((t) => `#${t.id}`),
      5
    )} ${unbuilt.length === 1 ? "is" : "are"} still to be built. What you found so far can be filed, or held with issues; a pass is for the whole of it`;
  const untried = role === TESTER ? notTried(journey.journey.record, tried) : [];
  if (untried.length)
    return `to pass it, try each value of what varies, to the end, and say so: --tried ${varies.join(",")} (not yet: ${untried.join(", ")}). One you can't reach is a test-infra finding`;
  // Every walker files as the walker: one another walker named in its verdict is that one's to hold.
  const others = role === WALKER ? journey.journey.verdicts.filter((v) => v.seat !== seat).flatMap((v) => v.found) : [];
  const held = open.filter((t) => serious(t) && (found.includes(t.id) || (t.by === role && !others.includes(t.id))));
  return held.length
    ? `you can't pass it while what you found is open: ${some(
        held.map((t) => `#${t.id}`),
        5
      )}`
    : null;
}
export const DID_LEAST = 40;

// --- In words -----------------------------------------------------------------------------------------------------

// All a walker is told. Never the states, the cells, or that there is a record.
export function walkerBrief(person: JourneyPerson, appUrl: string | null): string {
  const at = person.opens.startsWith("/") ? `${appUrl ?? ""}${person.opens}` : person.opens;
  return [
    `Who you are: ${person.who}`,
    `What you came to do: ${person.wants}`,
    `What you know: ${person.knows}`,
    `You begin at ${at}, on a ${person.device}, ${person.as ? "signed in to your own account" : "not signed in"}.`,
    ...(person.inbox ? [`Your messages arrive at ${person.inbox}`] : []),
  ].join("\n");
}

// Part of a record: the states named, or one person's way through all of them. A long record is read a piece at a time.
export function recordPart(record: JourneyRecord, { states = [], person }: { states?: string[]; person?: string | undefined }): string {
  const people = record.people.filter((p) => !person || p.id === person);
  return recordText({ ...record, people, states: record.states.filter((s) => !states.length || states.includes(s.id)) }).replace(
    /\n(Varies|Services|Settings|Measure|Leaves out):[\s\S]*$/,
    ""
  );
}

// The record as text, one state at a time: what a6g journey show prints and a member reads.
export function recordText(record: JourneyRecord): string {
  const people = record.people.map(
    (p) =>
      `- ${p.id}: ${p.who || "?"}${p.walks ? ` Wants: ${p.wants || "?"} Knows: ${p.knows || "?"} Begins at ${p.opens || "?"} on a ${p.device}, ${p.as ? `as ${p.as}` : "signed out"}.` : " Doesn't walk it."}`
  );
  const states = record.states.flatMap((s) => [
    `- ${s.id} (${s.kind}): ${s.what || "?"}${s.noSpec ? ` No test: ${s.noSpec}` : ""}`,
    ...record.people.map((p) => {
      const cell = s.cells[p.id];
      if (!cell) return `    ${p.id}: (nothing said)`;
      return "none" in cell
        ? `    ${p.id}: not involved: ${cell.none}`
        : `    ${p.id}: sees ${cell.sees || "?"} | next ${cell.next || "?"} | told ${cell.told || "?"}`;
    }),
  ]);
  return [
    `Goal: ${record.goal || "?"}`,
    `People:\n${people.join("\n") || "- none"}`,
    `States:\n${states.join("\n") || "- none"}`,
    ...(record.varies?.length ? [`Varies:\n${record.varies.map((v) => `- ${v.id}: ${v.what || "?"}: ${v.values.join(" | ") || "?"}`).join("\n")}`] : []),
    ...(record.needs.services.length ? [`Services: ${record.needs.services.map((s) => `${s.name} (down: ${s.down || "?"})`).join("; ")}`] : []),
    ...(record.needs.settings.length ? [`Settings: ${record.needs.settings.map((s) => `${s.name} (without it: ${s.without || "?"})`).join("; ")}`] : []),
    `Measure: ${record.measure.what || "?"}, read at ${record.measure.where || "?"}`,
    ...(record.leaves.length ? [`Leaves out: ${record.leaves.join("; ")}`] : []),
  ].join("\n");
}

// Where a journey stands, in a line, for a list and the planner's context.
export function wholeLine(journey: Task, all: Task[]): string | null {
  if (!isWhole(journey)) return null;
  const early = notReady(journey.journey);
  if (early) return early;
  const stands = panelStands(journey, all);
  const passed = stands.filter((s) => s.state === "passed").length;
  return passed === stands.length ? "whole" : `panel ${passed}/${stands.length}`;
}
