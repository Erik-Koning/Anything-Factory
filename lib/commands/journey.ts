// a6g journey …: whole journeys (lib/tasks/journey.ts). The planner writes a journey's record, each member reads it
// once from its own ground, the planner settles what they add, and its features can be claimed. Once its work is merged
// and its tests pass, each seat of its panel uses the running product and records what it found.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LoadedTeam, Team } from "../config.ts";
import { readHarness } from "../harness.ts";
import { asOperator, teamSession } from "../session.ts";
import {
  isWhole,
  type JourneyGap,
  type JourneyVerdict,
  type JourneyWhole,
  mergedUnder,
  mergeOf,
  newWhole,
  notReady,
  openGaps,
  outdated,
  PANEL,
  panelStands,
  readersOf,
  RECORD_LIMITS,
  recordFrom,
  recordGaps,
  recordPart,
  recordText,
  SEAT_VERDICTS,
  type SeatVerdict,
  seatName,
  seatsFor,
  seatsNext,
  seatsOf,
  settledShape,
  shapeChange,
  statesToProve,
  verdictRefusal,
  WALKER,
  wholeLine,
} from "../tasks/journey.ts";
import { journeyDue, move, nowIso, OPERATOR, type Task, withEvent, landedAt } from "../tasks/model.ts";
import { inStep, openTeamStore } from "../tasks/ops.ts";
import { Refused, type Store, update } from "../tasks/store.ts";
import { list, type Options, parseArgs, text as optionText } from "../util.ts";
import { sawWords, type Walk, walksOf } from "../walk.ts";
import { specsProofFor } from "./e2e.ts";

export const USAGE = `usage: a6g journey <command>
  record <id> --file <record.json> [--why "…"]
      (the planner) who is in the journey, every state it can be in, and what each person sees, does next and is told in
      each. a6g journey help record shows the shape; what's missing is listed until nothing is. Once it's been ready,
      a person or a state added or taken out makes a new edition, which is read and walked again: --why says what changed
  show <id> [--json]     the record, what's missing, who has read it, and its panel
  show <id> [--as <person>] [--state <ids>]   part of a long one: one person's way through it, or some of its states
  read <id> --gap "<what's missing, for whom, in which state>" [--gap "…"] | --nothing "<what you checked>"
      (each member with a seat, once) from your own ground: what the record leaves out
  settle <id> <gap> taken | left --why "…"
      (the planner) what a member added: taken into the record, or left, and why
  verdict <id> pass|issues --did "<what you did and saw>" [--found <ids>] [--tried <ids>] [--as <person> --saw "<words>"]
      (each seat, once its work is merged) by using the running product. issues names what holds it, one of them a blocker
      or a major: findings you filed, or another member's you'd hold it for too. To pass, the
      tester names everything the record says varies, each value tried (--tried). A walker says who it walked as, and to
      pass, words from the screen that told it it was done
  status [<id>]          where every journey stands, and who sits next`;

const RECORD_HELP = `A journey's record (a6g journey record <id> --file <record.json>), as JSON:
{
  "goal": "why anybody starts it, and what is true when it's over",
  "people": [                            everyone in it, those who only wait or are told too (${RECORD_LIMITS.people} at most)
    { "id": "donor",                     a short name: it names their seat
      "who": "somebody giving for the first time",
      "wants": "to give one thing to a person they read about",     all a walker is told of the journey,
      "knows": "the site's address, and that they have a card",     so nothing the team knows besides;
                                                                   what they know of must be there when they begin
      "opens": "/",                      where they begin: a path on the app, or an address
      "as": "signed-out",                or a sign-in the harness makes (.a6g/harness.json auth.states)
      "device": "phone",                 or desktop
      "inbox": "http://localhost:8025",  optional: where their messages can be read on this machine, only theirs if
                                         the address can say so (Mailpit: /search?q=to:donor@example.com)
      "walks": true } ],                 false for somebody who only waits, or is only told
  "states": [                            every state it can be in (${RECORD_LIMITS.states} at most)
    { "id": "given", "kind": "end",      start, step, end, stop (refused, expired, cancelled) or failure (something is down)
      "what": "the gift is paid for and ordered",
      "cells": {                         one for every person
        "donor": { "sees": "…", "next": "what they can do now", "told": "how they come to know without looking" },
        "recipient": "not involved: they hear once it ships" },
      "noSpec": "optional: why no test can put the product in this state yet, and the test-infra task that will" } ],
  "varies": [                            what differs from one time to the next, and the ordinary values worth trying: not
                                         the usual one only (${RECORD_LIMITS.varies} at most, 2 to ${RECORD_LIMITS.values} values each)
    { "id": "how-many", "what": "how many of the thing are asked for", "values": ["one", "five", "more than the store has"] },
    { "id": "again", "what": "which time it is", "values": ["the first", "straight after one that stopped", "after one that worked"] } ],
                                         a value is what's different, never what should happen: whoever tries it works
                                         that out. One nobody can reach yet belongs here too: it's a test-infra task
  "needs": {
    "services": [{ "name": "payments", "down": "the id of the failure state people are in when it's down" }],
    "settings": [{ "name": "CHECKOUT_EMAIL", "without": "what happens when it isn't set" }] },
  "measure": { "what": "the number that says it does its job", "where": "where it's read" },
  "leaves": ["what it leaves out, on purpose"]
}
Each state without noSpec needs a passing test tagged @journey-<id> and @state-<state>. At most ${RECORD_LIMITS.states} states and ${RECORD_LIMITS.people}
people, and ${RECORD_LIMITS.text} characters in any one text: past that it's two journeys, or too much said.`;

const actor = (): string => (asOperator() ? OPERATOR : process.env.A6G_ROLE || "unknown");

interface Context {
  home: string;
  team: LoadedTeam;
  store: Store;
  who: string;
  seats: string[];
}
type Handler = (ctx: Context, positional: string[], options: Options) => Promise<number>;

const getJourney = async (store: Store, id: string | undefined): Promise<Task> => {
  if (!id) throw new Refused("which journey? Give its number (a6g journey status lists them)");
  const task = await store.tasks.get(id.replace(/^#/, ""));
  if (!task) throw new Refused(`no task ${id}`);
  if (task.kind !== "journey")
    throw new Refused(`#${task.id} isn't a journey (it's ${task.kind} work${task.parent ? `, under journey #${task.parent}` : ""})`);
  return task;
};
const marked = (task: Task): Task & { journey: JourneyWhole } => {
  if (!isWhole(task)) throw new Refused(`journey ${task.id} has no record yet: the planner writes one (a6g journey record ${task.id} --file …)`);
  return task;
};
const plannerOnly = (who: string, what: string): void => {
  if (who !== "planner" && who !== OPERATOR) throw new Refused(`${what} is the planner's; you're the ${who}`);
};
// The walker is never shown the record, or told there is one (lib/guard.ts holds it to the same).
const notWalker = (who: string): void => {
  if (who === WALKER) throw new Refused("a walker is told only who it is and what it wants: a6g walk start <journey> --as <person>");
};
const signInsOf = (home: string): string[] | undefined => {
  const { harness } = readHarness(home);
  return harness ? Object.keys(harness.auth?.states ?? {}) : undefined;
};

const record: Handler = async ({ home, store, who, seats }, [id], options) => {
  plannerOnly(who, "writing a journey's record");
  const task = await getJourney(store, id);
  const file = optionText(options["file"]);
  if (!file) throw new Refused(`give the record as a file: --file <record.json>\n\n${RECORD_HELP}`);
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(resolve(file), "utf8"));
  } catch (error) {
    throw new Refused(`couldn't read ${file} as JSON: ${(error as Error).message.split("\n")[0]}`);
  }
  const signIns = signInsOf(home);
  const read = recordFrom(input, signIns ? { signIns } : {});
  if ("problems" in read)
    throw new Refused(
      `the record has ${read.problems.length} problem${read.problems.length === 1 ? "" : "s"}:\n${read.problems.map((p) => `- ${p}`).join("\n")}`
    );
  const why = optionText(options["why"])?.trim();
  const all = await store.tasks.all();
  let changed: string[] = [];
  let reopened = false;
  const moved = await update(store.tasks, task.id, (t) => {
    const before = t.journey ?? newWhole(seats);
    changed = shapeChange(before.shape, read);
    if (changed.length && !why)
      throw new Refused(
        `journey ${t.id} was ready, and this changes who or what is in it: ${changed.slice(0, 6).join("; ")}. Say what changed about the journey (--why "…"): it's read again by everyone with a seat, and walked again`
      );
    const { shape: _shape, ...rest } = before;
    const at = nowIso();
    const next: JourneyWhole = changed.length
      ? { ...rest, edition: before.edition + 1, ...(why ? { why } : {}), since: at, savedAt: at, record: read, seats }
      : // Sharper words in a finished one ask nobody to look again, a role that joined since included.
        { ...before, savedAt: at, record: read, seats: t.status === "done" ? before.seats : seats };
    const saved = withEvent(
      { ...t, journey: settledShape(next) },
      who,
      changed.length ? `changed the journey (edition ${next.edition}): ${why}` : "wrote the journey's record"
    );
    // A finished journey that's now more than its panel passed is under way again: read, built, walked and closed anew.
    reopened = saved.status === "done" && (notReady(saved.journey as JourneyWhole) !== null || outdated(saved, all));
    return reopened ? move(saved, "proposed", "status", who, { all }, { why: "its record says more than its panel has passed" }) : saved;
  });
  if (reopened) console.info(`journey ${task.id} was done, and is open again: it closes once it's read, built and passed as it is now`);
  const whole = moved.journey as JourneyWhole;
  const missing = recordGaps(read);
  console.info(
    missing.length
      ? `journey ${task.id}: saved. ${missing.length} thing${missing.length === 1 ? " is" : "s are"} missing before anyone reads it:\n${missing.map((gap) => `- ${gap}`).join("\n")}`
      : `journey ${task.id}: complete, with ${read.people.length} people and ${read.states.length} states${whole.edition > 1 ? ` (edition ${whole.edition})` : ""}. ${notReady(whole) ?? "Its features can be claimed"}.`
  );
  return 0;
};

const read: Handler = async ({ store, who, seats }, [id], options) => {
  notWalker(who);
  if (!readersOf(seats).includes(who))
    throw new Refused(`reading a journey before it's built is for those with a seat on its panel (${readersOf(seats).join(", ")}); you're the ${who}`);
  const task = marked(await getJourney(store, id));
  const gaps = list(options["gap"])
    .map((gap) => gap.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const nothing = optionText(options["nothing"])?.trim();
  if (gaps.length === 0 && !nothing)
    throw new Refused(
      `say what's missing (--gap "<what, for whom, in which state>", once for each), or --nothing "<what you checked>".\nYou read it for ${PANEL[who]?.reads}.`
    );
  if (gaps.length && nothing) throw new Refused("either gaps or --nothing, not both");
  const short = [...gaps, ...(nothing ? [nothing] : [])].find((said) => said.length < 15);
  if (short) throw new Refused(`"${short}" says too little: what, for whom, and in which state`);
  if (!task.journey.record || recordGaps(task.journey.record).length)
    throw new Refused(`journey ${task.id}'s record isn't complete yet, so it isn't ready to read`);
  let added: JourneyGap[] = [];
  await update(store.tasks, task.id, (t) => {
    const whole = marked(t).journey;
    const at = nowIso();
    added = gaps.map((text, i): JourneyGap => ({ id: `g${whole.gaps.length + i + 1}`, role: who, text, edition: whole.edition, at, state: "open" }));
    const next: JourneyWhole = {
      ...whole,
      seats,
      gaps: [...whole.gaps, ...added],
      reads: [...whole.reads, { role: who, edition: whole.edition, at, ...(nothing ? { checked: nothing } : {}), gaps: added.map((gap) => gap.id) }],
    };
    return withEvent(
      { ...t, journey: settledShape(next) },
      who,
      added.length ? `read the journey: ${added.length} gap${added.length === 1 ? "" : "s"}` : "read the journey: nothing missing"
    );
  });
  console.info(
    added.length ? `journey ${task.id}: ${added.map((gap) => gap.id).join(", ")} for the planner to settle` : `journey ${task.id}: read, nothing missing`
  );
  return 0;
};

const settle: Handler = async ({ store, who, seats }, [id, gap, how], options) => {
  plannerOnly(who, "settling what a member added");
  const task = marked(await getJourney(store, id));
  if (how !== "taken" && how !== "left") throw new Refused(`a6g journey settle ${task.id} <gap> taken | left --why "…"`);
  const why = optionText(options["why"])?.trim();
  if (how === "left" && !why) throw new Refused('say why it\'s left out: --why "…"');
  const moved = await update(store.tasks, task.id, (t) => {
    const whole = marked(t).journey;
    const found = whole.gaps.find((g) => g.id === gap);
    if (!found)
      throw new Refused(
        `no gap ${gap ?? ""} (open: ${
          openGaps(whole)
            .map((g) => g.id)
            .join(", ") || "none"
        })`
      );
    if (how === "taken" && (whole.savedAt ?? "") <= found.at)
      throw new Refused(
        `the record hasn't changed since ${found.id} was added: put it in first (a6g journey record ${t.id} --file …), then settle it as taken`
      );
    const next: JourneyWhole = { ...whole, seats, gaps: whole.gaps.map((g) => (g.id === found.id ? { ...g, state: how, ...(why ? { why } : {}) } : g)) };
    return withEvent(
      { ...t, journey: settledShape(next) },
      who,
      `${how === "taken" ? "took" : "left"} ${found.id} (the ${found.role}'s)${why ? `: ${why}` : ""}`
    );
  });
  console.info(`journey ${task.id}: ${gap} ${how}. ${notReady(moved.journey as JourneyWhole) ?? "It's ready: its features can be claimed"}.`);
  return 0;
};

const contains = (home: string, ancestor: string, commit: string): boolean =>
  spawnSync("git", ["merge-base", "--is-ancestor", ancestor, commit], { cwd: home }).status === 0;

// The walk that stands behind a walker's verdict: its last as this person, that did something. A pass quotes a screen
// it came to; without one, nothing says it finished.
export function walkRefusal(
  walk: Walk | undefined,
  {
    verdict,
    saw,
    journey,
    person,
    since = "",
    last = "",
  }: {
    verdict: SeatVerdict;
    saw: string | undefined;
    journey: string;
    person: string;
    // When the journey became what it is now, and when this seat last gave its word: an older walk is of something else.
    since?: string | undefined;
    last?: string | undefined;
  }
): string | null {
  const again = `a6g walk start ${journey} --as ${person}, and use it`;
  if (!walk || walk.steps.length < 2) return `there's no walk of journey ${journey} as ${person} to stand behind this: ${again}`;
  if (walk.startedAt < since) return `walk ${walk.id} is from before this changed: ${again}`;
  if (verdict !== "pass") return null;
  if (walk.startedAt < last) return `walk ${walk.id} is from before your last word on it: ${again}`;
  if (!saw) return 'say how you knew you were done: --saw "<the words on the screen that told you>"';
  return sawWords(walk, saw) ? null : `"${saw}" wasn't on any screen walk ${walk.id} came to: quote the screen that told you it was done, as it said it`;
}

const verdict: Handler = async ({ home, team, store, who, seats }, [id, value], options) => {
  if (!seats.includes(who)) throw new Refused(`a journey is judged by its panel (${seats.join(", ")}); you're the ${who}`);
  const task = marked(await getJourney(store, id));
  if (!(SEAT_VERDICTS as readonly string[]).includes(value ?? ""))
    throw new Refused(`pass or issues: a6g journey verdict ${task.id} pass|issues --did "…"`);
  const as = optionText(options["as"]);
  if (who === WALKER && !as) throw new Refused("say who you walked as: --as <person>");
  if (who !== WALKER && as) throw new Refused("--as is a walker's: your seat is your role");
  const seat = seatName(who, as);
  const all = await store.tasks.all();
  const found = list(options["found"])
    .flatMap((v) => v.split(/[,\s#]+/))
    .filter(Boolean);
  const tried = list(options["tried"])
    .flatMap((v) => v.split(/[,\s]+/))
    .filter(Boolean);
  const did = optionText(options["did"])?.trim() ?? "";
  const saw = optionText(options["saw"])?.trim();
  const walk = as
    ? walksOf(home, task.id, as)
        .filter((w) => w.role === who)
        .at(-1)
    : undefined;
  if (as) {
    // A walker is told nothing of what's missing: only that it isn't its to judge yet.
    if (notReady(task.journey, seats) || !mergedUnder(task, all).length)
      throw new Refused("this can't be judged yet. That's nothing you can fix: stop here, and say so in your report");
    const last = task.journey.verdicts.filter((v) => v.seat === seat).at(-1)?.at;
    const refusal = walkRefusal(walk, { verdict: value as SeatVerdict, saw, journey: task.id, person: as, since: task.journey.since, last });
    if (refusal) throw new Refused(refusal);
  }
  // The commit they judged: a walk's own, a given one, or what the team's app runs now.
  const given = walk?.commit ?? optionText(options["sha"]) ?? "HEAD";
  const sha = spawnSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${given}^{commit}`], {
    cwd: home,
    encoding: "utf8",
  }).stdout?.trim();
  if (!sha) throw new Refused(`${given} isn't a commit in the team's checkout`);
  const branch = execFileSync("git", ["rev-parse", team.branch], { cwd: home, encoding: "utf8" }).trim();
  if (!contains(home, sha, branch)) throw new Refused(`${sha.slice(0, 9)} isn't on ${team.branch}: a journey is judged as it's merged`);
  // One that never merged (folded into another, or settled with what it waited on) has nothing to be seen, so it holds
  // nobody up. If its branch merges after all, it's another by its commit, and is looked at then (ops.ts closeMerged).
  const covers = mergedUnder(task, all)
    .filter((t) => contains(home, t.sha as string, sha) || landedAt(t, (own) => contains(home, own, branch)) === null)
    .map(mergeOf);
  if (as && covers.length < mergedUnder(task, all).length)
    throw new Refused(`what you walked has changed since: a6g walk start ${task.id} --as ${as}, and use it as it is now`);
  const refusal = verdictRefusal(task, all, { seat, verdict: value as SeatVerdict, did, found, covers, tried }, seats);
  if (refusal) throw new Refused(refusal);
  const moved = await update(store.tasks, task.id, (t) => {
    const whole = marked(t).journey;
    const round = whole.verdicts.filter((v) => v.seat === seat).length + 1;
    const said: JourneyVerdict = {
      seat,
      verdict: value as SeatVerdict,
      did,
      ...(saw ? { saw } : {}),
      ...(walk ? { walk: walk.id } : {}),
      found,
      ...(tried.length ? { tried } : {}),
      sha,
      covers,
      edition: whole.edition,
      round,
      at: nowIso(),
    };
    return withEvent(
      { ...t, journey: { ...whole, seats, verdicts: [...whole.verdicts, said].slice(-120) } },
      who,
      `${seat}: ${value} (round ${round})${found.length ? `, found ${found.map((n) => `#${n}`).join(", ")}` : ""}`,
      { sha }
    );
  });
  // A walker hears only that its word is kept.
  console.info(
    who === WALKER
      ? `kept: ${value} as ${as}. You're done; say in your report what you did and where you stumbled.`
      : `journey ${task.id}, ${seat}: ${value} at ${sha.slice(0, 9)}. ${standing(marked(moved), all, seats)}`
  );
  return 0;
};

const standing = (task: Task & { journey: JourneyWhole }, all: Task[], seats: string[]): string => {
  const stands = panelStands(task, all, seats);
  const next = seatsNext(stands);
  const fixing = stands.filter((s) => s.state === "issues");
  if (stands.every((s) => s.state === "passed")) return "Its whole panel has passed it.";
  return [
    `Panel: ${stands.filter((s) => s.state === "passed").length} of ${stands.length} passed.`,
    ...(next.length ? [`To sit: ${next.map((s) => s.seat).join(", ")}.`] : []),
    ...(fixing.length ? [`Waiting for fixes: ${fixing.map((s) => `${s.seat} (${s.why})`).join("; ")}.`] : []),
  ].join(" ");
};

// A journey in full, for show.
export function journeyText(task: Task & { journey: JourneyWhole }, all: Task[], seats: string[], proof: string | null, reader?: string): string {
  const whole = task.journey;
  const parts = [`Journey ${task.id}: ${task.title} (${task.status}${whole.edition > 1 ? `, edition ${whole.edition}: ${whole.why ?? ""}` : ""})`];
  if (!whole.record) return `${parts[0]}\nNo record yet: a6g journey help record shows its shape.`;
  parts.push(recordText(whole.record));
  const missing = recordGaps(whole.record);
  if (missing.length) parts.push(`Missing:\n${missing.map((gap) => `- ${gap}`).join("\n")}`);
  const merged = mergedUnder(task, all);
  if (merged.length) parts.push(`Merged for it:\n${merged.map((t) => `- #${t.id} ${t.title} (${t.kind}, ${(t.sha as string).slice(0, 9)})`).join("\n")}`);
  const reads = readersOf(seats).map((role) => {
    const mine = whole.reads.filter((r) => r.role === role && r.edition === whole.edition);
    return `- ${role}: ${mine.length ? mine.map((r) => (r.gaps.length ? `added ${r.gaps.join(", ")}` : `nothing missing (${r.checked ?? ""})`)).join("; ") : "hasn't read it"}`;
  });
  if (reads.length) parts.push(`Read by:\n${reads.join("\n")}`);
  if (whole.gaps.length)
    parts.push(`Added by them:\n${whole.gaps.map((g) => `- ${g.id} (${g.role}, ${g.state}${g.why ? `: ${g.why}` : ""}) ${g.text}`).join("\n")}`);
  parts.push(
    `Panel:\n${panelStands(task, all, seats)
      .map((s) => `- ${s.seat}: ${s.state}${s.round > 1 ? `, round ${s.round}` : ""}. ${s.why}${s.last ? `. Did: ${s.last.did}` : ""}`)
      .join("\n")}`
  );
  if (proof) parts.push(`Its tests: ${proof}`);
  if (reader && PANEL[reader]) {
    const seat = PANEL[reader];
    parts.push(notReady(whole, seats) ? `You read it for ${seat.reads}.` : `Your one question: ${seat.asks} You find out by this: ${seat.how}.`);
  }
  return parts.join("\n\n");
}

const show: Handler = async ({ home, team, store, who, seats }, [id], options) => {
  notWalker(who);
  const task = marked(await getJourney(store, id));
  if (options["json"] === true) {
    console.info(JSON.stringify(task.journey, null, 2));
    return 0;
  }
  const states = list(options["state"])
    .flatMap((v) => v.split(/[,\s]+/))
    .filter(Boolean);
  const person = optionText(options["as"]);
  if (states.length || person) {
    const { record } = task.journey;
    if (!record) throw new Refused(`journey ${task.id} has no record yet`);
    const strange = states.filter((s) => !record.states.some((known) => known.id === s));
    if (strange.length) throw new Refused(`no state ${strange.join(", ")} in its record (${record.states.map((s) => s.id).join(", ")})`);
    if (person && !record.people.some((p) => p.id === person))
      throw new Refused(`nobody called ${person} in its record (${record.people.map((p) => p.id).join(", ")})`);
    console.info(recordPart(record, { states, person }));
    return 0;
  }
  const all = await store.tasks.all();
  console.info(journeyText(task, all, seatsFor(task, seats), specsProofFor(home, team)(task, all), who === OPERATOR ? undefined : who));
  return 0;
};

const status: Handler = async ({ home, team, store, who, seats: today }, [id]) => {
  notWalker(who);
  const all = await store.tasks.all();
  const chosen = id ? [await getJourney(store, id)] : all.filter((t) => t.kind === "journey" && t.status !== "rejected");
  if (!chosen.length) console.info('no journeys yet: a6g task add "<what somebody gets done>" --kind journey');
  const specs = specsProofFor(home, team);
  for (const task of chosen) {
    const said = wholeLine(task, all);
    console.info(
      `#${task.id} ${task.status.padEnd(9)} ${task.title}\n     ${said ?? "from before journeys had records: it closes on its tests, until a feature is added to it"}`
    );
    if (!isWhole(task) || !task.journey.record) continue;
    const seats = seatsFor(task, today);
    if (!notReady(task.journey, seats)) {
      const proof = specs(task, all);
      if (proof) console.info(`     tests: ${proof}`);
      // Once a seat has sat, what it found is what holds the journey, though its work is no longer all merged.
      const sat = task.journey.verdicts.length > 0;
      if (mergedUnder(task, all).length && (sat || journeyDue(task, all) || task.status === "done")) console.info(`     ${standing(task, all, seats)}`);
      else console.info(`     ${statesToProve(task.journey.record).length} states to prove; its panel sits once its work is merged`);
    }
  }
  return 0;
};

// One command's lines of the usage, or all of it.
const helpOn = (command?: string): string => {
  const lines = USAGE.split("\n");
  const own = lines.flatMap((line, i) => (command && line.startsWith(`  ${command} `) ? [i] : []));
  const part = own.flatMap((i) => [
    lines[i] ?? "",
    ...lines.slice(
      i + 1,
      lines.findIndex((l, j) => j > i && !l.startsWith("      "))
    ),
  ]);
  return part.length ? `usage: a6g journey\n${part.join("\n")}` : USAGE;
};

const COMMANDS: Record<string, Handler> = { record, show, read, settle, verdict, status };

export async function journey(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["json", "help"], repeat: ["gap", "found", "tried", "state"] });
  const [command, ...rest] = positional;
  if (!command || command === "help" || options["help"]) {
    console.info(rest[0] === "record" ? RECORD_HELP : helpOn(rest[0]));
    return command || options["help"] ? 0 : 2;
  }
  const handler = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!handler) {
    console.error(`journey: no command ${command}\n${USAGE}`);
    return 2;
  }
  try {
    const { home, team, run } = teamSession();
    wholeTeam(team);
    const store = await openTeamStore(team, run, home);
    try {
      await inStep(store, team);
      return await handler({ home, team, store, who: actor(), seats: seatsOf(Object.keys(team.roles)) }, rest, options);
    } finally {
      await store.close();
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`journey: ${error.message}`);
    return 2;
  }
}

export function wholeTeam(team: Team): void {
  if (team.board.type !== "tasks") throw new Refused("this team's board is GitHub issues (team.json board), so it keeps no journey records");
  if (!team.journeys.whole)
    throw new Refused('this team\'s journeys don\'t keep records: the operator turns that on (team.json "journeys": { "whole": true })');
}
