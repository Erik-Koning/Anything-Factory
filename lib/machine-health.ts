// How this machine is, as its report to the web app says it (lib/fleet.ts MachineHealth): T3 Code's and Claude Code's
// versions against the ranges this factory supports, since when T3 Code hasn't answered the watchdog, the watchdog's
// own job, the Docker engine of each team that needs one, what a6g doctor found last, and what a project started from the
// app needs here.
//
// Doctor takes a while (it starts a browser, asks GitHub, reads every team), so a report never runs it: the watchdog
// starts it at most hourly, as a process of its own that never holds up a run (startDoctor), and every run of doctor,
// the operator's at the terminal too, keeps what it found in ~/.a6g/doctor.json, where the next report reads it. Its
// lines go as doctor said them, cut short, with the home folder as ~ and nothing a page can't show (lib/untrusted.ts).
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { claudeCodeVersion } from "./claude-code.ts";
import * as docker from "./docker.ts";
import type { MachineEngine, MachineHealth, ReadyCheck } from "./fleet.ts";
import { REPORT_LIMITS } from "./fleet.ts";
import { A6G_HOME, entryOf, FACTORY_ROOT, PACKAGE, type RegistryEntry } from "./paths.ts";
import { accounts, describeWait, gate, subscriptionLimits, subscriptionState } from "./subscriptions.ts";
import * as t3 from "./t3.ts";
import { hasUri } from "./tasks/mongoUri.ts";
import { plain } from "./untrusted.ts";
import { readJson, writeJson } from "./util.ts";

export const DOCTOR_FILE = join(A6G_HOME, "doctor.json");
// How often the watchdog has doctor look the machine over, and when it last started it.
export const DOCTOR_EVERY_MIN = 60;
const DOCTOR_STARTED = join(A6G_HOME, ".stamp-doctor");
// Since when T3 Code hasn't answered the watchdog: written when it first doesn't, removed once it does.
export const T3_DOWN = join(A6G_HOME, ".t3-down-since");

// One of doctor's findings: how bad, and what it says.
export type Finding = ["ok" | "warn" | "FAIL", string];

// A line of the machine's own, as a page may show it: one plain line, the home folder as ~, at most `max` characters.
export function shortLine(text: string, max: number = REPORT_LIMITS.finding, home = homedir()): string {
  const line = plain(home ? text.split(home).join("~") : text)
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

// Keeps what a run of doctor found, its failures and warnings, for the next report.
export function saveFindings(found: Finding[], at = new Date()): void {
  const lines = (level: Finding[0]): string[] =>
    found
      .filter(([l]) => l === level)
      .map(([, text]) => shortLine(text))
      .slice(0, REPORT_LIMITS.findings);
  writeJson(DOCTOR_FILE, { at: at.toISOString(), version: PACKAGE.version, fails: lines("FAIL"), warns: lines("warn") });
}

// What doctor found when it last ran, as the report carries it; null before it has, or when the file isn't its.
export function lastFindings(): MachineHealth["doctor"] {
  try {
    const saved = readJson<Record<string, unknown>>(DOCTOR_FILE);
    if (!saved || typeof saved["at"] !== "string" || Number.isNaN(Date.parse(saved["at"])) || typeof saved["version"] !== "string") return null;
    const lines = (value: unknown): string[] =>
      Array.isArray(value)
        ? value
            .filter((line): line is string => typeof line === "string")
            .map((line) => shortLine(line))
            .slice(0, REPORT_LIMITS.findings)
        : [];
    return { at: saved["at"], version: saved["version"], fails: lines(saved["fails"]), warns: lines(saved["warns"]) };
  } catch {
    return null;
  }
}

const minutesSince = (path: string, now: number): number => (existsSync(path) ? (now - statSync(path).mtimeMs) / 60_000 : Number.POSITIVE_INFINITY);

// Whether doctor is due a look: none started within DOCTOR_EVERY_MIN, and none found anything within it either (the
// operator's own run counts).
export function doctorDue(now = Date.now()): boolean {
  if (minutesSince(DOCTOR_STARTED, now) < DOCTOR_EVERY_MIN) return false;
  const last = lastFindings();
  return !last || last.version !== PACKAGE.version || now - Date.parse(last.at) >= DOCTOR_EVERY_MIN * 60_000;
}

// Starts `a6g doctor --quiet` as a process of its own, on this version of the factory, its output in doctor.log: the
// watchdog's run goes on without waiting for it. A6G_SKIP_DOCTOR=1 starts none (the tests).
export function startDoctor(): boolean {
  if (process.env.A6G_SKIP_DOCTOR === "1") return false;
  writeFileSync(DOCTOR_STARTED, "");
  const out = openSync(join(A6G_HOME, "doctor.log"), "w");
  try {
    spawn(process.execPath, [entryOf(FACTORY_ROOT), "doctor", "--quiet"], {
      cwd: A6G_HOME,
      detached: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, A6G_HANDED_OVER: "1" },
    })
      .on("error", () => {})
      .unref();
  } finally {
    closeSync(out);
  }
  return true;
}

// Notes whether T3 Code answered the watchdog: the first time it doesn't, when; once it does, nothing.
export function noteT3(answered: boolean, now = new Date()): void {
  if (answered) rmSync(T3_DOWN, { force: true });
  else if (!existsSync(T3_DOWN)) writeFileSync(T3_DOWN, now.toISOString());
}
function t3DownSince(): string | null {
  try {
    const since = readFileSync(T3_DOWN, "utf8").trim();
    return Number.isNaN(Date.parse(since)) ? new Date(statSync(T3_DOWN).mtimeMs).toISOString() : since;
  } catch {
    return null;
  }
}

// Notes how the watchdog's last look for projects asked of this machine went, in the task database: null when it read them,
// or what went wrong, without its address, which holds a password.
const DATABASE_FILE = join(A6G_HOME, "orders", "database.json");
export function noteDatabase(problem: string | null, now = new Date()): void {
  mkdirSync(dirname(DATABASE_FILE), { recursive: true });
  writeJson(DATABASE_FILE, { at: now.toISOString(), problem: problem?.replace(/mongodb(\+srv)?:\/\/\S+/g, "(MongoDB)") ?? null });
}

// What a project asked for on the app needs here, for the report. The first two say whether this machine sees an ask at
// all; the rest, whether a start gets through. Nothing's asked of the network: the database is as the watchdog found it,
// and isn't spoken of before that.
export function readyChecks({
  watchdog,
  claude,
  t3: t3Version,
}: {
  watchdog: MachineHealth["watchdog"];
  claude: string | null;
  t3: string | null;
}): ReadyCheck[] {
  const ready = (id: string): ReadyCheck => ({ id, state: "ready", said: null, command: null });
  const stop = (id: string, said: string, command: string | null): ReadyCheck => ({ id, state: "stop", said: shortLine(said), command });
  const connected = hasUri();
  const looked = connected ? readJson<{ problem: string | null } | null>(DATABASE_FILE, null) : null;
  const names = accounts().map((account) => account.name);
  const [state, limits] = [subscriptionState(), subscriptionLimits()];
  const gates = names.map((name) => ({ name, ...gate(name, state, limits, names) }));
  // Signed out, or in to another account: that's put right here. One that's used up opens by itself.
  const signIn = gates.find((g) => g.kind === "account");
  return [
    ...(connected
      ? looked
        ? [
            looked.problem === null
              ? ready("database")
              : stop("database", `It couldn't read what's asked of it in the task database when it last looked: ${looked.problem}`, "a6g connect mongo"),
          ]
        : []
      : [stop("database", "It isn't connected to the task database, where projects are asked for, so it sees no ask.", "a6g connect mongo")]),
    watchdog.installed ? ready("watchdog") : stop("watchdog", "Its watchdog isn't running, and nothing else there sees an ask.", "a6g watchdog install"),
    !t3Version
      ? stop("t3", "It has no T3 Code its watchdog can find, which runs a team's agents.", "a6g doctor")
      : t3DownSince()
        ? stop("t3", "T3 Code isn't answering there, and it runs a team's agents.", "t3 service restart")
        : ready("t3"),
    claude ? ready("claude") : stop("claude", "It has no Claude Code its watchdog can find, which sets a team up.", "a6g doctor"),
    gates.some((g) => g.open)
      ? ready("subscriptions")
      : stop(
          "subscriptions",
          `No subscription on it is open: ${gates.map((g) => describeWait({ why: g.why ?? `${g.name} is closed`, until: g.until })).join("; ")}`,
          signIn ? `a6g subscriptions signin ${signIn.name}` : null
        ),
  ];
}

// The Docker engine of each team in `teams` that needs one, asked once per engine; `answers` is lib/docker.ts's, for
// the tests.
export function dockerHealth(
  teams: Pick<RegistryEntry, "name" | "needsDocker" | "docker">[],
  answers: (pin: docker.Pin | null) => boolean = docker.answers
): MachineEngine[] {
  const asked = new Map<string, boolean>();
  return teams
    .filter((team) => team.needsDocker)
    .map((team) => {
      const pin = team.docker ?? null;
      const key = pin?.host ?? "";
      let up = asked.get(key);
      if (up === undefined) asked.set(key, (up = answers(pin)));
      const how = pin ? docker.starter(pin) : null;
      return {
        team: team.name,
        engine: pin ? shortLine(docker.label(pin), REPORT_LIMITS.text) : null,
        answers: up,
        starts: how && "app" in how ? { app: how.app } : how?.command === "colima" ? { colima: how.args[1] ?? "default" } : null,
      };
    });
}

// The machine's health, for its report. `teams` are those whose Docker engine matters now (not paused); `watchdog`
// is the watchdog's word on itself, as only it knows where its job and its last run are.
export function machineHealth({
  teams,
  watchdog,
}: {
  teams: Pick<RegistryEntry, "name" | "needsDocker" | "docker">[];
  watchdog: MachineHealth["watchdog"];
}): MachineHealth {
  const [t3Version, claude] = [t3.installedVersion(), claudeCodeVersion()];
  // Checks that can't be made say nothing, and the rest of its health still goes.
  let ready: ReadyCheck[] | null = null;
  try {
    ready = readyChecks({ watchdog, claude, t3: t3Version });
  } catch {}
  return {
    t3: { version: t3Version, range: t3.SUPPORTED, down: t3DownSince() },
    claude: { version: claude, range: PACKAGE.a6g.claudeCode },
    watchdog,
    docker: dockerHealth(teams),
    doctor: lastFindings(),
    ...(ready ? { ready } : {}),
  };
}
