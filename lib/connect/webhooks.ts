// Webhooks out: each event (happened.ts) sent to the operator's address as Standard Webhooks sign them, so any of its
// libraries can check one. What can't be delivered waits on this machine and is tried again, later each time, for about
// three days; the id stays the same, so a receiver that got it twice can tell.
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { leaseCopy } from "../lead.ts";
import { isThisMachine, sameMachine } from "../machine.ts";
import { readJson, writeJson } from "../util.ts";
import { listOf, readKeyOf, type Settings, settingOf, workOf } from "./connections.ts";
import { releases } from "../release/record.ts";
import { type Happened, happened, releaseTags, type Tag, turnsOf } from "./happened.ts";
import { AGENT, call, retryAfter } from "./http.ts";
import type { Run } from "./run.ts";
import { signedHeaders } from "./signatures.ts";

const MIN = 60_000;
// Before each try after the first (Standard Webhooks' own schedule).
export const WAITS_MS = [5_000, 5 * MIN, 30 * MIN, 120 * MIN, 300 * MIN, 600 * MIN, 840 * MIN, 1200 * MIN, 1440 * MIN];
// How far back each look goes over again: another machine's clock may be behind this one's, and what was sent already is
// known by its id.
const OVERLAP_MS = 86_400_000;
const MOST = 100;

interface Waiting {
  id: string;
  type: string;
  // Its place among those made so far: two at the same moment go in the order they happened.
  n: number;
  body: string;
  tries: number;
  next: number;
}
interface Seen {
  since: string;
  n: number;
  sent: Record<string, string>;
  tags: string[] | null;
  // The turns of releases that were told of, by their marks (happened.ts); absent until the first look.
  turns?: string[];
  // When this machine took the lead from another, for the events it sends to start from.
  led?: string;
  dropped?: { id: string; type: string; at: string; why: string }[];
  // Why the last try failed, while something still waits to be tried again.
  problem?: string | null;
}

const dirOf = (team: string): string => workOf(team, "webhooks", "waiting");
const stateFile = (team: string): string => join(workOf(team, "webhooks"), "state.json");
export const messageOf = (event: Happened): string => JSON.stringify({ type: event.type, timestamp: event.at, data: event.data });

// One try: null when it was taken, otherwise what went wrong, and when to try again (null: never).
export async function deliver(
  url: string,
  secret: string,
  one: Waiting,
  now = Date.now()
): Promise<{ why: string; again: number | null; gone?: true } | null> {
  const answer = await call(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": AGENT, ...signedHeaders(secret, one.id, one.body, now) },
    body: one.body,
  });
  if (answer.ok) return null;
  if (answer.status === 410) return { why: `${answer.problem}, gone`, again: null, gone: true };
  const wait = WAITS_MS[one.tries];
  if (wait === undefined) return { why: answer.problem, again: null };
  // Up to a tenth more, so what failed together isn't all tried again at once.
  return { why: answer.problem, again: now + Math.max(retryAfter(answer, now) ?? 0, wait * (1 + Math.random() / 10)) };
}

// When this machine took the lead from another, or null: what happened before is the other's to have sent, and sending it
// again from here would be weeks of old news on a machine that has stood by for weeks.
function tookOver({ dir, team }: Pick<Run, "dir" | "team">): string | null {
  const lease = leaseCopy(dir)?.lease;
  return lease && !lease.ended && isThisMachine(lease.machine, team) && lease.from !== null && !sameMachine(lease.from, lease.machine, team)
    ? lease.since
    : null;
}

export async function runWebhooks(run: Run, settings: Settings): Promise<void> {
  const url = settingOf(settings, "url") ?? "";
  const secret = readKeyOf(run.team, "webhooks");
  if (!secret) throw new Error("its secret isn't in the machine's secret store any more: connect it again");
  const only = listOf(settings, "only");
  const led = tookOver(run);
  const start = led !== null && led > settings.connectedAt ? led : settings.connectedAt;
  const from = new Date(run.now - OVERLAP_MS).toISOString();
  const since = from > start ? from : start;
  // The first look of a machine that was connected long before, and only now leads the team, is no further back than any.
  const state = readJson<Seen>(stateFile(run.team), { since, n: 0, sent: {}, tags: null });
  // The versions tagged while another machine led, it told of too.
  if (led !== null && state.led !== led) Object.assign(state, { led, tags: null });
  if (state.since < start) state.since = start;
  const at = new Date(run.now).toISOString();
  const tags: Tag[] = releaseTags(run.home, run.branch);
  // The tags there were when it was connected are old news.
  const fresh = state.tags ? tags.filter((tag) => !state.tags?.includes(`${tag.name} ${tag.commit}`)) : [];
  const { turns: told } = state;
  const turns = turnsOf(releases(run.home));
  const taken = turns.filter((turn) => (told ? !told.includes(turn.mark) : turn.at > state.since));
  const work = { tasks: await run.tasks(), controls: await run.controls(), cycles: await run.cycles() };
  const events = happened(run.team, work, state.since, { fresh, at }, taken);
  for (const event of events) {
    if (event.at < start || state.sent[event.id] || (only.length && !only.includes(event.type))) continue;
    writeJson(join(dirOf(run.team), `${event.id}.json`), {
      id: event.id,
      type: event.type,
      n: ++state.n,
      body: messageOf(event),
      tries: 0,
      next: 0,
    } satisfies Waiting);
    state.sent[event.id] = event.at;
  }
  state.since = since;
  state.sent = Object.fromEntries(Object.entries(state.sent).filter(([, when]) => when >= state.since));
  if (tags.length || !state.tags) state.tags = tags.map((tag) => `${tag.name} ${tag.commit}`);
  if (turns.length || !told) state.turns = turns.map((turn) => turn.mark);
  writeJson(stateFile(run.team), state);

  let problem: string | null = null;
  let tried = 0;
  const waiting = readdirSync(dirOf(run.team))
    .filter((name) => name.endsWith(".json"))
    .map((name) => ({ path: join(dirOf(run.team), name), one: readJson<Waiting>(join(dirOf(run.team), name)) }))
    .flatMap(({ path, one }) => (one ? [{ path, one }] : []))
    .sort((a, b) => a.one.next - b.one.next || a.one.n - b.one.n);
  for (const { path, one } of waiting) {
    if (one.next > run.now || tried >= MOST) continue;
    tried++;
    const failed = await deliver(url, secret, one, Date.now());
    if (!failed) {
      rmSync(path, { force: true });
      continue;
    }
    problem = failed.why;
    // Gone: the receiver says it wants no more, so nothing more goes until it's connected again.
    if (failed.gone) {
      for (const each of waiting) rmSync(each.path, { force: true });
      run.log(`webhooks: ${failed.why}: nothing more is sent until you connect it again`);
      run.stop("webhooks");
      throw new Error(`${failed.why}: turned off`);
    }
    if (failed.again === null) {
      rmSync(path, { force: true });
      state.dropped = [...(state.dropped ?? []), { id: one.id, type: one.type, at, why: failed.why }].slice(-50);
      writeJson(stateFile(run.team), state);
      run.log(`webhooks: gave up on ${one.type} ${one.id} after ${one.tries + 1} tries: ${failed.why}`);
    } else writeJson(path, { ...one, tries: one.tries + 1, next: failed.again });
    // An address that's down is down for the rest too: they go once it answers.
    break;
  }
  const left = waiting.some(({ one }) => one.tries > 0 && one.next > run.now);
  problem ??= left ? (state.problem ?? null) : null;
  if (problem !== (state.problem ?? null)) writeJson(stateFile(run.team), { ...state, problem });
  if (problem) throw new Error(problem);
}
