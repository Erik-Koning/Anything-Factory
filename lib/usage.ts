// What a team used and what it cost, day by day: read from the Claude transcripts of its checkout and the worktrees made
// from it (as a6g metrics reads them), only what each transcript added since the last read. Each request counts once,
// for its role (the transcript's agent), its model, and what it was for (lib/attribution.ts): a task (from the branch
// it ran on, a6g/b142-… is #142, or else from what its turn was about) or, with none, a reason; priced at the
// API-equivalent rate (prices.ts). Each row also keeps the sessions it came from (the members, each a thread) and what
// it cost hour by hour, which the check for spending that goes nowhere reads (lib/loops.ts).
//
// Each machine keeps its own totals and where it stopped in each transcript in one file of the run folder
// (usage.json, written whole, so the two never disagree), and publishes its totals to the team's store, a document per
// day and machine, replaced each time: publishing again never counts twice. Budgets and the web app add every
// machine's (tasks/spend.ts).
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { commandsMove, type Context, fromPrompt, promptText, type Reason, toolTask } from "./attribution.ts";
import { roleOfAgent } from "./config.ts";
import { formerNames, machineId } from "./machine.ts";
import { familyOf } from "./models.ts";
import { type CostParts, costParts, modelKey, type Tokens } from "./prices.ts";
import { ticketOf } from "./tasks/model.ts";
import { dayOf, OWN_LOGIN, round, type SubscriptionThere, type UsageDay, type UsageRow } from "./tasks/spend.ts";
import { readJson, writeFileAtomic } from "./util.ts";

export interface Cursor {
  // Bytes read: every complete line before this offset has been counted.
  at: number;
  role: string | null;
  // What the transcript's turn in progress is for (lib/attribution.ts), as read so far; missing in cursors from before.
  task?: string | null;
  reason?: Reason | null;
  // The newest message ids counted: a request streams several lines under one id, and they can straddle two reads.
  seen: string[];
}
interface State {
  // How its rows were counted: missing, before requests were each given a task or a reason (ATTRIBUTED).
  version?: number;
  cursors: Record<string, Cursor>;
  days: Record<string, UsageRow[]>;
}
// Rows counted since 0.8.35 say what each request was for. A machine's totals from before are counted again from the
// transcripts once, for the days Claude Code still keeps them all (RECOUNT_DAYS: it deletes a transcript a month after
// its last line); older days keep the rows they had.
const ATTRIBUTED = 2;
const RECOUNT_DAYS = 27;
// The sessions a row names, at most, each by the start of its id: enough to count the members, never a list to read.
const SESSIONS = 40;

interface Line {
  type?: string;
  isMeta?: boolean;
  agentSetting?: string;
  timestamp?: string;
  gitBranch?: string;
  cwd?: string;
  // Claude Code's own line when a request was turned away at a usage limit: error "rate_limit", apiError
  // "usage_limit_reached", the limit's reset in epoch seconds, and words that name the model's own limit when it's
  // one ("You've hit your Fable limit · resets 11am").
  error?: string;
  apiError?: string;
  quotaLimits?: { status?: string; resetsAt?: number };
  message?: {
    id?: string;
    model?: string;
    content?: unknown;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
      speed?: string;
    };
  };
}

const stateFile = (run: string): string => join(run, "usage.json");
// How Claude Code names a folder's transcripts: every character that isn't a letter or a digit becomes "-".
export const encodePath = (path: string): string => path.replace(/[^a-zA-Z0-9]/g, "-");
const encode = encodePath;

// The transcript folders of a checkout and its worktrees, removed ones included (their transcripts stay). The names
// can't tell a worktree of "app" from one of "app-admin": collectUsage keeps only lines that ran in the team's own.
export function transcriptDirs(home: string, worktrees: string, projects = join(homedir(), ".claude", "projects")): string[] {
  if (!existsSync(projects)) return [];
  const prefix = `${encode(worktrees)}-`;
  return readdirSync(projects)
    .filter((name) => name === encode(home) || name.startsWith(prefix))
    .map((name) => join(projects, name));
}

// The same, in each subscription's Claude Code config folder (lib/subscriptions.ts configDirOf), by its name: a team's
// agents write their transcripts under the login they run on.
export function transcriptDirsByAccount(home: string, worktrees: string, configDirs: Record<string, string>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(configDirs).map(([name, dir]) => [name, transcriptDirs(home, worktrees, join(dir, "projects"))]));
}

// One request read from a transcript: when, by which agent (null outside the factory's agents), on which model, branch
// and folder, its tokens, and its API-equivalent cost, in all and by part (null for a model with no price).
export interface Request {
  at: Date;
  role: string | null;
  model: string;
  branch: string | null;
  cwd: string | null;
  tokens: Tokens;
  cost: number | null;
  parts: CostParts | null;
  // The session it was part of: its transcript's name.
  session: string;
  // What its turn was about when its branch says nothing, or the reason it was made (lib/attribution.ts).
  about: string | null;
  reason: Reason | null;
}

// A request Claude turned away at a usage limit, as its transcript says: when, the family whose own limit it was
// ("fable" for "your Fable limit"; null for the limit across all models), and when that resets (null when it doesn't
// say).
export interface LimitHit {
  at: Date;
  family: string | null;
  resetsAt: Date | null;
  session: string;
}

// The words of a line Claude Code made up, and the family they name: "You've hit your Fable limit" names fable;
// "You've hit your limit" none.
const said = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((part) =>
            part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""
          )
          .join(" ")
      : "";
export function limitHitOf(line: Line, session: string): LimitHit | null {
  if (line.type !== "assistant" || (line.error !== "rate_limit" && line.apiError !== "usage_limit_reached")) return null;
  const at = new Date(line.timestamp ?? "");
  if (Number.isNaN(at.getTime())) return null;
  const words = said(line.message?.content);
  const named = /hit your (\w+) limit/i.exec(words)?.[1] ?? null;
  const family = named ? familyOf(named) : null;
  // Claude turns requests away for a moment too, when it's busy: that's no limit of the subscription's.
  const used =
    line.apiError === "usage_limit_reached" || line.quotaLimits?.status === "rejected" || /(hit|reached) your .*limit|limit reached/i.test(words);
  if (!used) return null;
  const reset = line.quotaLimits?.resetsAt;
  return { at, family, resetsAt: typeof reset === "number" && reset > 0 ? new Date(reset * 1000) : null, session };
}

// Reads what each transcript in `dirs` added since `cursors` were last moved on (they are, in place), and hands each new
// request to `visit` once. Resolves to whether any came. `limited`: hears each request Claude turned away at a usage
// limit, once, as it's read.
export function readRequests(
  dirs: string[],
  cursors: Record<string, Cursor>,
  visit: (request: Request) => void,
  limited?: (hit: LimitHit) => void
): boolean {
  let any = false;
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      const cursor = cursors[path] ?? { at: 0, role: null, seen: [] };
      const seen = new Set(cursor.seen);
      const session = name.slice(0, -".jsonl".length);
      // Only complete lines, a chunk at a time: a line still being written is read next time.
      for (const { text, next } of wholeLines(path, cursor.at)) {
        for (const raw of text.split("\n")) {
          // Only a request, the agent a transcript runs as, or the message that opens a turn says anything here: the rest
          // (a tool's result above all, often a whole file) isn't parsed at all.
          const opens = raw.includes('"type":"user"') && !raw.includes('"tool_result"');
          if (!raw || (!opens && !raw.includes('"assistant"') && !raw.includes('"agent-setting"'))) continue;
          let line: Line;
          try {
            line = JSON.parse(raw) as Line;
          } catch {
            continue;
          }
          if (line.type === "agent-setting") cursor.role = roleOfAgent(line.agentSetting) ?? cursor.role;
          if (line.type === "user") {
            const text = line.isMeta ? null : promptText(line.message?.content);
            if (text) Object.assign(cursor, fromPrompt(text, cursor.role));
            continue;
          }
          const message = line.message;
          // The task a call turns to is the one the requests from here are for, for the roles whose commands say so.
          if (line.type === "assistant") {
            const turned = toolTask(message?.content);
            const context: Context = { task: cursor.task ?? null, reason: cursor.reason ?? null };
            if (turned && commandsMove(cursor.role, context)) cursor.task = turned;
          }
          if (line.type !== "assistant" || !message?.id || seen.has(message.id)) continue;
          seen.add(message.id);
          cursor.seen = [...cursor.seen, message.id].slice(-50);
          // A line Claude Code made up itself: no request to count, but one turned away at a limit is worth knowing at
          // once (lib/subscriptions.ts noteLimitHits).
          if (!message.model || message.model.startsWith("<")) {
            const hit = limited ? limitHitOf(line, session) : null;
            if (hit) limited?.(hit);
            continue;
          }
          const at = new Date(line.timestamp ?? "");
          if (Number.isNaN(at.getTime())) continue;
          const usage = message.usage ?? {};
          const tokens: Tokens = {
            input: usage.input_tokens ?? 0,
            output: usage.output_tokens ?? 0,
            cacheRead: usage.cache_read_input_tokens ?? 0,
            cacheWrite5m: usage.cache_creation ? (usage.cache_creation.ephemeral_5m_input_tokens ?? 0) : (usage.cache_creation_input_tokens ?? 0),
            cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
            fast: usage.speed === "fast",
          };
          const model = modelKey(message.model);
          const parts = costParts(model, tokens);
          visit({
            at,
            role: cursor.role,
            model,
            branch: line.gitBranch ?? null,
            cwd: line.cwd ?? null,
            tokens,
            cost: parts ? parts.input + parts.output + parts.cacheRead + parts.cacheWrite : null,
            parts,
            session,
            about: cursor.task ?? null,
            reason: cursor.task ? null : (cursor.reason ?? null),
          });
          any = true;
        }
        cursor.at = next;
        cursors[path] = cursor;
      }
    }
  }
  return any;
}

// Reads what the transcripts added since the last call, adds it to the run folder's totals, and resolves to the days
// that changed (this machine's, whole), for the store. Only the factory's agents count, and only lines that ran in the
// checkout or one of its worktrees (a line that says where it ran). With `dirs` by subscription, each row records the
// subscription its transcripts are under. Totals counted before requests said what they were for are counted again
// once, for the days whose transcripts are all still kept (ATTRIBUTED).
export function collectUsage(opts: {
  run: string;
  team: string;
  machine: string;
  dirs: string[] | Record<string, string[]>;
  home?: string;
  worktrees?: string;
  now?: Date;
  // Hears each request Claude turned away at a usage limit, with the subscription whose transcripts said so: any
  // session's, this team's or not, since a limit is the subscription's.
  limited?: (account: string | undefined, hit: LimitHit) => void;
}): UsageDay[] {
  const now = opts.now ?? new Date();
  const read = readJson<State>(stateFile(opts.run), { version: ATTRIBUTED, cursors: {}, days: {} });
  // From before: every transcript is read again from its start, and the days it can count whole replace the old rows.
  const recountFrom = read.version === ATTRIBUTED ? null : dayOf(new Date(now.getTime() - RECOUNT_DAYS * 86_400_000));
  const state: State = recountFrom
    ? { version: ATTRIBUTED, cursors: {}, days: Object.fromEntries(Object.entries(read.days).filter(([day]) => day < recountFrom)) }
    : read;
  if (recountFrom)
    skipOlder(Array.isArray(opts.dirs) ? opts.dirs : Object.values(opts.dirs).flat(), state.cursors, now.getTime() - (RECOUNT_DAYS + 1) * 86_400_000);
  const ours = (cwd: string | null): boolean =>
    !cwd || !opts.home || cwd === opts.home || cwd.startsWith(`${opts.home}/`) || (opts.worktrees !== undefined && cwd.startsWith(`${opts.worktrees}/`));
  const changed = new Set<string>();
  const groups: [string | undefined, string[]][] = Array.isArray(opts.dirs) ? [[undefined, opts.dirs]] : Object.entries(opts.dirs);
  for (const [account, dirs] of groups)
    readRequests(
      dirs,
      state.cursors,
      (request) => {
        const { role } = request;
        if (!role || !ours(request.cwd)) return;
        const day = dayOf(request.at);
        if (recountFrom && day < recountFrom) return;
        // A member on a task's branch works for that task; otherwise its turn says what it was for.
        const task = (request.branch ? ticketOf(request.branch, request.branch.split("/")[0] ?? "") : null) ?? request.about;
        const reason = task ? undefined : (request.reason ?? "other");
        const rows = (state.days[day] ??= []);
        let row = rows.find((r) => r.role === role && r.model === request.model && r.task === task && r.account === account && r.reason === reason);
        if (!row) {
          row = {
            role,
            model: request.model,
            task,
            ...(reason ? { reason } : {}),
            ...(account ? { account } : {}),
            requests: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0,
            unpriced: 0,
          };
          rows.push(row);
        }
        row.requests += 1;
        const session = request.session.slice(0, 8);
        const sessions = (row.sessions ??= []);
        if (!sessions.includes(session) && sessions.length < SESSIONS) sessions.push(session);
        if (request.cost !== null) {
          const hour = request.at.toISOString().slice(0, 13);
          const hours = (row.hours ??= {});
          hours[hour] = round((hours[hour] ?? 0) + request.cost);
        }
        row.input += request.tokens.input;
        row.output += request.tokens.output;
        row.cacheRead += request.tokens.cacheRead;
        row.cacheWrite += request.tokens.cacheWrite5m + request.tokens.cacheWrite1h;
        if (request.cost !== null) row.cost = round(row.cost + request.cost);
        else row.unpriced += 1;
        changed.add(day);
      },
      opts.limited
        ? (hit) => {
            if (!recountFrom || now.getTime() - hit.at.getTime() < 3_600_000) opts.limited?.(account, hit);
          }
        : undefined
    );
  // A recount publishes every day it counted again, the ones that came out empty too, so the store's old rows go.
  if (recountFrom) for (const day of Object.keys(read.days)) if (day >= recountFrom) changed.add(day);
  if (changed.size || recountFrom || !existsSync(stateFile(opts.run))) writeFileAtomic(stateFile(opts.run), `${JSON.stringify(state)}\n`);
  const updatedAt = now.toISOString();
  return [...changed].sort().map((day) => ({ team: opts.team, day, machine: opts.machine, rows: state.days[day] ?? [], updatedAt }));
}

// Passes over, whole, each transcript nothing has been read from that was last written before `before`: none of it
// would count.
function skipOlder(dirs: string[], cursors: Record<string, Cursor>, before: number): void {
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (cursors[path]) continue;
      try {
        const { mtimeMs, size } = statSync(path);
        if (mtimeMs < before) cursors[path] = { at: size, role: null, seen: [] };
      } catch {}
    }
  }
}

// What an account used in an hour on one model: requests, tokens by kind, and API-equivalent dollars in all and by part
// (prices.ts CostParts); `unpriced` requests were on a model with no price, so they're in no dollars.
export interface Tally {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  fast: number;
  saved: number;
  unpriced: number;
}
export const TALLY_FIELDS = [
  "requests",
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cost",
  "costInput",
  "costOutput",
  "costCacheRead",
  "costCacheWrite",
  "fast",
  "saved",
  "unpriced",
] as const satisfies readonly (keyof Tally)[];
export const emptyTally = (): Tally => Object.fromEntries(TALLY_FIELDS.map((field) => [field, 0])) as unknown as Tally;

// Everything an account's Claude Code used on this machine, every session's (the operator's own too: they all draw on
// the same subscription), by UTC hour ("2026-11-02T03"): API-equivalent dollars (`hours`, the last fortnight, for
// lib/subscriptions.ts), what each model used (`tallies`, the last KEPT_DAYS, for the web app), and the hour each
// session last ran in. In `stateFile`, with where it stopped in each transcript.
export interface AccountUsage {
  hours: Record<string, number>;
  tallies: Record<string, Record<string, Tally>>;
  sessions: Record<string, string>;
}
export const KEPT_DAYS = 91;
const HOURS_DAYS = 15;

export function collectAccountUsage(stateFile: string, dirs: string[], now = new Date()): AccountUsage {
  const read = readJson<Partial<AccountUsage> & { cursors?: Record<string, Cursor> }>(stateFile, {});
  // A file from before the tallies is read again from the start, so they cover what its dollars did.
  const state: AccountUsage & { cursors: Record<string, Cursor> } = read.tallies
    ? { cursors: read.cursors ?? {}, hours: read.hours ?? {}, tallies: read.tallies, sessions: read.sessions ?? {} }
    : { cursors: {}, hours: {}, tallies: {}, sessions: {} };
  // A transcript first seen and untouched for longer than is kept is passed over whole: nothing in it would count.
  const kept = now.getTime() - KEPT_DAYS * 86_400_000;
  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (state.cursors[path]) continue;
      try {
        const { mtimeMs, size } = statSync(path);
        if (mtimeMs < kept) state.cursors[path] = { at: size, role: null, seen: [] };
      } catch {}
    }
  }
  const oldest = new Date(kept).toISOString().slice(0, 13);
  const changed = readRequests(dirs, state.cursors, (request) => {
    const hour = request.at.toISOString().slice(0, 13);
    if (hour < oldest) return;
    if (request.cost !== null) state.hours[hour] = round((state.hours[hour] ?? 0) + request.cost);
    const tally = ((state.tallies[hour] ??= {})[request.model] ??= emptyTally());
    tally.requests += 1;
    tally.input += request.tokens.input;
    tally.output += request.tokens.output;
    tally.cacheRead += request.tokens.cacheRead;
    tally.cacheWrite += request.tokens.cacheWrite5m + request.tokens.cacheWrite1h;
    const parts = request.parts;
    if (parts) {
      tally.cost = round(tally.cost + parts.input + parts.output + parts.cacheRead + parts.cacheWrite);
      tally.costInput = round(tally.costInput + parts.input);
      tally.costOutput = round(tally.costOutput + parts.output);
      tally.costCacheRead = round(tally.costCacheRead + parts.cacheRead);
      tally.costCacheWrite = round(tally.costCacheWrite + parts.cacheWrite);
      tally.fast = round(tally.fast + parts.fast);
      tally.saved = round(tally.saved + parts.saved);
    } else tally.unpriced += 1;
    if ((state.sessions[request.session] ?? "") < hour) state.sessions[request.session] = hour;
  });
  const hoursFrom = new Date(now.getTime() - HOURS_DAYS * 86_400_000).toISOString().slice(0, 13);
  for (const hour of Object.keys(state.hours)) if (hour < hoursFrom) delete state.hours[hour];
  for (const hour of Object.keys(state.tallies)) if (hour < oldest) delete state.tallies[hour];
  for (const [session, hour] of Object.entries(state.sessions)) if (hour < oldest) delete state.sessions[session];
  if (changed || !read.tallies) writeFileAtomic(stateFile, `${JSON.stringify(state)}\n`);
  return { hours: state.hours, tallies: state.tallies, sessions: state.sessions };
}

// The dollars alone (lib/subscriptions.ts).
export const collectHours = (stateFile: string, dirs: string[], now = new Date()): Record<string, number> =>
  collectAccountUsage(stateFile, dirs, now).hours;

// Every transcript folder of a Claude Code config folder (~/.claude, or an account's own CLAUDE_CONFIG_DIR).
export function allTranscriptDirs(configDir: string): string[] {
  const projects = join(configDir, "projects");
  return existsSync(projects) ? readdirSync(projects).map((name) => join(projects, name)) : [];
}

// Every day this machine has counted, as the store keeps them (to publish them all again, after a store moved).
export function countedDays(run: string, team: string, machine: string, now = new Date()): UsageDay[] {
  const state = readJson<State>(stateFile(run), { cursors: {}, days: {} });
  return Object.keys(state.days)
    .sort()
    .map((day) => ({ team, day, machine, rows: state.days[day] ?? [], updatedAt: now.toISOString() }));
}

// This machine's days as it publishes them: with its id and the names it had, so a day it published before it was renamed
// is replaced and never counted twice (tasks/spend.ts replacesDay); and with which account each subscription is, so none
// is taken for another machine's of the same name (byLogin).
export const toPublish = (days: UsageDay[], subscriptions: Record<string, SubscriptionThere>): UsageDay[] => {
  const id = machineId();
  return days.map((day) => {
    const formerly = formerNames(day.team);
    const on = new Set(day.rows.map((row) => row.account ?? OWN_LOGIN));
    const its = Object.entries(subscriptions).filter(([name]) => on.has(name));
    return { ...day, id, ...(formerly.length ? { formerly } : {}), ...(its.length ? { subscriptions: Object.fromEntries(its) } : {}) };
  });
};

// How much of a transcript is read at once, and the longest line read at all: a transcript can be hundreds of
// megabytes (more than a string may hold), and a line past LONGEST (a tool's result, never a request) is passed over.
export const READ = { chunk: 32 * 1024 * 1024, longest: 256 * 1024 * 1024 };

// The complete lines after byte `at`, a chunk at a time, each with the byte just after its last line (where the next
// read starts). A transcript shorter than where the last read stopped was replaced: it's read from the start. A line
// still being written ends it: it's read next time.
export function* wholeLines(path: string, at: number): Generator<{ text: string; next: number }> {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return;
  }
  try {
    const size = fstatSync(fd).size;
    let from = size < at ? 0 : at;
    const bytes = (start: number, length: number): Buffer => {
      const buffer = Buffer.alloc(length);
      const got = readSync(fd, buffer, 0, length, start);
      return got < length ? buffer.subarray(0, got) : buffer;
    };
    while (from < size) {
      let want = Math.min(READ.chunk, size - from);
      let buffer = bytes(from, want);
      let end = buffer.lastIndexOf(10);
      while (end < 0 && from + want < size && want < READ.longest) {
        want = Math.min(want * 2, size - from, READ.longest);
        buffer = bytes(from, want);
        end = buffer.lastIndexOf(10);
      }
      if (end < 0) {
        if (from + want >= size) return;
        // One line longer than LONGEST: on to the line after it.
        let past = from + want;
        let found = -1;
        while (found < 0 && past < size) {
          const more = bytes(past, Math.min(READ.chunk, size - past));
          const at = more.indexOf(10);
          if (at >= 0) found = past + at;
          else past += more.length;
        }
        if (found < 0) return;
        from = found + 1;
        yield { text: "", next: from };
        continue;
      }
      yield { text: buffer.subarray(0, end).toString("utf8"), next: from + end + 1 };
      from += end + 1;
    }
  } finally {
    closeSync(fd);
  }
}
