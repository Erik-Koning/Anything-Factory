// Everything Anything Factory knows about T3 Code lives here: where its data is, the tables and columns it reads, the CLI
// commands it runs, the commands it sends its server, the settings it writes and the tools the planner calls. T3 Code
// is a dependency, not a fork; when it updates, this is the one file to adjust. `a6g doctor` runs contract() against
// the installed T3 and refuses a version outside package.json's "a6g.t3code" range.
import { platform } from "./platform/index.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { releaseSlot, takeSlot } from "./lock.ts";
import { A6G_HOME, PACKAGE } from "./paths.ts";
import { writeFileAtomic } from "./util.ts";

export const T3_HOME = process.env.T3CODE_HOME ?? join(homedir(), ".t3");
export const DB = join(T3_HOME, "userdata", "statev2.sqlite");
export const SETTINGS = join(T3_HOME, "userdata", "settings.json");
// Where the server listens: T3 writes it in server-runtime.json when it starts (T3CODE_PORT moves it).
export function serverUrl(): string {
  try {
    const origin = (JSON.parse(readFileSync(join(T3_HOME, "userdata", "server-runtime.json"), "utf8")) as { origin?: unknown }).origin;
    if (typeof origin === "string" && /^https?:\/\/[^/]+$/.test(origin)) return `${origin}/`;
  } catch {}
  return "http://127.0.0.1:3773/";
}
export const SUPPORTED = PACKAGE.a6g.t3code;
export const TOOLS = { prefix: "mcp__t3-code__", delegate: "mcp__t3-code__delegate_task" };
export const worktreesDir = (checkout: string): string => join(T3_HOME, "worktrees", checkout.split("/").pop() ?? "");

// The parts of T3's settings.json the factory reads and writes. T3 defines the whole file with Effect schemas in
// packages/contracts/src/settings.ts and providerInstance.ts (not published to npm); everything else in the file is
// kept as it is.
export interface EnvironmentVariable {
  name: string;
  value: string;
  sensitive?: boolean;
}
export interface ProviderInstance {
  driver: string;
  displayName?: string;
  enabled?: boolean;
  environment?: EnvironmentVariable[];
  // homePath: the Claude Code config folder the instance's Claude runs on (T3 sets CLAUDE_CONFIG_DIR from it); left out,
  // this Mac's own login.
  config?: { launchArgs?: string; autoCompactWindow?: string; homePath?: string; [key: string]: unknown };
  [key: string]: unknown;
}
export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  icon: string;
  runOnWorktreeCreate: boolean;
  async: boolean;
}
export interface T3Settings {
  providerInstances?: Record<string, ProviderInstance>;
  projectSettingsOverrides?: Record<string, Record<string, unknown>>;
  // The project scripts' older home, which T3 still keeps in step with projectSettingsOverrides (null: the defaults).
  projectScriptOverrides?: Record<string, ProjectScript[] | null>;
  projectSettingsFolded?: boolean;
  defaultProjectScripts?: ProjectScript[];
  [key: string]: unknown;
}

// A thread's statuses while it's busy with a turn.
export const BUSY = ["running", "starting", "preparing", "queued"];

// A thread at work: busy with a turn, or waiting on a person (a worker's builders, which aren't any thread's members).
export const threadAtWork = (id: string): boolean => {
  const status = threadShow(id)?.status ?? "";
  return BUSY.includes(status) || status === "waiting";
};

// A thread T3 Code has left queued for good: when the turn ahead of a queued message fails (Claude Code ends one whose
// compaction can't keep up), the message never starts, no run is active, and the thread says "queued" until another
// message arrives, which does start a turn. Told from a message about to start by how long nothing has happened.
export const STALLED_AFTER_MIN = 5;
export const stalled = (thread: T3Thread | null, now = Date.now()): boolean =>
  thread?.status === "queued" &&
  !thread.activeRunId &&
  typeof thread.updatedAt === "string" &&
  now - Date.parse(thread.updatedAt) >= STALLED_AFTER_MIN * 60_000;

// In the middle of a turn: busy, and not left queued with nothing running.
export const midTurn = (thread: T3Thread | null): boolean => BUSY.includes(thread?.status ?? "") && !stalled(thread);

// A thread as `t3 thread show --json` prints it (the fields the factory reads).
export interface T3Thread {
  id?: string;
  title?: string;
  status?: string;
  archived?: boolean;
  updatedAt?: string;
  pendingRequestCount?: number;
  // The run it's in the middle of, null between turns.
  activeRunId?: string | null;
  // The model it was started on.
  model?: string;
  [key: string]: unknown;
}

// What the factory reads from T3's database. contract() checks these exist.
const COLUMNS: Record<string, string[]> = {
  orchestration_v2_projection_subagents: ["thread_id", "child_thread_id", "provider_instance_id", "status"],
  orchestration_v2_projection_threads: [
    "thread_id",
    "project_id",
    "provider_instance_id",
    "title",
    "payload_json",
    "created_at",
    "updated_at",
    "archived_at",
    "deleted_at",
  ],
  orchestration_v2_projection_provider_turns: ["thread_id", "started_at", "completed_at", "payload_json"],
  orchestration_v2_projection_runs: ["thread_id", "ordinal", "status"],
};
const RUNNING = "('running','starting','pending','queued','waiting')";
const STOPPED = "('interrupted','failed','cancelled')";
const q = (text: string): string => String(text).replaceAll("'", "''");
const ago = (minutes: number): string => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${Number(minutes)} minutes')`;

// --- Version ----------------------------------------------------------------------------------------------

export function installedVersion(): string | null {
  const result = spawnSync("t3", ["--version"], { encoding: "utf8", timeout: 15_000 });
  const match = /(\d+\.\d+\.\d+)/.exec(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  return match?.[1] ?? null;
}

// ">=0.1.2 <0.2.0": every comparator must hold.
export function satisfies(version: string, range = SUPPORTED): boolean {
  const parse = (v: string) => v.split(".").map(Number);
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
    return 0;
  };
  return range.split(/\s+/).every((comparator) => {
    const [, op = "=", v] = /^(>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(comparator) ?? [];
    if (!v) return false;
    const c = compare(parse(version), parse(v));
    return { ">=": c >= 0, "<=": c <= 0, ">": c > 0, "<": c < 0, "=": c === 0 }[op] ?? false;
  });
}

// --- Database (read-only; unreadable reads as null, never as zero) ------------------------------------------

// Rows as sqlite3 -json prints them. The caller names the columns it selected.
export type Row = Record<string, string | number | null>;

export function query<T extends Row = Row>(sql: string): T[] | null {
  try {
    const out = execFileSync("sqlite3", ["-readonly", "-json", DB, sql], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
    return out.trim() ? (JSON.parse(out) as T[]) : [];
  } catch {
    return null;
  }
}

export function runningByInstance(ids: string[]): Record<string, number> | null {
  if (!ids.length) return {};
  const rows = query<{ instance: string; n: number }>(
    `select provider_instance_id as instance, count(*) as n from orchestration_v2_projection_subagents where status in ${RUNNING} and provider_instance_id in (${ids.map((id) => `'${q(id)}'`).join(",")}) group by 1`
  );
  if (!rows) return null;
  return Object.fromEntries(ids.map((id) => [id, rows.find((row) => row.instance === id)?.n ?? 0]));
}

// Every member ever started on each instance, whatever became of it: a count that only grows, so the guard can tell how
// many started since a moment (lib/pace.ts). null when the database can't be read.
export function startedByInstance(ids: string[]): Record<string, number> | null {
  if (!ids.length) return {};
  const rows = query<{ instance: string; n: number }>(
    `select provider_instance_id as instance, count(*) as n from orchestration_v2_projection_subagents where provider_instance_id in (${ids.map((id) => `'${q(id)}'`).join(",")}) group by 1`
  );
  if (!rows) return null;
  return Object.fromEntries(ids.map((id) => [id, rows.find((row) => row.instance === id)?.n ?? 0]));
}

// How many threads were started on any team's instances, but for those of the roles in `but`, in the last sinceMin
// minutes, whoever started them. null when the database can't be read.
export const startedLately = (sinceMin: number, but: readonly string[]): number | null =>
  query<{ n: number }>(
    `select count(*) as n from orchestration_v2_projection_threads where provider_instance_id like 'a6g-%' and created_at >= ${ago(sinceMin)}${but.map((role) => ` and provider_instance_id not like '%-${q(role)}'`).join("")}`
  )?.[0]?.n ?? null;

// How many threads were started on these instances since a moment, whoever started them. null when the database can't be
// read.
export const startedSince = (ids: string[], since: string): number | null =>
  query<{ n: number }>(
    `select count(*) as n from orchestration_v2_projection_threads where created_at >= '${q(since)}' and provider_instance_id in (${ids.map((id) => `'${q(id)}'`).join(",")})`
  )?.[0]?.n ?? null;

// When a thread was last started on any of these instances, whoever started it: "" for never, null when the database can't
// be read.
export const lastStartOn = (ids: string[]): string | null => {
  const rows = query<{ at: string | null }>(
    `select max(created_at) as at from orchestration_v2_projection_threads where provider_instance_id in (${ids.map((id) => `'${q(id)}'`).join(",")})`
  );
  return rows && (rows[0]?.at ?? "");
};

// The latest member on these instances that has finished: when it started and when it ended (ISO). null when there's
// none, or the database can't be read.
export function lastFinished(ids: string[]): { started: string; ended: string } | null {
  if (!ids.length) return null;
  const rows = query<{ started: string; ended: string }>(
    `select coalesce(s.started_at, t.created_at, s.updated_at) as started, coalesce(s.completed_at, s.updated_at) as ended from orchestration_v2_projection_subagents s left join orchestration_v2_projection_threads t on t.thread_id = s.child_thread_id where s.provider_instance_id in (${ids.map((id) => `'${q(id)}'`).join(",")}) and s.status not in ${RUNNING} order by ended desc limit 1`
  );
  return rows?.[0] ?? null;
}

// Whether a thread exists and is live, from the database: the CLI can fail for a moment, and a failed read must
// never look like a missing planner (that once started a second planner beside a live one).
export function threadExists(id: string): boolean | null {
  const rows = query<{ archived_at: string | null; deleted_at: string | null }>(
    `select archived_at, deleted_at from orchestration_v2_projection_threads where thread_id = '${q(id)}'`
  );
  if (rows === null) return null;
  const [row] = rows;
  return row !== undefined && !row.archived_at && !row.deleted_at;
}

// Live threads with this title started on an instance lately, newest first: a planner the watchdog started but didn't
// get an id back for. null when the database can't be read.
export const liveThreadsOn = (project: string, instance: string, title: string, sinceMin: number): string[] | null =>
  query<{ id: string }>(
    `select thread_id as id from orchestration_v2_projection_threads where project_id = '${q(project)}' and provider_instance_id = '${q(instance)}' and title = '${q(title)}' and archived_at is null and deleted_at is null and created_at >= ${ago(sinceMin)} order by created_at desc`
  )?.map((row) => row.id) ?? null;

// The same, but for those no thread delegated: what a `t3 thread start` of the factory's own code made. A member the
// planner started has the planner's thread above it. null when the database can't be read.
export const threadsStartedAlone = (project: string, instance: string, title: string, sinceMin: number): string[] | null =>
  query<{ id: string }>(
    `select t.thread_id as id from orchestration_v2_projection_threads t where t.project_id = '${q(project)}' and t.provider_instance_id = '${q(instance)}' and t.title = '${q(title)}' and t.archived_at is null and t.deleted_at is null and t.created_at >= ${ago(sinceMin)} and not exists (select 1 from orchestration_v2_projection_subagents s where s.child_thread_id = t.thread_id) order by t.created_at desc`
  )?.map((row) => row.id) ?? null;

// The threads on an instance, with this title, that something happened in within the last sinceMin minutes, newest
// first: where a retired planner that was woken shows. null when the database can't be read.
export const activeThreadsOn = (project: string, instance: string, title: string, sinceMin: number): string[] | null =>
  query<{ id: string }>(
    `select thread_id as id from orchestration_v2_projection_threads where project_id = '${q(project)}' and provider_instance_id = '${q(instance)}' and title = '${q(title)}' and archived_at is null and deleted_at is null and updated_at >= ${ago(sinceMin)} order by updated_at desc`
  )?.map((row) => row.id) ?? null;

// The model a thread was started on, from the database (a thread keeps it); null when it isn't there or can't be read.
export function threadModel(id: string): string | null {
  const model = query<{ model: string | null }>(
    `select json_extract(payload_json, '$.modelSelection.model') as model from orchestration_v2_projection_threads where thread_id = '${q(id)}'`
  )?.[0]?.model;
  return typeof model === "string" && model ? model : null;
}

export const runningChildren = (parent: string): number | null =>
  query<{ n: number }>(`select count(*) as n from orchestration_v2_projection_subagents where thread_id = '${q(parent)}' and status in ${RUNNING}`)?.[0]
    ?.n ?? null;

export const childCounts = (parent: string): { instance: string; n: number }[] =>
  query<{ instance: string; n: number }>(
    `select provider_instance_id as instance, count(*) as n from orchestration_v2_projection_subagents where thread_id = '${q(parent)}' and status in ${RUNNING} group by 1`
  ) ?? [];

export const quietChildren = (parent: string, quietMin: number): string[] =>
  (
    query<{ title: string }>(
      `select t.title from orchestration_v2_projection_subagents s join orchestration_v2_projection_threads t on t.thread_id = s.child_thread_id where s.status in ${RUNNING} and s.thread_id = '${q(parent)}' and t.updated_at < ${ago(quietMin)}`
    ) ?? []
  ).map((row) => row.title);

// A member whose turn waits on a person at T3 Code: Claude Code stopped to ask before running a command ("command"),
// or the member asked a question ("user_input"). Nobody answers a member's request (lib/guard.ts), so it never ends by
// itself and holds its role's place. T3 Code keeps the request as a pending row; a T3 Code without that table reads as
// nobody waiting, and the member is only named as quiet, which is why contract() doesn't ask for it. `min` is how
// long the oldest request of the thread has waited.
export interface WaitingMember {
  thread: string;
  title: string;
  kind: string;
  min: number;
}
export const waitingChildren = (parent: string, waitMin: number, now = Date.now()): WaitingMember[] =>
  (
    query<{ thread: string; title: string; kind: string; since: string }>(
      `select s.child_thread_id as thread, t.title as title, r.kind as kind, min(r.created_at) as since from orchestration_v2_projection_subagents s join orchestration_v2_projection_threads t on t.thread_id = s.child_thread_id join orchestration_v2_projection_runtime_requests r on r.thread_id = s.child_thread_id where s.status in ${RUNNING} and s.thread_id = '${q(parent)}' and r.status = 'pending' and r.created_at < ${ago(waitMin)} group by s.child_thread_id order by since`
    ) ?? []
  ).map(({ thread, title, kind, since }) => ({ thread, title, kind, min: Math.floor((now - Date.parse(since)) / 60_000) }));

// The same three questions about threads the factory's code started itself (lib/members.ts), which no planner's thread
// is the parent of: which are at work (their latest run is busy with a turn), which have been quiet, and which wait on a
// person. null when the database can't be read.
export interface ThreadRun {
  thread: string;
  instance: string;
  title: string;
  // Its latest run's status, null before its first; when that last changed is the thread's own update.
  status: string | null;
  updated: string;
  gone: boolean;
}
export function threadRuns(threads: string[]): ThreadRun[] | null {
  if (!threads.length) return [];
  return (
    query<{ thread: string; instance: string; title: string; status: string | null; updated: string; gone: number }>(
      `select t.thread_id as thread, t.provider_instance_id as instance, t.title as title, (select r.status from orchestration_v2_projection_runs r where r.thread_id = t.thread_id order by r.ordinal desc limit 1) as status, t.updated_at as updated, (t.archived_at is not null or t.deleted_at is not null) as gone from orchestration_v2_projection_threads t where t.thread_id in (${threads.map((id) => `'${q(id)}'`).join(",")})`
    )?.map((row) => ({ ...row, gone: Boolean(row.gone) })) ?? null
  );
}
// How a thread's latest turns went, the oldest first: when each was asked for, and T3 Code's word for it. contract()
// doesn't ask for requested_at: without it this is empty, and the planner's transcript alone says how its turns end
// (lib/outages.ts plannerTurns).
export const runsOf = (thread: string, most = 20): { at: string; status: string }[] =>
  query<{ at: string; status: string }>(
    `select requested_at as at, status from orchestration_v2_projection_runs where thread_id = '${q(thread)}' order by ordinal desc limit ${most}`
  )?.reverse() ?? [];
export const runAtWork = (run: Pick<ThreadRun, "status" | "gone">): boolean =>
  !run.gone && run.status !== null && ["queued", "preparing", "starting", "running", "waiting"].includes(run.status);
export const waitingThreads = (threads: string[], waitMin: number, now = Date.now()): WaitingMember[] =>
  !threads.length
    ? []
    : (
        query<{ thread: string; title: string; kind: string; since: string }>(
          `select t.thread_id as thread, t.title as title, r.kind as kind, min(r.created_at) as since from orchestration_v2_projection_threads t join orchestration_v2_projection_runtime_requests r on r.thread_id = t.thread_id where t.thread_id in (${threads.map((id) => `'${q(id)}'`).join(",")}) and r.status = 'pending' and r.created_at < ${ago(waitMin)} group by t.thread_id order by since`
        ) ?? []
      ).map(({ thread, title, kind, since }) => ({ thread, title, kind, min: Math.floor((now - Date.parse(since)) / 60_000) }));

// Worktrees of the project's members that are done with them: every thread that used one finished long enough ago,
// completedAfterMin after it completed, and stoppedAfterMin after it was interrupted, failed or was cancelled (T3 can
// resume an interrupted thread, and a failed one is often retried in place). A member is a thread a planner started
// (a subagent row says how it ended) or one the watchdog started on a worker machine (on the team's own instances, its
// latest run says); a person's own threads in the project aren't. Whether a worktree still holds work is for the
// caller to check.
export const finishedWorktrees = (
  project: string,
  team: string,
  { completedAfterMin, stoppedAfterMin }: { completedAfterMin: number; stoppedAfterMin: number }
): string[] =>
  (
    query<{ path: string }>(
      `select json_extract(t.payload_json, '$.worktreePath') as path from orchestration_v2_projection_threads t left join orchestration_v2_projection_subagents s on s.child_thread_id = t.thread_id left join orchestration_v2_projection_runs r on r.thread_id = t.thread_id and r.ordinal = (select max(x.ordinal) from orchestration_v2_projection_runs x where x.thread_id = t.thread_id) where t.project_id = '${q(project)}' and json_extract(t.payload_json, '$.worktreePath') is not null and (s.child_thread_id is not null or t.provider_instance_id like 'a6g-${q(team)}-%') group by 1 having sum(case when coalesce(s.status, r.status) = 'completed' and t.updated_at < ${ago(completedAfterMin)} then 0 when coalesce(s.status, r.status) in ${STOPPED} and t.updated_at < ${ago(stoppedAfterMin)} then 0 else 1 end) = 0`
    ) ?? []
  ).map((row) => row.path);

// A thread of the team at work: on one of its instances in its project, its latest run busy with a turn or with a
// message about to start one (a message T3 holds after a stop doesn't count). A member names the thread that started
// it (`parent`) and that thread's instance, so the planner's thread can be stopped with every member under it.
export interface ThreadAtWork {
  thread: string;
  title: string;
  instance: string;
  status: string;
  worktreePath: string | null;
  parent: string | null;
  parentInstance: string | null;
}
const AT_WORK = "('queued','preparing','starting','running','waiting')";
const HELD = "json_extract(x.payload_json, '$.queueHeld') is 1";
// null when the database can't be read.
export function threadsAtWork(project: string, instances: string[]): ThreadAtWork[] | null {
  if (!instances.length) return [];
  return (
    query<{ [K in keyof ThreadAtWork]: string | null }>(
      `select t.thread_id as thread, t.title as title, t.provider_instance_id as instance, r.status as status, json_extract(t.payload_json, '$.worktreePath') as worktreePath, s.thread_id as parent, p.provider_instance_id as parentInstance from orchestration_v2_projection_threads t join orchestration_v2_projection_runs r on r.thread_id = t.thread_id and r.ordinal = (select max(x.ordinal) from orchestration_v2_projection_runs x where x.thread_id = t.thread_id and not (x.status = 'queued' and ${HELD})) left join orchestration_v2_projection_subagents s on s.child_thread_id = t.thread_id left join orchestration_v2_projection_threads p on p.thread_id = s.thread_id where t.project_id = '${q(project)}' and t.provider_instance_id in (${instances.map((id) => `'${q(id)}'`).join(",")}) and t.archived_at is null and t.deleted_at is null and r.status in ${AT_WORK} group by t.thread_id order by t.created_at`
    )?.map((row) => ({
      thread: String(row.thread),
      title: String(row.title ?? row.thread),
      instance: String(row.instance),
      status: String(row.status),
      worktreePath: row.worktreePath ?? null,
      parent: row.parent ?? null,
      parentInstance: row.parentInstance ?? null,
    })) ?? null
  );
}

// Stops threads as T3 Code's own Stop does (its web client sends the same command): the turn under way is
// interrupted, a message waiting behind it is held rather than started, and every task the thread delegated (a
// planner's members) is stopped with it, their reports to it dropped, so nothing wakes it. A stopped thread starts
// again only when it's sent a message. T3's CLI can't stop a thread, so this talks to its server the way its web client
// does: a bearer session issued for the moment (`t3 auth session issue`, orchestration scopes, five minutes), a
// WebSocket ticket for it, and one orchestration command per thread over the WebSocket (Effect RPC, JSON); the session
// is revoked as soon as the commands are answered. Resolves to each thread's outcome; `error` says why one wasn't.
export interface Stopped {
  thread: string;
  ok: boolean;
  error?: string;
}
export async function stopThreads(threads: string[], { reason, timeoutMs = 15_000 }: { reason: string; timeoutMs?: number }): Promise<Stopped[]> {
  if (!threads.length) return [];
  const all = (error: string): Stopped[] => threads.map((thread) => ({ thread, ok: false, error }));
  const issued = t3([
    "auth",
    "session",
    "issue",
    "--scope",
    "orchestration:read",
    "--scope",
    "orchestration:operate",
    "--ttl",
    "5m",
    "--label",
    "a6g: stop a team",
    "--json",
  ]);
  let session: { sessionId?: unknown; token?: unknown } = {};
  try {
    session = JSON.parse(issued.out) as typeof session;
  } catch {}
  const { sessionId, token } = session;
  // What it printed may hold the token: only its errors are ever said.
  const revoke = (id: unknown) => typeof id === "string" && t3(["auth", "session", "revoke", id], { timeoutMs: 15_000 });
  if (!issued.ok || typeof sessionId !== "string" || typeof token !== "string") {
    revoke(sessionId);
    return all(`T3 Code issued no session to stop it with (${issued.err.trim().split("\n")[0] || "t3 auth session issue failed"})`);
  }
  try {
    const origin = serverUrl();
    // The token goes only to a server on this Mac.
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/$/.test(origin))
      return all(`T3 Code's server isn't on ${platform.here} (${origin}), so nothing was sent to it`);
    const response = await fetch(new URL("api/auth/websocket-ticket/rpc", origin), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error: Error) => error);
    if (response instanceof Error) return all(`T3 Code's server didn't answer at ${origin} (${response.message})`);
    const ticket = response.ok ? ((await response.json().catch(() => ({}))) as { ticket?: unknown }).ticket : undefined;
    if (typeof ticket !== "string") return all(`T3 Code's server gave no WebSocket ticket (HTTP ${response.status})`);
    const url = new URL("ws", origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("orchestrationProtocol", "2");
    url.searchParams.set("wsTicket", ticket);
    return await overSocket(url.href, threads, reason, timeoutMs);
  } finally {
    revoke(sessionId);
  }
}

// The commands over one WebSocket: each request is answered by an Exit with its id, and a Ping by a Pong.
function overSocket(url: string, threads: string[], reason: string, timeoutMs: number): Promise<Stopped[]> {
  return new Promise((resolve) => {
    const results = new Map<string, Stopped>();
    let done = false;
    const finish = (error?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {}
      resolve(threads.map((thread) => results.get(thread) ?? { thread, ok: false, error: error ?? "T3 Code didn't answer" }));
    };
    const timer = setTimeout(() => finish(`T3 Code didn't answer within ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    const socket = new WebSocket(url);
    socket.onerror = () => finish("T3 Code's server refused the WebSocket");
    socket.onclose = () => finish("T3 Code's server closed the WebSocket");
    socket.onopen = () => {
      threads.forEach((threadId, i) =>
        socket.send(
          JSON.stringify({
            _tag: "Request",
            id: String(i + 1),
            tag: "orchestration.dispatchCommand",
            payload: { type: "thread.stop", commandId: randomUUID(), threadId, reason },
            headers: [],
          })
        )
      );
    };
    socket.onmessage = (event) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8"));
      } catch {
        return;
      }
      const messages = (Array.isArray(parsed) ? parsed : [parsed]) as { _tag?: string; requestId?: string; exit?: { _tag?: string; cause?: unknown } }[];
      for (const message of messages) {
        if (message._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
        if (message._tag !== "Exit") continue;
        const thread = threads[Number(message.requestId) - 1];
        if (thread === undefined) continue;
        results.set(
          thread,
          message.exit?._tag === "Success"
            ? { thread, ok: true }
            : { thread, ok: false, error: `T3 Code refused it: ${JSON.stringify(message.exit?.cause ?? message.exit ?? null).slice(0, 200)}` }
        );
      }
      if (results.size === threads.length) finish();
    };
  });
}

// One row per turn (a planner wake or a child's task) with T3's token counts.
export interface Turn {
  instance: string;
  thread: string;
  started: string;
  completed: string | null;
  input: number | null;
  output: number | null;
  [column: string]: string | number | null;
}
export const turns = (project: string, since: string, until: string): Turn[] =>
  query<Turn>(`select t.provider_instance_id as instance, t.thread_id as thread, pt.started_at as started, pt.completed_at as completed,
      json_extract(pt.payload_json, '$.turnTokenUsage.inputTokens') as input,
      json_extract(pt.payload_json, '$.turnTokenUsage.outputTokens') as output
    from orchestration_v2_projection_threads t join orchestration_v2_projection_provider_turns pt on pt.thread_id = t.thread_id
    where t.project_id = '${q(project)}' and pt.started_at >= '${q(since)}' and pt.started_at < '${q(until)}'`) ?? [];

// --- CLI and server ---------------------------------------------------------------------------------------

function t3(args: string[], { timeoutMs = 60_000 } = {}): { ok: boolean; out: string; err: string } {
  const result = spawnSync("t3", args, { encoding: "utf8", timeout: timeoutMs });
  return { ok: result.status === 0, out: `${result.stdout ?? ""}`, err: `${result.stderr ?? ""}` };
}

export async function serverUp(timeoutMs = 5000): Promise<boolean> {
  try {
    const response = await fetch(serverUrl(), { signal: AbortSignal.timeout(timeoutMs) });
    return response.status < 500;
  } catch {
    return false;
  }
}
export const restartService = (): boolean =>
  t3(["service", "restart"], { timeoutMs: 120_000 }).ok || t3(["service", "install"], { timeoutMs: 120_000 }).ok;

export function threadShow(id: string): T3Thread | null {
  const result = t3(["thread", "show", id, "--json", "--messages", "0"]);
  if (!result.ok) return null;
  try {
    return (JSON.parse(result.out) as { thread?: T3Thread }).thread ?? null;
  } catch {
    return null;
  }
}

export function threadStart(
  project: string,
  prompt: string,
  { instance, model, title, worktree }: { instance: string; model: string; title: string; worktree?: string }
): { id: string | null; error?: string } {
  const result = t3([
    "thread",
    "start",
    project,
    prompt,
    "--provider",
    instance,
    "--model",
    model,
    "--title",
    title,
    ...(worktree ? ["--worktree", worktree] : []),
    "--json",
  ]);
  if (!result.ok) return { id: null, error: result.err.trim() };
  try {
    return { id: (JSON.parse(result.out) as { threadId?: string }).threadId ?? null };
  } catch {
    return { id: null, error: result.out.trim() };
  }
}

export const threadSend = (id: string, text: string): boolean => t3(["thread", "send", id, text]).ok;

export function projectAdd(title: string, dir: string): string | null {
  const result = t3(["project", "add", "--title", title, dir]);
  return /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(`${result.out}${result.err}`)?.[0] ?? null;
}

// --- Settings ---------------------------------------------------------------------------------------------

export const readSettings = (): T3Settings => JSON.parse(readFileSync(SETTINGS, "utf8")) as T3Settings;

const ofTeam = (entry: ProviderInstance | undefined, team: string): boolean =>
  (entry?.environment ?? []).some((variable) => variable.name === "A6G_TEAM" && variable.value === team);
export const SETUP_SCRIPT = "a6g-setup";

// The settings with the team's provider instances (those whose A6G_TEAM is the team) replaced, and the factory's
// own settings for the project. Everything of the person's own stays: their other instances, the project's other
// scripts, its default model and the global settings.
export function withTeam(
  settings: T3Settings,
  {
    team,
    instances,
    project,
    setup,
    branchPrefix,
  }: { team: string; instances: Record<string, ProviderInstance>; project: string; setup: string | null; branchPrefix: string }
): T3Settings {
  const next: T3Settings = structuredClone(settings);
  const previous = next.providerInstances ?? {};
  next.providerInstances = { ...Object.fromEntries(Object.entries(previous).filter(([, entry]) => !ofTeam(entry, team))), ...instances };
  const overrides: Record<string, unknown> = { ...(next.projectSettingsOverrides?.[project] ?? {}) };
  // Earlier versions made the planner the project's default model, so a thread opened by hand ran as a planner.
  const selection = overrides["defaultModelSelection"] as { instanceId?: unknown } | null | undefined;
  const id = typeof selection?.instanceId === "string" ? selection.instanceId : "";
  if (id && (Object.hasOwn(instances, id) || ofTeam(previous[id], team))) delete overrides["defaultModelSelection"];
  Object.assign(overrides, {
    defaultRuntimeMode: "full-access",
    defaultThreadEnvMode: "local",
    newWorktreesStartFromOrigin: false,
    branchNamingMode: "static",
    branchNamePrefix: branchPrefix,
    sidebarAutoSettleOnMerge: false,
    continueThreadsAfterServerUpdate: true,
    // The factory removes members' worktrees itself, keeping any that hold work no branch has (a6g status lists them).
    worktreeCleanup: { mode: "off" },
  });
  // The project's scripts as T3 resolves them (its own list, else the older per-project list, else the defaults),
  // with only the factory's entry changed.
  const legacy = next.projectSettingsFolded ? undefined : next.projectScriptOverrides?.[project];
  const scripts = (overrides["defaultProjectScripts"] as ProjectScript[] | undefined) ?? legacy ?? next.defaultProjectScripts ?? [];
  const ours: ProjectScript | null = setup
    ? { id: SETUP_SCRIPT, name: "Install dependencies", command: setup, icon: "configure", runOnWorktreeCreate: true, async: false }
    : null;
  const at = scripts.findIndex((script) => script.id === SETUP_SCRIPT);
  if (ours || at >= 0) {
    const others = scripts.filter((script) => script.id !== SETUP_SCRIPT);
    // In its old place, or first, so dependencies are installed before anything else runs in a new worktree.
    const changed = ours ? [...others.slice(0, Math.max(at, 0)), ours, ...others.slice(Math.max(at, 0))] : others;
    overrides["defaultProjectScripts"] = changed;
    next.projectScriptOverrides = { ...(next.projectScriptOverrides ?? {}), [project]: changed };
  }
  next.projectSettingsOverrides = { ...(next.projectSettingsOverrides ?? {}), [project]: overrides };
  return next;
}

// A read-modify-write of T3's settings: one a6g command at a time (a lock in ~/.a6g), and written only if T3 itself
// hasn't changed the file since it was read; otherwise the change is made again on what T3 wrote. A backup of the
// previous file stays beside it.
function updateSettings(change: (settings: T3Settings) => T3Settings): T3Settings {
  const slot = join(A6G_HOME, "locks", "t3-settings");
  const until = Date.now() + 30_000;
  let token = takeSlot(slot, "a6g: T3 Code's settings");
  while (!token && Date.now() < until) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    token = takeSlot(slot, "a6g: T3 Code's settings");
  }
  if (!token) throw new Error(`another a6g command held T3 Code's settings for 30 s (${slot}); try again`);
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const before = readFileSync(SETTINGS, "utf8");
      const next = change(JSON.parse(before) as T3Settings);
      if (readFileSync(SETTINGS, "utf8") !== before) continue;
      writeFileAtomic(`${SETTINGS}.bak-a6g`, before);
      writeFileAtomic(SETTINGS, `${JSON.stringify(next, null, 2)}\n`);
      // T3 Code reloads the file and may write its own copy at any moment: once it has had a moment, the change must
      // still be there (change is idempotent: applying it again changes nothing), or it's made again.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      const after = JSON.parse(readFileSync(SETTINGS, "utf8")) as T3Settings;
      if (isDeepStrictEqual(change(structuredClone(after)), after)) return next;
    }
    throw new Error(`T3 Code kept changing ${SETTINGS} while a6g wrote it; try again`);
  } finally {
    releaseSlot(slot, token);
  }
}

export function writeTeam(options: {
  team: string;
  instances: Record<string, ProviderInstance>;
  project: string;
  setup: string | null;
  branchPrefix: string;
}): void {
  updateSettings((settings) => withTeam(settings, options));
}

export function removeInstances(team: string): number {
  // Counted the first time: updateSettings applies the change again to check it held.
  let removed: number | null = null;
  updateSettings((settings) => {
    const before = settings.providerInstances ?? {};
    const providerInstances = Object.fromEntries(Object.entries(before).filter(([, entry]) => !ofTeam(entry, team)));
    removed ??= Object.keys(before).length - Object.keys(providerInstances).length;
    return { ...settings, providerInstances };
  });
  return removed ?? 0;
}

// A provider instance: one per role. T3 tokenises launchArgs with quotes, passes --append-system-prompt-file's
// text into the system prompt after its own runtime instructions, and the rest to Claude Code as flags. homePath is
// the subscription's Claude Code config folder (lib/subscriptions.ts), null for this Mac's own login.
export function instance({
  displayName,
  launchArgs,
  environment,
  compactAt,
  homePath,
  binaryPath,
}: {
  displayName: string;
  launchArgs: string;
  environment: Record<string, string | number>;
  compactAt?: number | null | undefined;
  homePath?: string | null | undefined;
  // What T3 Code starts in place of claude (a member's container: lib/sandbox/launch.ts).
  binaryPath?: string | null | undefined;
}): ProviderInstance {
  return {
    driver: "claudeAgent",
    displayName,
    enabled: true,
    environment: Object.entries(environment).map(([name, value]) => ({ name, value: String(value), sensitive: false })),
    config: {
      launchArgs,
      ...(compactAt ? { autoCompactWindow: String(compactAt) } : {}),
      ...(homePath ? { homePath } : {}),
      ...(binaryPath ? { binaryPath } : {}),
    },
  };
}

// A team's instances on this machine, by role (A6G_ROLE): each one's id and the config folder its Claude runs on
// (null: this Mac's own login). Null when T3's settings can't be read.
export function teamInstances(
  team: string,
  settings?: T3Settings
): Record<string, { id: string; homePath: string | null; compactAt: number | null }> | null {
  let read: T3Settings;
  try {
    read = settings ?? readSettings();
  } catch {
    return null;
  }
  const found: Record<string, { id: string; homePath: string | null; compactAt: number | null }> = {};
  for (const [id, entry] of Object.entries(read.providerInstances ?? {})) {
    if (!ofTeam(entry, team)) continue;
    const role = (entry.environment ?? []).find((variable) => variable.name === "A6G_ROLE")?.value;
    const home = entry.config?.homePath;
    // The window its context is compacted in (the planner's: lib/room.ts), null when T3 Code is left to its own.
    const compactAt = Number(entry.config?.autoCompactWindow);
    if (role)
      found[role] = {
        id,
        homePath: typeof home === "string" && home.trim() ? home : null,
        compactAt: Number.isFinite(compactAt) && compactAt > 0 ? compactAt : null,
      };
  }
  return found;
}

// The settings with each named role's instance of the team running on `homes[role]` (null: this Mac's own login);
// nothing else changes, but that one on another route than a subscription starts through that route's launcher, and one
// that leaves it doesn't (lib/routes.ts). A member in a container keeps what starts its container.
export function withHomes(
  settings: T3Settings,
  team: string,
  homes: Record<string, string | null>,
  routes?: { launcher: string; folders: string[] }
): T3Settings {
  const next: T3Settings = structuredClone(settings);
  for (const entry of Object.values(next.providerInstances ?? {})) {
    if (!ofTeam(entry, team)) continue;
    const role = (entry.environment ?? []).find((variable) => variable.name === "A6G_ROLE")?.value;
    if (!role || !Object.hasOwn(homes, role)) continue;
    const { homePath: _old, ...config } = entry.config ?? {};
    const home = homes[role];
    entry.config = home ? { ...config, homePath: home } : config;
    if (!routes) continue;
    if (home && routes.folders.includes(home)) entry.config["binaryPath"] ??= routes.launcher;
    else if (entry.config["binaryPath"] === routes.launcher) delete entry.config["binaryPath"];
  }
  return next;
}

export function setHomes(team: string, homes: Record<string, string | null>, routes?: { launcher: string; folders: string[] }): void {
  updateSettings((settings) => withHomes(settings, team, homes, routes));
}

// --- Contract ---------------------------------------------------------------------------------------------

// What this version of the factory needs from T3 Code. Each problem is a sentence a person can act on.
export function contract(): string[] {
  const problems: string[] = [];
  const version = installedVersion();
  if (!version) return ["T3 Code's CLI (t3) isn't on PATH: install T3 Code (https://github.com/pingdotgg/t3code)"];
  if (!satisfies(version, SUPPORTED))
    problems.push(
      `T3 Code ${version} is outside the range this factory supports (${SUPPORTED}); upgrade Anything Factory, or adjust lib/t3.ts and the range`
    );
  if (!existsSync(DB)) problems.push(`T3 Code's database isn't at ${DB}`);
  else {
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const rows = query<{ name: string }>(`pragma table_info(${table})`);
      if (!rows?.length) problems.push(`T3 Code's database has no ${table} table`);
      else for (const column of columns) if (!rows.some((row) => row.name === column)) problems.push(`T3 Code's ${table} has no ${column} column`);
    }
  }
  const help = t3(["thread", "--help"]).out;
  for (const command of ["start", "send", "show"]) if (!new RegExp(`\\b${command}\\b`).test(help)) problems.push(`t3 thread ${command} is missing`);
  if (!existsSync(SETTINGS)) problems.push(`T3 Code's settings aren't at ${SETTINGS}`);
  return problems;
}
