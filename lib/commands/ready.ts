// a6g ready: whether a team's app is finished, line by line, from what the factory recorded itself (lib/ready.ts).
//
//   a6g ready [<team>|<checkout>] [--level preview|launch|enterprise] [--json]
//                                where every line stands; exits 0 only when each is shown, or left out with a reason
//   a6g ready --check [--line <id>]   runs the checks the operator registered and records what each showed (the planner)
//   a6g ready --file             files each open line as a task, once (the planner)
//   a6g ready --init [--kind web-app|site|api]   the operator's: a .a6g/app.json to fill in
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { securityFiles } from "../blast.ts";
import { type LoadedTeam, loadTeam, type Team } from "../config.ts";
import { criteriaNow, hollowTests, readTests, testsIn } from "../criteria.ts";
import { readEvidence, writeEvidence } from "../evidence.ts";
import { readHarness } from "../harness.ts";
import { acquire } from "../lock.ts";
import { auditedNow, auditKey, licencesNow } from "../packages.ts";
import { checkoutAt, defaultRunDir, findHome, readRegistry, stateDir } from "../paths.ts";
import {
  type App,
  APP_KINDS,
  APP_SCHEMA,
  appFile,
  type AppKind,
  type AppLevel,
  CHECK_MIN,
  counted,
  type Facts,
  GROUPS,
  isReady,
  journeysIn,
  LEVEL_WORDS,
  LEVELS,
  forTeam,
  linesToFile,
  loadApp,
  type Standing,
  standings,
  type State,
  sweepFile,
} from "../ready.ts";
import { leaksInTree, leakWords } from "../secrets.ts";
import { inTeam, operatorOnly } from "../session.ts";
import { ACCESS_TAG, journeysOf, passed, type SuiteRecord } from "../suite.ts";
import { addTask } from "../tasks/add.ts";
import { isWhole, notWhole, seatsFor, seatsOf } from "../tasks/journey.ts";
import { landedAt, OPERATOR, type Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { gitOk, parseArgs, readJson, teamEnv, text, writeJson } from "../util.ts";
import { ofTheApp, readWalks, statesSeen, unseenStates, walked } from "../walks.ts";
import { notRun, statesUnproven, suiteHistory, unprovenIn } from "./e2e.ts";
import { holdingApp, pagesNow } from "./pages.ts";

const USAGE =
  "usage: a6g ready [<team>|<checkout>] [--level preview|launch|enterprise] [--json] | --check [--line <id>] | --file | --init [--kind web-app|site|api]";
const FLAGS = ["level", "json", "check", "line", "file", "init", "kind"];

// The folder of the team named, or the one this runs in.
export function homeOf(named: string | undefined, usage: string): string {
  if (!named) {
    const here = findHome();
    if (here) return here;
    throw new Error(`no team here; name one\n${usage}`);
  }
  const entry = readRegistry(named);
  if (entry) return entry.home;
  const folder = checkoutAt(named);
  if (folder) return folder;
  throw new Error(`no team ${named}, and no .a6g/team.json in it as a folder\n${usage}`);
}

const runDirOf = (team: LoadedTeam): string => (process.env.A6G_RUN ? resolve(process.env.A6G_RUN) : defaultRunDir(team.name));
async function tasksOf(home: string, team: LoadedTeam): Promise<Task[] | null> {
  if (team.board.type !== "tasks") return null;
  const store = await openTeamStore(team, runDirOf(team), home);
  try {
    return await store.tasks.all();
  } finally {
    await store.close();
  }
}

// The team's own notes (.a6g/*.md) and the checklist itself change nothing a check looked at.
const NOTES = /^\.a6g\/(?:[^/]+\.md|app\.json)$/;
const MAX = 256 * 1024 * 1024;

// Where journeys are whole (team.json journeys.whole), each one's panel stands for its walks, walkers first, and the
// tests of every state in its record for the states it was seen in.
function wholeNow(team: Team, tasks: Task[], latest: SuiteRecord | null): Pick<Facts, "walks" | "states"> {
  const journeys = journeysIn(tasks);
  const kept = journeys.filter(isWhole);
  const without = journeys.filter((j) => !isWhole(j)).map((j) => `journey ${j.id} keeps no record of who is in it, so no panel uses it`);
  const seats = seatsOf(Object.keys(team.roles));
  // The journey its panel saw longest ago says how old this is.
  const last =
    kept
      .flatMap(
        (j) =>
          j.journey.verdicts
            .map((v) => v.at)
            .sort()
            .at(-1) ?? []
      )
      .sort()[0] ?? null;
  return {
    walks: {
      problems: [
        ...(team.roles["walker"] ? [] : ['the team has no walker: "walker": {} in team.json, then a6g register']),
        ...without,
        ...kept.flatMap((j) => notWhole(j, tasks, seatsFor(j, seats)) ?? []),
      ],
      at: last,
      shown: "every journey's panel used it and passed it, a walker for each person in it first",
    },
    states: {
      problems: latest?.ran
        ? [...without, ...kept.flatMap((j) => statesUnproven(latest, j) ?? [])]
        : ["no run of the suite says which states are tested: a6g e2e run"],
      at: latest?.at ?? null,
      shown: "every state in every journey's record has a test that passes",
    },
  };
}
// How the team's journeys were walked, and the states each was seen in; null for both when walks are off.
function walksNow(home: string, app: App, tasks: Task[]): Pick<Facts, "walks" | "states"> {
  if (!app.walks) return { walks: null, states: null };
  const walks = readWalks(home);
  const journeys = journeysIn(tasks);
  const contains = (a: string, b: string): boolean => gitOk(home, "merge-base", "--is-ancestor", a, b);
  const each = journeys.map((journey) => walked(journey, tasks, walks, contains));
  const merged = ofTheApp(walks, contains);
  const at = each.flatMap(({ last }) => last?.endedAt ?? []).sort()[0] ?? null;
  // The states' own date is the oldest look anything rests on.
  const looked = journeys.flatMap(({ id }) => Object.values(statesSeen(id, merged)).flatMap((when) => when ?? [])).sort()[0] ?? null;
  const unseen = journeys.flatMap(({ id }) => {
    const states = unseenStates(id, merged);
    return states.length ? [`journey ${id} not seen ${states.join(", ")}`] : [];
  });
  return { walks: { problems: each.flatMap(({ missing }) => missing ?? []), at }, states: { problems: unseen, at: looked } };
}

// The tests, against what the app checklist asks of them: one for each criterion, an assertion in each, and Safari on a
// phone for each journey.
function testsNow(home: string, app: App, tasks: Task[], latest: SuiteRecord | null): Pick<Facts, "criteria" | "hollow" | "phoneSafari"> {
  const { suite, elsewhere } = readTests(
    home,
    (latest?.specs ?? []).map((spec) => spec.file)
  );
  // A rejected task's criteria are nobody's; one that isn't built yet has none to show yet.
  const due = tasks.filter((t) => t.criteria?.length && (t.kind === "journey" ? t.status !== "rejected" : t.status === "done"));
  const criteria = criteriaNow(due, latest, elsewhere);
  const when = { commit: latest?.commit ?? null, at: latest?.at ?? null };
  const safari = latest?.phoneSafari ?? [];
  const missing = !latest?.ran
    ? [latest ? `the suite didn't run: ${notRun(latest)}` : "the suite hasn't run"]
    : !latest.phoneSafari
      ? ["the newest run was made before it was asked for"]
      : !safari.length
        ? ["the suite's configuration has no project for it (WebKit, as an iPhone)"]
        : journeysIn(tasks).flatMap(({ id }) => {
            const own = latest.specs.filter((spec) => safari.includes(spec.project) && journeysOf(spec).includes(id));
            const failing = own.filter((spec) => !passed(spec));
            return !own.length
              ? [`journey ${id} has no test that runs on it`]
              : failing.length
                ? [`journey ${id}: ${failing[0]?.title} doesn't pass on it`]
                : [];
          });
  return {
    criteria: {
      count: criteria.length,
      tasks: new Set(criteria.map((c) => c.task)).size,
      problems: criteria.flatMap((c) => (c.missing ? [`#${c.task}.${c.n} (${c.text.slice(0, 60)}): ${c.missing}`] : [])),
      ...when,
    },
    hollow: readHarness(home).harness?.e2e
      ? { tests: testsIn(suite), problems: hollowTests(suite).map(({ path, line, title }) => `${path}:${line} "${title}"`) }
      : null,
    phoneSafari: app.phoneSafari ? { problems: missing, ...when } : null,
  };
}

// Everything the lines' sources read, once.
export async function gather(home: string, team: LoadedTeam, app: App, now = Date.now()): Promise<Facts> {
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: MAX, stdio: ["ignore", "pipe", "pipe"] });
  const head = git("rev-parse", "HEAD").trim();
  const changed = (commit: string): string[] | null => {
    try {
      return git("diff", "--name-only", "--no-renames", "-z", commit, head).split("\0").filter(Boolean);
    } catch {
      return null;
    }
  };
  const known = new Map<string, boolean>([[head, true]]);
  const current = (commit: string): boolean => {
    const before = known.get(commit);
    if (before !== undefined) return before;
    const same = changed(commit)?.every((file) => NOTES.test(file)) ?? false;
    known.set(commit, same);
    return same;
  };
  const tasks = await tasksOf(home, team);
  const state = stateDir(home);

  const latest = suiteHistory(home)[0] ?? null;
  const at = latest ? { commit: latest.commit, at: latest.at } : null;
  const failed = latest?.specs.filter((spec) => spec.outcome === "failed").map((spec) => `${spec.id} fails`) ?? [];
  const unproven = latest?.ran ? journeysIn(tasks ?? []).flatMap((journey) => unprovenIn(latest, journey.id) ?? []) : [];
  const access = latest?.ran ? latest.specs.filter((spec) => spec.tags.includes(ACCESS_TAG)) : [];

  const swept = readJson<{ verdict: string; sha: string; at: string; note?: string } | null>(sweepFile(home), null);
  const since = swept ? changed(swept.sha) : null;
  const audited = team.security.audit
    ? auditedNow(home, state, team.security.audit === "all")
    : { problems: ["the package audit is off (team.json security.audit): register a check for this line"], at: null, named: [] };
  const open = (tasks ?? []).filter((t) => t.body.includes("(a6g: audit:") && t.status !== "done" && t.status !== "rejected");
  // What the audit named and nobody has settled: filed or not (only a few are at a time), and closed or not, since the
  // lockfile it named it in is the one that ships. Only a finding turned down says a package can stay, for the
  // advisories it was about.
  const unfiled = audited.named.filter(({ lockfile, name, advisories }) => {
    const about = (tasks ?? []).filter((t) => t.body.includes(`(a6g: ${auditKey(lockfile, name)})`));
    return !about.some((t) => open.includes(t) || (t.status === "rejected" && advisories.every((advisory) => t.body.includes(advisory))));
  });
  const pages = pagesNow(home, team);
  return {
    now,
    head,
    current,
    landed: (task) => landedAt(task, (sha) => spawnSync("git", ["merge-base", "--is-ancestor", sha, head], { cwd: home }).status === 0),
    tasks,
    journeys: latest && at ? { problems: latest.ran ? [...unproven, ...failed] : [`the suite didn't run: ${notRun(latest)}`], ...at } : null,
    access: at ? { tests: access.length, failing: access.filter((spec) => !passed(spec)).map((spec) => spec.title), ...at } : null,
    ...(team.journeys.whole ? wholeNow(team, tasks ?? [], latest) : walksNow(home, app, tasks ?? [])),
    ...testsNow(home, app, tasks ?? [], latest),
    weight: app.budgets ? { problems: pages.speed, at: pages.at } : null,
    secrets: leaksInTree(git, head).map(leakWords),
    sweep: swept
      ? {
          verdict: swept.verdict,
          commit: swept.sha,
          at: swept.at,
          note: swept.note ?? "",
          changedSince: since ? securityFiles(team.security, since) : ["the commit it was of isn't in this checkout"],
        }
      : null,
    packages: {
      problems: [...open.map((t) => `#${t.id} ${t.title}`), ...unfiled.map(({ lockfile, name }) => `${name}, in ${lockfile}`), ...audited.problems],
      at: audited.at,
    },
    licences: licencesNow(home, app.licences.allow, team.security.audit === "all"),
    pages: { problems: pages.checks, pages: pages.pages, at: pages.at },
    ux: { problems: pages.ux, pages: pages.pages, at: pages.uxAt },
    evidence: (line) => readEvidence(home, line),
  };
}

const MARK: Record<State, string> = { proven: "ok", open: "open", stale: "stale", person: "person", "left out": "out" };
function print(team: LoadedTeam, app: App, lines: Standing[], level: AppLevel): void {
  const count = counted(lines);
  const shown = lines.length - count["left out"];
  console.info(
    `${team.title}: ${isReady(lines) ? "ready" : "not ready"} for ${level}, ${LEVEL_WORDS[level]}: ${count.proven} of ${shown} lines shown${
      count.stale ? `, ${count.stale} gone stale` : ""
    }${count.person ? `, ${count.person} waiting for a person` : ""}${count["left out"] ? `, ${count["left out"]} left out` : ""}`
  );
  if (app.finish) console.info(`The finish line holds ${app.finish}.`);
  for (const [group, title] of Object.entries(GROUPS)) {
    const here = lines.filter((line) => line.group === group);
    if (!here.length) continue;
    console.info(`\n${title}`);
    for (const line of here) {
      console.info(`  ${MARK[line.state].padEnd(6)} ${line.id.padEnd(16)} ${line.title}`);
      console.info(`  ${"".padEnd(23)} ${line.what}`);
      if (line.needs) console.info(`  ${"".padEnd(23)} Takes: ${line.needs}`);
    }
  }
}

// The finish line's part (a6g finish, a6g complete): null when the checklist holds no level, 0 when it's reached, and
// otherwise 1 with what's missing.
export async function levelHeld(home: string, team: LoadedTeam): Promise<number | null> {
  const found = loadApp(home);
  if (!found?.finish) return null;
  const app = forTeam(found, team);
  const lines = standings(app, await gather(home, team, app), found.finish);
  if (isReady(lines)) {
    console.info(`ready: every line for ${app.finish} is shown`);
    return 0;
  }
  const missing = lines.filter((line) => line.state !== "proven" && line.state !== "left out");
  console.info(
    `ready: not ready for ${app.finish} (${missing.length}):\n${missing.map((line) => `- ${line.id}: ${line.title}: ${line.state === "open" ? "" : `${line.state}: `}${line.what}`).join("\n")}`
  );
  return 1;
}

// Runs the checks the operator registered (or one line's), each in the team's checkout at its head, and records what
// each showed. Holding the app: a check may ask it something, and a merge would restart it.
async function runChecks(home: string, team: LoadedTeam, app: App, only: string | undefined): Promise<number> {
  const checks = Object.entries(app.lines).filter(([id, line]) => line.check && !line.leftOut && (!only || id === only));
  if (!checks.length) {
    console.error(only ? `ready: ${only} has no check registered in .a6g/app.json` : "ready: .a6g/app.json registers no check");
    return 2;
  }
  const git = (...args: string[]): string => execFileSync("git", args, { cwd: home, encoding: "utf8" }).trim();
  if (git("rev-parse", "--abbrev-ref", "HEAD") !== team.branch) {
    console.error(`ready: checks are recorded only on ${team.branch}, in the team's checkout`);
    return 2;
  }
  // What a check shows is of the commit it's recorded at, so the checkout holds nothing else: not an edit nobody
  // committed, nor a new file. The team's notes change nothing a check looks at.
  const unsaved = (): string[] =>
    execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"], { cwd: home, encoding: "utf8", maxBuffer: MAX })
      .split("\0")
      .map((entry) => entry.slice(3))
      .filter((path) => path && !NOTES.test(path));
  const loose = unsaved();
  if (loose.length) {
    console.error(
      `ready: the checkout has changes that aren't committed (${loose.slice(0, 5).join(", ")}), so a check would show something that isn't in the commit: commit them or put them back first`
    );
    return 2;
  }
  const gate = await acquire(home, "gate", { slots: team.gate.concurrency, waitMin: 60, holder: "ready --check" });
  if (!gate) throw new Error("every gate slot stayed busy for 60 minutes; try again");
  let failing = 0;
  try {
    for (const [id, line] of checks) {
      const commit = git("rev-parse", "HEAD");
      const ran = await holdingApp(home, "ready --check", async () =>
        spawnSync("sh", ["-c", line.check ?? ""], {
          cwd: home,
          encoding: "utf8",
          timeout: (line.timeoutMin ?? CHECK_MIN) * 60_000,
          maxBuffer: MAX,
          env: teamEnv(),
          stdio: ["ignore", "pipe", "pipe"],
        })
      );
      const edited = git("diff", "--name-only", "--no-renames", "-z", "HEAD")
        .split("\0")
        .some((path) => path && !NOTES.test(path));
      if (git("rev-parse", "HEAD") !== commit || edited) {
        console.info(`  ${id}: the checkout moved while its check ran, so it shows nothing: run it again`);
        failing++;
        continue;
      }
      const said = `${ran.stdout ?? ""}\n${ran.stderr ?? ""}`.trim().split("\n").filter(Boolean);
      const late = (ran.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
      const ok = ran.status === 0;
      const last = said.at(-1)?.slice(0, 200) ?? "";
      const what = ok
        ? last || "its check passed"
        : late
          ? `its check ran past ${line.timeoutMin ?? CHECK_MIN} minutes`
          : `its check failed: ${last || `exit ${ran.status ?? "?"}`}`;
      writeEvidence(home, {
        line: id,
        ok,
        what,
        at: new Date().toISOString(),
        commit,
        by: "check",
        check: line.check ?? "",
        ...(said.length > 1 ? { detail: said.slice(-10).join("\n").slice(-2000) } : {}),
      });
      if (!ok) failing++;
      console.info(`  ${ok ? "ok" : "FAIL"} ${id}: ${what}`);
    }
  } finally {
    gate();
  }
  return failing ? 1 : 0;
}

async function fileLines(home: string, team: LoadedTeam, app: App, lines: Standing[]): Promise<number> {
  if (team.board.type !== "tasks") {
    console.error("ready: this team keeps its work on GitHub issues, which --file doesn't write to");
    return 2;
  }
  const who = process.env.A6G_ROLE || OPERATOR;
  const store = await openTeamStore(team, runDirOf(team), home);
  try {
    const { file, kept } = linesToFile(app, lines, await store.tasks.all());
    for (const { line, title, kind, severity, body } of file) {
      const task = await addTask(store, team.name, { title, kind, severity, body, line }, who);
      console.info(`  #${task.id} ${task.status}: ${title}`);
    }
    for (const { line, why } of kept) console.info(`  ${line}: not filed: ${why}`);
    console.info(`ready: ${file.length} filed${file.length ? "; shape and score each like any proposal" : ""}`);
    return 0;
  } finally {
    await store.close();
  }
}

export async function ready(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["json", "check", "file", "init"] });
  const odd = Object.keys(options).find((key) => !FLAGS.includes(key));
  const asked = text(options["level"]);
  if (positional.length > 1 || odd || (options["level"] !== undefined && !(LEVELS as readonly string[]).includes(asked ?? ""))) {
    console.error(odd ? `ready: --${odd} isn't an option\n${USAGE}` : USAGE);
    return 2;
  }
  const home = homeOf(positional[0], USAGE);
  const file = appFile(home);
  if (options["init"]) {
    operatorOnly("ready --init");
    const kind = text(options["kind"]) ?? "web-app";
    if (!(kind in APP_KINDS)) {
      console.error(USAGE);
      return 2;
    }
    if (existsSync(file)) {
      console.error(`ready: ${file} is there already; a6g ready says where its lines stand`);
      return 2;
    }
    writeJson(file, { $schema: APP_SCHEMA, kind: kind as AppKind, level: asked ?? "launch", lines: {} });
    console.info(
      `ready: wrote ${file}. a6g ready now says where the app stands. In it: "level" to aim for, "lines" to leave out ({"leftOut": "why"}) or give a check of your own, and "finish": "<level>" to have the finish line hold one. Commit it.`
    );
    return 0;
  }
  const found = loadApp(home);
  if (!found) {
    console.error(`ready: this team has no app checklist (${relative(process.cwd(), file) || file}); a6g ready --init starts one (the operator's)`);
    return 2;
  }
  const team = loadTeam(home, { strict: false });
  const app = forTeam(found, team);
  if (options["check"] || options["file"]) {
    // Belt and braces with the guard: on a team, both are the planner's.
    if (inTeam() && process.env.A6G_ROLE !== "planner") {
      console.error("ready: only the planner runs the registered checks and files the open lines");
      return 2;
    }
  }
  if (options["check"]) return runChecks(home, team, app, text(options["line"]));
  const level = (asked as AppLevel | undefined) ?? app.level;
  const facts = await gather(home, team, app);
  const lines = standings(app, facts, level);
  if (options["file"]) return fileLines(home, team, app, lines);
  if (options["json"])
    console.info(
      JSON.stringify(
        { team: team.name, kind: app.kind, level, finish: app.finish, ready: isReady(lines), commit: facts.head, counts: counted(lines), lines },
        null,
        2
      )
    );
  else print(team, app, lines, level);
  return isReady(lines) ? 0 : 1;
}
