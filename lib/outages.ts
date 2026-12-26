// Claude out of reach: its API down or overloaded, a login it refuses, or requests it turns away for a moment. Claude
// Code tries for a while by itself, then ends the turn with an error of its own, which its transcript keeps. A member
// that ends so did nothing wrong, and another one started at once ends the same way: two of them within ten minutes hold
// every start on that subscription. Then one start tries it, after five minutes, then ten, then twenty, until one gets an
// answer. What's held: <run>/outages.json, written by the dispatcher and the watchdog, and read by whatever starts a
// member (lib/steer.ts waitRefusal). A usage limit is no outage: what it turns away waits until it resets
// (lib/subscriptions.ts limitNow). An end that one of these holds isn't a try at the member's task (noTry), and every
// other one is, or a member would be started again without end. And a planner whose turns all fail, whatever the error, which leaves a team that
// looks idle and does nothing.
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fromPrompt, promptText } from "./attribution.ts";
import { roleOfAgent } from "./config.ts";
import type { Member } from "./members.ts";
import type { RegistryEntry } from "./paths.ts";
import { runner } from "./runner.ts";
import { accounts, limitNow, loginDirs, noteLimitHits } from "./subscriptions.ts";
import * as t3 from "./t3.ts";
import { signInAdvice } from "./tasks/stuck.ts";
import { type LimitHit, limitHitOf, transcriptDirsByAccount } from "./usage.ts";
import { localTime, readJson, writeJson } from "./util.ts";

const MIN = 60_000;
const DAY = 1440 * MIN;
// Two ends within this hold the subscription, for the first of these waits; each try that fails moves on to the next.
const WITHIN_MIN = 10;
const WAITS_MIN = [5, 10, 20];
// A start that tries it and has said nothing for this long doesn't keep another from trying.
const TRY_MIN = 10;
// How long it lasts before the operator hears.
const TOLD_MIN = 15;

// "limit" is the subscription's own, or a model's; "other", the request's own fault. The rest are outages.
type Kind = "down" | "busy" | "login" | "limit" | "other";
// What Claude Code calls the errors it ends a turn on (`error` on the line it writes itself). It calls a usage limit
// "rate_limit" too, which its other fields and words tell apart (lib/usage.ts limitHitOf).
export const ERRORS: Record<string, Kind> = {
  server_error: "down",
  overloaded: "down",
  rate_limit: "busy",
  authentication_failed: "login",
  oauth_org_not_allowed: "login",
};

// A session of the team's, as its transcript has it: whose, what it was opened for, when Claude last answered in it, and
// the error it ended on, if its last word is one.
interface End {
  at: string;
  kind: Kind;
  why: string;
  limit?: LimitHit;
}
export interface Talk {
  account: string;
  role: string | null;
  task: string | null;
  began: string;
  answered: string | null;
  failed: End | null;
  // When its last word was, and how its latest turns ended, the oldest first: on an error, or not (null).
  spoke: string;
  turns: (End | null)[];
}
type Line = Parameters<typeof limitHitOf>[0] & { isSidechain?: boolean; isApiErrorMessage?: boolean };
// Enough of a transcript's start to hold what opened it, and of its end to hold its last word, whatever tool results come
// before that. They can be hundreds of megabytes, and these are read every minute.
const PIECE = 512 * 1024;
function linesAt(path: string, from: number): Line[] {
  const fd = openSync(path, "r");
  try {
    const piece = Buffer.alloc(PIECE);
    const text = piece.subarray(0, readSync(fd, piece, 0, PIECE, from)).toString("utf8");
    return text.split("\n").flatMap((raw) => {
      try {
        return raw ? [JSON.parse(raw) as Line] : [];
      } catch {
        // The first or the last of a piece is cut half way.
        return [];
      }
    });
  } finally {
    closeSync(fd);
  }
}

function talkIn(path: string, size: number, account: string, ours: (cwd: string) => boolean): Talk | null {
  const head = linesAt(path, 0);
  const cwd = head.find((line) => line.cwd)?.cwd;
  if (cwd && !ours(cwd)) return null;
  const agent = head.find((line) => line.type === "agent-setting")?.agentSetting;
  const role = agent ? roleOfAgent(agent) : null;
  const opened = head.find((line) => line.type === "user" && !line.isMeta && promptText(line.message?.content) !== null);
  const began = head.find((line) => line.timestamp)?.timestamp;
  if (!began) return null;
  const said = linesAt(path, Math.max(0, size - PIECE)).filter(
    (line) => (line.type === "assistant" || line.type === "user") && !line.isSidechain && !line.isMeta && line.timestamp
  );
  const endOf = (line: Line): End | null => {
    if (!line.isApiErrorMessage) return null;
    const limit = limitHitOf(line, "");
    const [at, why] = [line.timestamp ?? "", wordsOf(line.message?.content)];
    return limit ? { at, kind: "limit", why, limit } : { at, kind: ERRORS[line.error ?? ""] ?? "other", why };
  };
  // A turn is what Claude says after a message, however many lines that takes: its last one is how it ended.
  const turns: (End | null)[] = [];
  let opens = true;
  for (const line of said)
    if (line.type === "user") opens ||= promptText(line.message?.content) !== null;
    else {
      if (!opens) turns.pop();
      turns.push(endOf(line));
      opens = false;
    }
  const last = said.at(-1);
  const answer = said.findLast((line) => line.type === "assistant" && line.message?.model && !line.message.model.startsWith("<"));
  return {
    account,
    role,
    task: opened ? fromPrompt(promptText(opened.message?.content) ?? "", role).task : null,
    began,
    answered: answer?.timestamp ?? null,
    failed: last ? endOf(last) : null,
    spoke: last?.timestamp ?? began,
    turns,
  };
}
const wordsOf = (content: unknown): string => {
  const text = (promptText(content) ?? "").split("\n")[0]?.trim() ?? "";
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
};

// The team's sessions that something was written in since `since`, on every login this machine has.
export function talksSince({ home }: Pick<RegistryEntry, "home">, since: number): Talk[] {
  const worktrees = runner.worktrees(home);
  const ours = (cwd: string): boolean => cwd === home || cwd.startsWith(`${home}/`) || cwd.startsWith(`${worktrees}/`);
  return Object.entries(transcriptDirsByAccount(home, worktrees, loginDirs())).flatMap(([account, dirs]) =>
    dirs.flatMap((dir) => {
      try {
        return readdirSync(dir)
          .filter((name) => name.endsWith(".jsonl"))
          .flatMap((name) => {
            const { mtimeMs, size } = statSync(join(dir, name));
            const talk = mtimeMs >= since ? talkIn(join(dir, name), size, account, ours) : null;
            return talk ? [talk] : [];
          });
      } catch {
        return [];
      }
    })
  );
}

// The error of Claude's own that a member ended on, in its words, when that was no try at its task: something holds what
// would end the same way, an outage or a limit noted on the subscription it ran on (noteOutages). Null for every other
// end: with nothing to hold the next one, only its tries stop them. Its session is its role's, for its task, that began
// nearest to when it was started. `model`: what its role runs on now, for a member whose own wasn't kept.
export function noTry(member: Pick<Member, "role" | "task" | "at" | "model">, talks: Talk[], run: string, model: string | null): string | null {
  const from = Date.parse(member.at);
  const apart = (talk: Talk): number => Math.abs(Date.parse(talk.began) - from);
  const [its] = talks
    // (T3 Code says it has started one a moment after its session began.)
    .filter((talk) => talk.role === member.role && talk.task === member.task && Date.parse(talk.began) > from - MIN)
    .sort((a, b) => apart(a) - apart(b));
  if (!its?.failed) return null;
  const { kind, at, why } = its.failed;
  if (kind === "limit") return limitNow(its.account, member.model ?? model) ? why : null;
  const { on, over } = read(run);
  const [now, last] = [on[its.account], over[its.account]];
  return kind !== "other" && ((now && at >= now.since) || (last && at >= last.since && at <= last.at)) ? why : null;
}

// --- The hold ---------------------------------------------------------------------------------------------------------

interface Outage {
  kind: Exclude<Kind, "limit" | "other">;
  // Claude's words, the latest; the first end that made it, and the latest.
  why: string;
  since: string;
  last: string;
  // Nothing starts before this; after it, one start at a time tries.
  until: string;
  waitMin: number;
}
interface Kept {
  team: string;
  // By subscription, as this machine names it.
  on: Record<string, Outage>;
  // The last one of each that's over: from when to when. What ended before that says nothing of now.
  over: Record<string, { since: string; at: string }>;
}
const file = (run: string): string => join(run, "outages.json");
const read = (run: string): Kept => {
  const none = { team: "", on: {}, over: {} };
  try {
    return readJson<Kept>(file(run), none);
  } catch {
    return none;
  }
};

// Reads how the team's sessions went, and holds or frees each subscription by it. Resolves to the limits it noted, in
// words for the log.
export function noteOutages(
  entry: Pick<RegistryEntry, "name" | "home" | "run">,
  talks = talksSince(entry, Date.now() - WITHIN_MIN * MIN),
  now = Date.now()
): string[] {
  const hits = talks.flatMap(({ account, failed }) => (failed?.limit && account ? [{ ...failed.limit, account }] : []));
  const kept = read(entry.run);
  const next: Kept = { ...structuredClone(kept), team: entry.name };
  const after = (min: number): string => new Date(now + min * MIN).toISOString();
  for (const account of new Set([...talks.map((talk) => talk.account), ...Object.keys(kept.on)])) {
    const mine = talks.filter((talk) => talk.account === account);
    const ends = mine
      .flatMap(({ failed }) =>
        failed && failed.kind !== "limit" && failed.kind !== "other" ? [{ at: failed.at, kind: failed.kind, why: failed.why }] : []
      )
      .sort((a, b) => a.at.localeCompare(b.at));
    const was = kept.on[account];
    if (!was) {
      const since = [after(-WITHIN_MIN), kept.over[account]?.at ?? ""].sort().at(-1) as string;
      const lately = ends.filter(({ at }) => at > since);
      const [first, last] = [lately[0], lately.at(-1)];
      if (first && last && lately.length > 1)
        next.on[account] = { ...last, since: first.at, last: last.at, until: after(WAITS_MIN[0] as number), waitMin: WAITS_MIN[0] as number };
      continue;
    }
    const last = ends.findLast(({ at }) => at > was.last);
    if (last) {
      // One that ended before the wait was over was at work already: only a try moves it on.
      const waitMin = last.at < was.until ? was.waitMin : (WAITS_MIN.find((min) => min > was.waitMin) ?? was.waitMin);
      next.on[account] = { ...was, kind: last.kind, why: last.why, last: last.at, waitMin, until: last.at < was.until ? was.until : after(waitMin) };
      continue;
    }
    if (now < Date.parse(was.until) || !mine.some(({ answered }) => answered !== null && answered > was.last)) continue;
    delete next.on[account];
    next.over[account] = { since: was.since, at: new Date(now).toISOString() };
  }
  if (JSON.stringify(next) !== JSON.stringify(kept) && (Object.keys(next.on).length || Object.keys(kept.on).length)) writeJson(file(entry.run), next);
  return noteLimitHits(hits, new Date(now));
}

const clock = (at: string): string => localTime(new Date(at)).slice(11, 16);
const SAYS: Record<Outage["kind"], string> = {
  down: "Claude can't be reached on",
  busy: "Claude turns requests away on",
  login: "Claude refuses the login of",
};
const describe = (name: string, { kind, why, since }: Outage): string => `${SAYS[kind]} ${name} since ${clock(since)} ("${why.replace(/[.\s]+$/, "")}")`;

// The subscription a role's members start on, by the name its transcripts are read under: with none chosen for it, this
// machine's own login.
export const accountOf = (role: string, roles: Record<string, string | null> | undefined): string => {
  const own = join(homedir(), ".claude");
  return roles?.[role] ?? Object.entries(loginDirs()).find(([, dir]) => dir === own)?.[0] ?? "";
};

// Whether the subscription a role runs on is held for an outage.
export const outageOf = (run: string, role: string, roles: Record<string, string | null> | undefined): boolean =>
  Object.hasOwn(read(run).on, accountOf(role, roles));

// Why no member of a role can start now for an outage of its subscription, or null. `roles`: the subscription each of the
// team's roles runs on (lib/steer.ts). Once its wait is over, the first start is let through, and the rest wait to see
// how it goes.
export function outageRefusal(run: string, role: string, roles: Record<string, string | null> | undefined, now = Date.now()): string | null {
  const { on, team } = read(run);
  if (!Object.keys(on).length) return null;
  const name = accountOf(role, roles);
  const outage = on[name];
  if (!outage) return null;
  if (now < Date.parse(outage.until)) return `${describe(name, outage)}, and one start tries it again at ${clock(outage.until)}`;
  const same = Object.keys(roles ?? { [role]: null }).filter((x) => accountOf(x, roles) === name);
  const from = new Date(Math.max(Date.parse(outage.until), now - TRY_MIN * MIN)).toISOString();
  const trying = t3.startedSince(
    same.map((x) => `a6g-${team}-${x}`),
    from
  );
  return trying ? `${describe(name, outage)}, and one that started since is finding out whether it answers again` : null;
}

// The outages held now, a line each, for whoever looks at the team; and by role, for the web app.
export const outageWords = (run: string): string[] =>
  Object.entries(read(run).on).map(
    ([name, outage]) => `${describe(name, outage)}: nothing starts on it but one member at a time, from ${clock(outage.until)}`
  );
export const outageWaits = (run: string, roles: Record<string, string | null> | undefined): Record<string, { why: string; until: string | null }> =>
  Object.fromEntries(
    Object.keys(roles ?? {}).flatMap((role) => {
      const name = accountOf(role, roles);
      const outage = read(run).on[name];
      return outage ? [[role, { why: describe(name, outage), until: outage.until }]] : [];
    })
  );

// The login that ended, as whoever says what to do about it names it (lib/tasks/stuck.ts signInAdvice): a subscription of
// this machine's list, or null for its own login.
const loginOf = (name: string): string | null => (accounts().some((a) => a.name === name && !a.route) ? name : null);
// The same for the outage a role is held for; nothing for one that isn't a login's.
export function endedLogin(run: string, role: string, roles: Record<string, string | null> | undefined): { signIn?: string | null } {
  const name = accountOf(role, roles);
  return read(run).on[name]?.kind === "login" ? { signIn: loginOf(name) } : {};
}

// What the operator is told, once each by its key: an outage that has lasted, and the end of one that did.
export function outageNews(run: string, now = Date.now()): { key: string; text: string }[] {
  const { on, over } = read(run);
  const lasted = (since: string, until: number): boolean => until - Date.parse(since) >= TOLD_MIN * MIN;
  const keyOf = (name: string, since: string): string => `${name}-${since.replace(/\D/g, "")}`;
  return [
    ...Object.entries(on)
      .filter(([, { since }]) => lasted(since, now))
      .map(([name, outage]) => {
        const todo =
          outage.kind === "login" ? signInAdvice(loginOf(name)) : "There's nothing to do in the team: it goes on by itself once Claude answers.";
        return {
          key: `outage-${keyOf(name, outage.since)}`,
          text: `${describe(name, outage)}, so the team starts nobody on it but one member at a time, to see whether it answers again. A member that ended on this isn't counted against its task. ${todo}`,
        };
      }),
    ...Object.entries(over)
      .filter(([, { since, at }]) => lasted(since, Date.parse(at)) && now - Date.parse(at) < DAY)
      .map(([name, { since, at }]) => ({
        key: `outage-over-${keyOf(name, since)}`,
        text: `Claude answers on ${name} again (it didn't from ${clock(since)} to ${clock(at)}): the team starts members on it as before.`,
      })),
  ];
}

// --- The planner ------------------------------------------------------------------------------------------------------

const IN_A_ROW = 3;
const FOR_MIN = 30;
// Whether the planner's turns fail, by T3 Code's word for them and by its transcript's, since T3 Code may call a turn
// that ended on Claude's error done. Three in a row, or half an hour of them: since when, how many, and the error's words
// where there are any. "well" when its latest went through; null when neither can be said yet.
export function plannerTurns(
  runs: { at: string; status: string }[],
  talks: Talk[],
  now = Date.now()
): { since: string; times: number; why: string } | "well" | null {
  // One a person stopped, or that's still under way, says neither.
  const byT3 = runs.flatMap(({ at, status }): (End | null)[] =>
    status === "failed" ? [{ at, kind: "other", why: "" }] : status === "completed" ? [null] : []
  );
  const talk = talks.filter(({ role }) => role === "planner").sort((a, b) => b.spoke.localeCompare(a.spoke))[0];
  const inARow = (ends: (End | null)[]): End[] => ends.slice(ends.findLastIndex((end) => end === null) + 1) as End[];
  const said = inARow(talk?.turns ?? []);
  const [failed] = [inARow(byT3), said].sort((a, b) => b.length - a.length);
  const first = failed?.[0];
  if (!failed || !first) return byT3.length || talk?.turns.length ? "well" : null;
  const lasts = failed.length > 1 && now - Date.parse(first.at) >= FOR_MIN * MIN;
  return failed.length >= IN_A_ROW || lasts ? { since: first.at, times: failed.length, why: said.at(-1)?.why ?? "" } : null;
}
