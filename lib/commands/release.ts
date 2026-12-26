// a6g release: how a team's app reaches people, by the operator's own commands (.a6g/release.json, lib/release/).
//
//   a6g release [--team <team>] [--json]    what's live, the releases and what's up as a preview
//   a6g release status | settings           what's merged and not promoted, and what stops it, with or without a
//                                           release.json (lib/commands/release-status.ts)
//   a6g release show <id>                   one release: what's in it, what it changes, what shows it's ready
//   a6g release prepare [--commit <c>]      the planner's or the releaser's: a record of what's merged since the last one
//   a6g release ready <id> --notes-file <f> [--undo "…"]   the same: its words for people, once what it waits for holds
//   a6g release drop <id> --why "…"         the same
//   a6g release promote <id> [--from <c>]   the operator's: puts it live, watches it, and takes it back if it isn't well
//   a6g release rollback [<id>]             the operator's: takes what's live back to the one before
//   a6g release rollback --to <commit>      the same, on the machine that leads, of what another machine put live
//   a6g release fault [<id>]                what went wrong in the live app; <id> has it whole
//   a6g release fault <id> reproduced --test-file <f> --test-path <p> --run "…" --says "…"   the responder's: a test that
//                                           shows it, which is run here before it's a task
//   a6g release fault <id> unexplained --why "…"   the same: what was tried, and it's a task without one
//   a6g release trust                       the operator's: agree to the scripts that code runs with real keys
//   a6g release watch <id>                  the factory's own: the job that carries a release (lib/release/promote.ts), or
//                                           takes away what a rehearsal left (lib/release/rehearse.ts)
//   a6g release preview <task>              the operator's: puts a task's branch up now, however often code tried
//   a6g release rehearse restore|rollback   the operator's: the practice, now and not at its next turn
//   a6g release collect                     the operator's: reads what came back from the live app, now
//   a6g release down <preview> [--gone]     the operator's: takes a preview down now, or the place a rehearsal left; --gone
//                                           only strikes it off, for one they took away themselves
//   a6g release secret <NAME> [--forget]    the operator's: keeps a secret the file names, its value on standard input
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type LoadedTeam, loadTeam, NO_PREVIEWS } from "../config.ts";
import { messageOperator } from "../dispatcher.ts";
import { sameProcess } from "../lock.ts";
import { defaultRunDir, findHome, readRegistry } from "../paths.ts";
import { UNSIGNED } from "../attest.ts";
import { committedRelease, isUrl, loadRelease, type ReleaseRules, releaseText, resolveRelease, uncommitted } from "../release/config.ts";
import { previewRules } from "../release/layer.ts";
import { type Place, showOnTask, takeDown } from "../release/preview-jobs.ts";
import { forgetPreview, previewName, previewsUp, readPreview } from "../release/previews.ts";
import {
  carry,
  endJob,
  type Given,
  givenBy,
  type Ground,
  known,
  liveNow,
  mindReleases,
  promoteWords,
  readLog,
  rollbackWords,
  startCarrying,
  takeBackWords,
} from "../release/promote.ts";
import {
  addRelease,
  changeRelease,
  type Changes,
  contents,
  evidenceFor,
  type Held,
  knownLive,
  knownRelease,
  readLive,
  readRelease,
  type Release,
  releases,
  releaseWords,
  saveRelease,
  type ReleaseState,
  stateWords,
  thereNow,
  UNDER_WAY,
  unready,
  withoutTask,
} from "../release/record.ts";
import { FAULT_STATE, faults, faultWords, fileFault, readFault, saveFault, tryTest } from "../release/faults.ts";
import { leftOut } from "../release/intake.ts";
import { lastRuns, runJob } from "../release/jobs.ts";
import { clearRehearsal, forgetLeft, isRehearsal, leftShown } from "../release/rehearse.ts";
import { quoted } from "../untrusted.ts";
import {
  agree,
  type Agreed,
  agreedPart,
  agreedTo,
  byItself,
  forgetSecret,
  keepSecret,
  missingWords,
  needsYou,
  openSecrets,
  saidYes,
  secretNames,
  waitsForYou,
  WAITS,
} from "../release/run.ts";
import { changedIn, changedWords } from "../release/scripts.ts";
import { withoutSecrets } from "../secrets.ts";
import { holdLead, leased } from "../lead.ts";
import { elsewhereWords, liveElsewhere, type LiveRelease, mayBeElsewhere } from "../release-elsewhere.ts";
import { asOperator, atTerminal, inTeam, underMember } from "../session.ts";
import { isThisMachine, machineName } from "../machine.ts";
import type { StepJob } from "../steps.ts";
import { branchRef, isLead, leadName } from "../tasks/machines.ts";
import type { Store } from "../tasks/store.ts";
import { allows } from "../policies.ts";
import { OPERATOR, SEVERITIES, type Severity, type Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { tasksWords } from "../tasks/trail.ts";
import { noteTrail } from "../trail.ts";
import { die, git, gitOk, parseArgs, text } from "../util.ts";
import { suiteHistory } from "./e2e.ts";
import { releaseStatus, USAGE as STATUS_USAGE } from "./release-status.ts";

const USAGE = `usage: a6g release [--team <team>] [--json]   ·   show <id>
       a6g release prepare [--commit <commit>]   ·   ready <id> --notes-file <file> [--undo "…"]   ·   drop <id> --why "…"
       a6g release promote <id> [--from <commit>]   ·   rollback [<id> | --to <commit>]   ·   trust   (the operator's)
       a6g release fault [<id>] [--json]
       a6g release fault <id> reproduced --test-file <file> --test-path <path> --run "…" --says "…" [--sev s]   ·   unexplained --why "…" [--sev s]
       a6g release preview <task>   ·   down <preview> [--gone]   ·   secret <NAME> [--forget]   (the operator's)
       a6g release rehearse restore|rollback   ·   collect   (the operator's: now, and not at its next turn)`;
class Refused extends Error {}
const refuse = (reason: string): never => {
  throw new Refused(reason);
};
const STATUS = ["status", "settings"];

interface Here extends Place {
  rules: ReleaseRules;
}
function where(named: string | undefined): Place {
  const entry = named ? readRegistry(named) : null;
  const home = entry?.home ?? (named ? null : findHome());
  if (!home) return refuse(named ? `no team ${named}` : `no team here; name one with --team\n${USAGE}`);
  const team: LoadedTeam = loadTeam(home, { strict: false });
  return { home, team, run: process.env.A6G_RUN ?? entry?.run ?? readRegistry(team.name)?.run ?? defaultRunDir(team.name) };
}
// `acting`: what the operator says yes to is the file that's committed, and never one that only this checkout has.
// `without`: with no file too, for what's still up from when there was one.
function here(named: string | undefined, acting: boolean, without = false): Here {
  const at = where(named);
  const not = acting ? uncommitted(at.home, at.team.branch) : null;
  if (not) refuse(not);
  const rules = acting ? committedRelease(at.home, at.team.branch) : loadRelease(at.home);
  const none = without ? resolveRelease({}).rules : null;
  return {
    ...at,
    rules:
      rules ??
      none ??
      refuse(
        "this team has no .a6g/release.json, so nothing says how its app reaches people (docs/release.md). What's merged and not promoted yet: a6g release status"
      ),
  };
}
// The operator's own: refused to every member and to the factory's code, whatever the guard made of the command, and run
// where a person is: one that asks reads its answer from the keyboard.
const ASKS = ["promote", "rollback", "trust"];
export function onlyYou(verb: string): void {
  if (inTeam() || !asOperator() || (verb !== "watch" && underMember()))
    die(`release ${verb} is the operator's: a member, or code, doesn't run it (Article 7)`);
  if (verb === "watch" || (ASKS.includes(verb) ? process.stdin.isTTY : atTerminal())) return;
  die(`release ${verb} is run from a terminal of your own${ASKS.includes(verb) ? ": it asks you, and reads the answer from its keyboard" : ""}`);
}
export const fromStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
};

// The releases the team prepares: the planner's and the releaser's, and the operator's.
function theTeams(verb: string, roles: string[]): string {
  const role = process.env.A6G_ROLE ?? "";
  if (inTeam() && !roles.includes(role)) return refuse(`${roles.join(" and ")} ${verb} a release; you're the ${role || "nobody"}`);
  return role || OPERATOR;
}
const production = (at: Here): Ground => ({
  ...at,
  rules: at.rules.production ?? refuse("release.json says nothing of production, so there's nothing to release to"),
});
const theRelease = (at: Here, id: string): Release => readRelease(at.home, id) ?? refuse(`no release ${id || "named"}: a6g release lists them`);
// The same, for what's done by it and not only shown.
function recorded(at: Here, id: string): Release {
  const r = theRelease(at, id);
  return knownRelease(at.team, r) ? r : refuse(`the record of ${id} ${UNSIGNED}`);
}
const onBranch = (at: Here, commit: string): boolean => gitOk(at.home, "merge-base", "--is-ancestor", commit, at.team.branch);
const DRAFTED: ReleaseState[] = ["draft", "ready"];
// A change of one the team is still preparing: someone may have dropped it, or put it live, since it was read.
function draft(at: Here, r: Release, to: Changes, what?: string): Release {
  const next = changeRelease(at.home, at.team, r.id, {
    when: (now) =>
      !DRAFTED.includes(now.state) ? `${r.id} is ${stateWords(now)}` : now.commit !== r.commit ? `${r.id} was prepared again meanwhile` : null,
    to,
    ...(what ? { what } : {}),
  });
  return "not" in next ? refuse(next.not) : next;
}
// What's live, where another machine put it as the lead: it's taken back there, and what goes live next comes after it.
interface Far {
  far: LiveRelease;
  // Its commit, once this checkout has it on the branch: the report it's from came from another machine.
  commit: string | null;
}
async function elsewhere(at: Here): Promise<Far | null> {
  const far = await liveElsewhere({ name: at.team.name, home: at.home, run: at.run, tasks: at.team.tasks }, () => openTeamStore(at.team, at.run, at.home));
  const commit = far && known(at.home, far.commit);
  return far && { far, commit: commit && onBranch(at, commit) ? commit : null };
}
// Why this machine may put nothing live, or null: only the one that leads does. `does`: whatever else only that one does.
async function mayRelease(at: Here, does = "puts a release live"): Promise<string | null> {
  const named = leadName(at.team);
  const lead = isLead(at.team)
    ? await holdLead(at.team, () => openTeamStore(at.team, at.run, at.home))
    : isThisMachine(named, at.team.name)
      ? `${named} hasn't finished taking the team over (a6g status says why)`
      : `${named} leads the team`;
  return typeof lead === "string" ? `${lead}: only the machine that leads ${does}` : null;
}
async function allTasks(at: Here): Promise<Task[]> {
  if (at.team.board.type !== "tasks") return [];
  const store = await openTeamStore(at.team, at.run, at.home);
  try {
    return await store.tasks.all();
  } finally {
    await store.close();
  }
}
const evidenceNow = (at: Here, r: Pick<Release, "commit" | "tasks">, tasks: Task[]): Held[] =>
  evidenceFor(at.home, at.team, { commit: r.commit, included: r.tasks, tasks, suite: suiteHistory(at.home) });
// A release as it stands against what's live now.
const against = (at: Here, r: Release, from: string | null, tasks: Task[]): Release => ({
  ...r,
  from,
  ...contents(at.home, { from, commit: r.commit, tasks, migrations: at.rules.production?.migrations ?? null }),
});

async function prepare(at: Here, named: string | undefined, from: string | undefined): Promise<number> {
  const by = theTeams("prepare", ["planner", "releaser"]);
  production(at);
  if (from !== undefined && !asOperator()) refuse("what's live before the first release is the operator's to say (--from)");
  const commit = known(at.home, named ?? at.team.branch) ?? refuse(`${named} isn't a commit in the team's checkout`);
  if (!onBranch(at, commit)) refuse(`${commit.slice(0, 9)} isn't on ${at.team.branch}: only what went through the merge queue is released`);
  const all = releases(at.home);
  const busy = all.find((r) => UNDER_WAY.includes(r.state));
  if (busy) refuse(`release ${busy.id} is ${stateWords(busy)}: wait for how it ends`);
  const there = await elsewhere(at);
  const live =
    (there ? there.commit : knownLive(at.home, at.team)?.commit) ??
    (from === undefined ? null : (known(at.home, from) ?? refuse(`--from: ${from} isn't a commit in the team's checkout`)));
  if (live && gitOk(at.home, "merge-base", "--is-ancestor", commit, live)) refuse(`nothing is new since what's live (${live.slice(0, 9)})`);
  // One at a time: preparing again moves the one that's open to where the work is now, and its words are written again.
  const open = all.findLast((r) => r.state === "draft" || r.state === "ready");
  const tasks = await allTasks(at);
  const blank: Release = {
    id: open?.id ?? `r${Math.max(0, ...all.map((r) => Number(r.id.slice(1))), Number(there?.far.id?.slice(1) ?? 0)) + 1}`,
    state: "draft",
    commit,
    from: live,
    at: new Date().toISOString(),
    by,
    tasks: [],
    migrations: [],
    evidence: [],
    history: [],
  };
  const next = against(at, blank, live, tasks);
  const { history: _, ...made } = { ...next, evidence: evidenceNow(at, next, tasks) };
  // Its words were of what was in it before.
  const saved = open
    ? draft(at, open, { ...made, notes: undefined, undo: undefined, why: undefined }, `moved at ${commit.slice(0, 9)} by the ${by}`)
    : saveRelease(at.home, at.team, { ...made, history: [] }, `prepared at ${commit.slice(0, 9)} by the ${by}`);
  console.info(releaseWords(saved));
  console.info(
    `\nNext: write what people get in plain words (what they can do now, what's fixed, what they'll notice), then a6g release ready ${saved.id} --notes-file <file>${saved.migrations.length ? " --undo \"<what happens to people's data if it's taken back>\"" : ""}`
  );
  return 0;
}

async function makeReady(at: Here, id: string, file: string | undefined, undo: string | undefined): Promise<number> {
  const by = theTeams("make ready", at.team.roles["releaser"] ? ["releaser"] : ["planner", "releaser"]);
  production(at);
  const r = recorded(at, id);
  if (!DRAFTED.includes(r.state)) refuse(`${id} is ${stateWords(r)}`);
  if (!file || !existsSync(file)) refuse(`--notes-file: ${file ? `${file} isn't there` : "the release's words for people, in a file"}`);
  const notes = readFileSync(file as string, "utf8").trim();
  if (notes.length < 20 || notes.length > 4000) refuse(`the notes are ${notes.length} characters: say what people get, in 20 to 4,000`);
  if (withoutSecrets(notes) !== notes) refuse("the notes hold what looks like a secret");
  const tasks = await allTasks(at);
  // One prepared as a merge landed was read before that merge had closed its tasks: its words are of less than is in it.
  const now = against(at, r, r.from, tasks);
  const more = now.tasks.filter((t) => !r.tasks.some((one) => one.id === t.id));
  if (more.length) {
    draft(at, r, { tasks: now.tasks }, `also holds ${more.map((t) => `#${t.id}`).join(", ")}, closed since it was prepared`);
    refuse(
      `${id} also holds ${more.map((t) => `#${t.id} ${t.title}`).join("; ")}, closed since it was prepared: see that the notes say what people get of ${more.length === 1 ? "it" : "them"}, then a6g release ready ${id} again`
    );
  }
  const evidence = evidenceNow(at, r, tasks);
  const waits = unready(evidence);
  if (waits.length) {
    draft(at, r, { evidence });
    refuse(`${id} isn't ready: ${waits.join("; ")}`);
  }
  if (r.migrations.length && !(undo ?? "").trim())
    refuse(`${id} changes the database (${r.migrations.slice(0, 5).join(", ")}): --undo says what happens to people's data if it's taken back`);
  draft(at, r, { state: "ready", notes, evidence, ...(undo?.trim() ? { undo: undo.trim().slice(0, 1000) } : {}) }, `made ready by the ${by}`);
  if (inTeam())
    messageOperator(
      at.run,
      `release:${id}:ready:${r.commit}`,
      `# Release ${id} is ready for you\n\n${notes}\n\nIt goes live only when you say so: a6g release promote ${id} (it tells you everything it will do, and asks once).\n`
    );
  console.info(`release: ${id} is ready, and waits for the operator (a6g release promote ${id}, from their own terminal)`);
  return 0;
}

function drop(at: Here, id: string, why: string | undefined): number {
  const by = theTeams("drop", ["planner", "releaser"]);
  const r = recorded(at, id);
  if (!DRAFTED.includes(r.state)) refuse(`${id} is ${stateWords(r)}`);
  if (!why?.trim()) refuse('say why: --why "…"');
  draft(at, r, { state: "dropped", why: (why as string).trim().slice(0, 300) }, `dropped by the ${by}`);
  console.info(`release: ${id} is dropped`);
  return 0;
}

// Asked once, by its name: a yes is too easily typed.
async function agreedByName(words: string, name: string): Promise<boolean> {
  console.info(words);
  process.stdout.write(`\nType ${name} to go ahead, anything else to leave it: `);
  const lines = createInterface({ input: process.stdin });
  for await (const line of lines) {
    lines.close();
    if (!process.stdin.isTTY) console.info("");
    return line.trim() === name;
  }
  console.info("");
  return false;
}
async function secretsFor(at: Here, ground: Ground): Promise<Record<string, string>> {
  const { values, missing } = await openSecrets(at.run, at.team.name, ground.rules.secrets, { shell: process.env });
  return missing.length ? refuse(`${missingWords(at.team.name, missing)}, or set ${missing.length === 1 ? "it" : "them"} in this terminal`) : values;
}
// Shows how it goes until it's settled. Leaving stops nothing.
async function follow(at: Here, id: string): Promise<number> {
  console.info(`release: under way (${join(at.run, "releases", `${id}.log`)}); leaving this doesn't stop it`);
  let seen = 0;
  for (;;) {
    const more = readLog(at.run, id, seen);
    seen += Buffer.byteLength(more);
    if (more) process.stdout.write(more);
    const r = theRelease(at, id);
    if (!UNDER_WAY.includes(r.state)) {
      process.stdout.write(readLog(at.run, id, seen));
      console.info(`\nrelease: ${id} is ${stateWords(r)}${r.why ? `: ${r.why}` : ""}`);
      return r.state === "live" ? 0 : 1;
    }
    if (r.owner && !sameProcess(r.owner.pid, r.owner.started)) {
      for (const said of mindReleases(at)) console.info(said);
      if (UNDER_WAY.includes(theRelease(at, id).state)) await new Promise((done) => setTimeout(done, 1500));
      else continue;
    }
    await new Promise((done) => setTimeout(done, 500));
  }
}

// The live app's faults.
async function fault(at: Here, id: string | undefined, verb: string | undefined, options: Record<string, unknown>): Promise<number> {
  const said = (key: string): string => text(options[key] as string | undefined) ?? "";
  if (!id) {
    const all = faults(at.home);
    if (options["json"]) console.info(JSON.stringify(all));
    else if (!all.length)
      console.info(
        at.rules.collect
          ? "Nothing has gone wrong in the live app that the factory was told of."
          : "Nothing tells the factory what goes wrong in the live app (release.json, collect)."
      );
    // Its title is the app's, and may be anyone's words.
    else
      for (const f of all.slice(-30).reverse())
        console.info(
          `${f.id} ${quoted(f.title, 90)}: ${f.count} times, last ${f.last.slice(0, 16)}; ${f.task ? `task #${f.task}` : FAULT_STATE[f.state]}${f.release ? `; since release ${f.release}` : ""}`
        );
    return 0;
  }
  const f = readFault(at.home, id) ?? refuse(`no fault ${id}: a6g release fault lists them`);
  if (!verb) {
    console.info(
      options["json"]
        ? JSON.stringify(f, null, 2)
        : [...faultWords(at.home, f), f.task ? `It's task #${f.task}.` : `It's ${FAULT_STATE[f.state]}.`].join("\n")
    );
    return 0;
  }
  const role = process.env.A6G_ROLE ?? "";
  if (inTeam() && role !== "responder" && !(role === "planner" && !at.team.roles["responder"]))
    refuse(`a live fault is the responder's to look into; you're the ${role || "nobody"}`);
  if (f.state !== "new") refuse(`${id} is ${f.task ? `task #${f.task}` : FAULT_STATE[f.state]} already`);
  const sev = said("sev");
  if (sev && !(SEVERITIES as readonly string[]).includes(sev)) refuse("--sev is blocker, major or minor");
  const severity = sev ? { severity: sev as Severity } : {};
  const by = role || OPERATOR;
  const store = await openTeamStore(at.team, at.run, at.home);
  try {
    if (verb === "unexplained") {
      const tried = withoutSecrets(said("why")).trim().slice(0, 2000);
      if (tried.length < 20) refuse('say what you tried and what happened: --why "…"');
      console.info(`release: ${id} is task #${await fileFault(at.home, at.team.name, id, store, { ...severity, tried, by })}, with no test yet`);
      return 0;
    }
    const file = said("test-file");
    if (!file || !existsSync(file)) refuse(`--test-file: ${file ? `${file} isn't there` : "the test, in a file"}`);
    const shown = { path: said("test-path"), test: readFileSync(file, "utf8"), run: said("run"), says: said("says") };
    if (!shown.path || !shown.run || !shown.says)
      refuse("say where the test goes (--test-path), what runs it (--run) and what it says when the fault is there (--says)");
    if (shown.test.length > 20_000) refuse("the test is longer than 20,000 characters: bring the smallest that shows it");
    console.info(`release: running it on ${at.team.branch}, in a copy of its own with no network`);
    const tried = await tryTest(at, f, shown);
    if (tried.shows) {
      console.info(`release: it shows it. ${id} is task #${await fileFault(at.home, at.team.name, id, store, { ...severity, shown, by })}`);
      return 0;
    }
    if ("fixed" in tried) {
      saveFault(at.home, { ...f, state: "fixed", fixed: tried.fixed });
      console.info(`release: it fails on what's live and not on ${at.team.branch}, so it's fixed already, and the next release takes it to people`);
      return 0;
    }
    return refuse(tried.why);
  } finally {
    await store.close();
  }
}

// What code runs by itself with real keys: the scripts as the operator read them, whatever a member merges after.
async function trust(at: Here): Promise<number> {
  const { backup, collect, production: live } = at.rules;
  const alone = byItself(at.rules);
  // On a team whose lead may change, this one may have to take back what another put live: with these, and no newer ones.
  const back = live?.rollback && (leased(at.team.tasks) || (await elsewhere(at))) ? [live.rollback, ...(isUrl(live.health) ? [] : [live.health])] : [];
  const commands = [...alone, ...back];
  if (!commands.length) refuse("release.json names nothing that code runs with real keys (collect, backup)");
  const tip = git(at.home, "rev-parse", at.team.branch);
  const text = releaseText(at.home, tip) as string;
  const before = agreedTo(at.run, at.team);
  const changed = changedWords(changedIn(at.home, before?.commit ?? null, tip, commands), before?.commit ?? null, tip);
  const names = [...new Set([...(collect?.secrets ?? []), ...(backup?.secrets ?? []), ...(back.length ? (live?.secrets ?? []) : [])])];
  const words = [
    ...(alone.length ? [`Code will run these by itself, on this machine, as they are at ${tip.slice(0, 9)}:`, ...alone.map((c) => `  ${c}`)] : []),
    ...(back.length
      ? [
          `You can run ${back.length === 1 ? "this" : "these"} from here, as at ${tip.slice(0, 9)}, to take back what another machine put live (a6g release rollback --to):`,
          ...back.map((c) => `  ${c}`),
        ]
      : []),
    names.length ? `They're given ${names.join(", ")}, and can reach any address.` : "They're given no keys, and can reach any address.",
    ...(before && before.file !== text ? ["release.json isn't what it was when you last agreed."] : []),
    ...changed,
    ...(changed.length
      ? []
      : [before ? `None of their scripts changed since you last agreed (${before.commit.slice(0, 9)}).` : "They use no file of the repository."]),
    "A script may use other files of the repository: those are the ones of that commit too.",
  ].join("\n");
  if (!(await agreedByName(words, "agree"))) {
    console.info("release: nothing was changed");
    return 1;
  }
  agree(at.run, at.team, tip, text, back.length > 0);
  console.info(
    `release: agreed, at ${tip.slice(0, 9)}. Whatever is merged after this changes nothing they run until you agree again, or put a release live`
  );
  return 0;
}

const underWay = (id: string, all: Release[]): string | null => {
  const other = all.find((r) => r.id !== id && UNDER_WAY.includes(r.state));
  return other ? `release ${other.id} is ${stateWords(other)}: wait for how it ends` : null;
};
const PROMOTED_FROM: ReleaseState[] = ["ready", "failed", "rolled-back", "cut-off"];
async function promote(at: Here, id: string, from: string | undefined): Promise<number> {
  const ground = production(at);
  const unled = await mayRelease(at);
  if (unled) refuse(unled);
  const r = recorded(at, id);
  const cant = (now: Release, all: Release[]): string | null =>
    PROMOTED_FROM.includes(now.state)
      ? underWay(id, all)
      : `${id} is ${stateWords(now)}${now.state === "draft" ? `: a6g release ready ${id} comes first` : ""}`;
  const not = cant(r, releases(at.home));
  if (not) refuse(not);
  if (!onBranch(at, r.commit)) refuse(`${r.commit.slice(0, 9)} isn't on ${at.team.branch}: only what went through the merge queue is released`);
  const file = { text: releaseText(at.home, at.team.branch) as string, rules: at.rules };
  const elsewhereNow = await elsewhere(at);
  const { live, note } = await liveNow(ground, elsewhereNow?.commit);
  const before =
    from !== undefined
      ? (known(at.home, from) ?? refuse(`--from: ${from} isn't a commit in the team's checkout`))
      : elsewhereNow
        ? elsewhereNow.commit
        : (live?.commit ?? null);
  if (before === r.commit) refuse(`${r.commit.slice(0, 9)} is what's live already`);
  if (before && gitOk(at.home, "merge-base", "--is-ancestor", r.commit, before))
    refuse(`${id} is older than what's live (${before.slice(0, 9)}): a6g release rollback goes back`);
  const tasks = await allTasks(at);
  const now = against(at, r, before, tasks);
  const values = await secretsFor(at, ground);
  const loose = withoutTask(at.home, { from: before, commit: r.commit }, tasks);
  const there = thereNow(releases(at.home));
  const notes = [
    ...evidenceNow(at, now, tasks)
      .filter((one) => !one.ok)
      .map((one) => one.what),
    ...(note ? [note] : []),
    ...(loose.length
      ? [`${loose.length} of its commits came with no task: ${loose.slice(0, 10).join("; ")}${loose.length > 10 ? "; and more" : ""}`]
      : []),
    ...(!elsewhereNow && there && there.id !== id && there.state !== "live" ? [`release ${there.id} was put there last, and ${stateWords(there)}`] : []),
    ...(elsewhereNow
      ? [
          `${elsewhereWords(elsewhereNow.far)}${
            elsewhereNow.commit === null
              ? `. That commit isn't on ${at.team.branch} in this machine's checkout, so nothing here goes back to it: fetch it first`
              : before === elsewhereNow.commit
                ? ". Once this one is live, this machine takes it back to that"
                : ""
          }`,
        ]
      : []),
    ...(r.state === "ready" ? [] : [`it was tried before: ${stateWords(r)}${r.why ? ` (${r.why})` : ""}`]),
  ];
  if (!(await agreedByName(promoteWords(ground, now, notes, file), ground.rules.name))) {
    console.info("release: nothing was done");
    return 1;
  }
  // The answer was to what was read before it: anything may have moved while it was being read.
  const moved =
    JSON.stringify(readRelease(at.home, id)) !== JSON.stringify(r)
      ? `release ${id}`
      : releaseText(at.home, at.team.branch) !== file.text
        ? "release.json"
        : knownLive(at.home, at.team)?.commit !== live?.commit || (await elsewhere(at))?.far.commit !== elsewhereNow?.far.commit
          ? "what's live"
          : null;
  if (moved) refuse(`${moved} changed while you were reading, so nothing was done: a6g release promote ${id} asks again`);
  const replaced = await mayRelease(at);
  if (replaced) refuse(`${replaced}. Nothing was done`);
  const taken = startCarrying(at, id, givenBy(values), (owner) => {
    const next = changeRelease(at.home, at.team, id, {
      when: cant,
      to: {
        ...now,
        state: "promoting",
        promotedAt: new Date().toISOString(),
        owner,
        endedAt: undefined,
        until: undefined,
        liveAt: undefined,
        putBy: undefined,
        why: undefined,
        restarts: undefined,
      },
      what: `you put it live at ${ground.rules.name}`,
    });
    if ("not" in next) return next.not;
    agree(at.run, at.team, r.commit, file.text, true);
    saidYes(at.run, at.team, { release: id, commit: r.commit, from: before, file: file.text });
    return null;
  });
  if (taken !== null) refuse(`${taken}. Nothing was done`);
  noteTrail(ground.team, ground.run, {
    does: "release.promoted",
    target: `release ${id}`,
    commit: r.commit,
    detail: [ground.rules.name, r.tasks.length ? tasksWords(r.tasks.map((t) => t.id)) : null].filter(Boolean).join(", "),
  });
  return follow(at, id);
}

const TAKEN_BACK_FROM: ReleaseState[] = ["watching", "live", "failed", "cut-off"];
async function rollback(at: Here, named: string | undefined, to: string | undefined): Promise<number> {
  const ground = production(at);
  if (to !== undefined) return named ? refuse("name a release, or say --to, and not both") : takeBackFrom(at, to);
  const newest = thereNow(releases(at.home));
  // One that went wrong half way is tried again as it was begun.
  if (newest?.putBy && newest.from && (named ?? newest.id) === newest.id) return takeBackFrom(at, newest.from);
  const elsewhereNow = await elsewhere(at);
  const r = recorded(
    at,
    named ??
      newest?.id ??
      refuse(elsewhereNow ? elsewhereWords(elsewhereNow.far) : `no release is live that the factory knows of${mayBeElsewhere(at.team)}`)
  );
  const cant = (now: Release, all: Release[]): string | null => {
    const there = thereNow(all);
    if (there?.id !== now.id) return `${now.id} isn't what's there now${there ? `: ${there.id} is (${stateWords(there)})` : ""}`;
    return TAKEN_BACK_FROM.includes(now.state) ? underWay(now.id, all) : `${now.id} is ${stateWords(now)}`;
  };
  const not = cant(r, releases(at.home));
  if (not) refuse(not);
  const from = r.from ?? refuse(`nothing is known to have been live before ${r.id}, so there's nothing to go back to`);
  if (!known(at.home, from) || !onBranch(at, r.commit)) refuse(`${r.id} is of commits that aren't on ${at.team.branch}, so nothing is run for it`);
  if (!ground.rules.rollback) refuse("release.json gives no way back (production.rollback)");
  const text = releaseText(at.home, at.team.branch) as string;
  const values = await secretsFor(at, ground);
  const since = elsewhereNow
    ? `\nBut ${elsewhereWords(elsewhereNow.far)}. This puts ${ground.rules.name} back to what was there before ${r.id}, over that.`
    : "";
  if (!(await agreedByName(`${rollbackWords(ground, r)}${since}`, ground.rules.name))) {
    console.info("release: nothing was done");
    return 1;
  }
  let was: Release["owner"];
  const taken = startCarrying(at, r.id, givenBy(values), (owner) => {
    const next = changeRelease(at.home, at.team, r.id, {
      when: (now, all) => {
        was = now.state === "watching" ? now.owner : undefined;
        return now.commit === r.commit && now.from === from ? cant(now, all) : `${r.id} changed while you were reading`;
      },
      to: { state: "rolling-back", why: "you took it back", owner },
      what: "you took it back",
    });
    if ("not" in next) return next.not;
    saidYes(at.run, at.team, { release: r.id, commit: r.commit, from, file: text });
    return null;
  });
  if (taken !== null) refuse(`${taken}. Nothing was done`);
  noteTrail(ground.team, ground.run, { does: "release.taken-back", target: `release ${r.id}`, commit: from, detail: ground.rules.name });
  // The one that watched it stops by itself at its next look; this is so that nobody waits for that.
  await endJob(r.id, was);
  await follow(at, r.id);
  return theRelease(at, r.id).state === "rolled-back" ? 0 : 1;
}

// Takes back what another machine put live as the lead, where that machine can't. Nothing of it is here but its commit, so
// it's by the scripts the operator trusted on this machine and the secrets they stored on it, and never the terminal's;
// what it was is said, and what can't be known. From there it's carried, recorded and watched as any other.
async function takeBackFrom(at: Here, to: string): Promise<number> {
  const only = "takes back what another put live";
  const unled = await mayRelease(at, only);
  if (unled) refuse(unled);
  const { far, commit: there } =
    (await elsewhere(at)) ??
    refuse(
      `--to is for what another machine put live, and nothing says that one did${mayBeElsewhere(at.team)}: a6g release rollback takes back what this one did`
    );
  const live =
    there ?? refuse(`${far.commit.slice(0, 9)}, which ${far.machine} put live, isn't on ${at.team.branch} in this machine's checkout: fetch it first`);
  if (!to) refuse("--to: which commit does it go back to?");
  const back = known(at.home, to) ?? refuse(`--to: ${to} isn't a commit in the team's checkout`);
  if (!onBranch(at, back)) refuse(`${back.slice(0, 9)} isn't on ${at.team.branch}: only what went through the merge queue goes to people`);
  if (back === live) refuse(`${back.slice(0, 9)} is what's live already`);
  if (!gitOk(at.home, "merge-base", "--is-ancestor", back, live))
    refuse(`${back.slice(0, 9)} isn't older than what's live (${live.slice(0, 9)}): a6g release prepare goes forward`);
  const part = agreedPart(at, "production");
  if ("why" in part) return refuse(`its way back isn't trusted on this machine: ${part.why}`);
  const agreed = agreedTo(at.run, at.team) as Agreed;
  const ground = { ...at, rules: part.rules };
  if (!ground.rules.rollback) refuse("release.json gives no way back (production.rollback)");
  const { values, missing } = await openSecrets(at.run, at.team.name, ground.rules.secrets);
  if (missing.length) refuse(missingWords(at.team.name, missing));
  const { note } = await liveNow(ground, live);
  const tasks = await allTasks(at);
  // By that machine's number, unless this one has given it to another.
  const cant = (all: Release[]): string | null => {
    const busy = all.find((r) => UNDER_WAY.includes(r.state));
    return busy ? `release ${busy.id} is ${stateWords(busy)}: wait for how it ends` : null;
  };
  const begun = (all: Release[]): Release | undefined =>
    all.find((r) => r.putBy?.machine === far.machine && r.putBy.id === far.id && r.commit === live && !r.endedAt);
  const make = (all: Release[]): Release => {
    const mine = begun(all);
    const next = `r${Math.max(0, ...all.map((r) => Number(r.id.slice(1))), Number(far.id?.slice(1) ?? 0)) + 1}`;
    return against(
      at,
      {
        ...{ id: mine?.id ?? (far.id && !all.some((r) => r.id === far.id) ? far.id : next), state: "rolling-back", commit: live, from: back },
        ...{ at: new Date().toISOString(), by: OPERATOR, tasks: [], migrations: [], evidence: [], history: mine?.history ?? [] },
        ...{ putBy: { machine: far.machine, id: far.id }, promotedAt: far.at, why: `you took it back from ${machineName()}` },
      },
      back,
      tasks
    );
  };
  const not = cant(releases(at.home));
  if (not) refuse(not);
  const shown = make(releases(at.home));
  const notes = [
    ...(note ? [note] : []),
    ...(UNDER_WAY.includes(far.state as ReleaseState)
      ? [`${far.machine} last said it was ${stateWords({ state: far.state as ReleaseState })}: if that machine still runs, it may do something to it too`]
      : []),
    `if ${far.machine} still runs, take it back there instead (a6g release rollback), where its record is`,
  ];
  if (!(await agreedByName(takeBackWords(ground, shown, { machine: far.machine, agreed, notes }), ground.rules.name))) {
    console.info("release: nothing was done");
    return 1;
  }
  const replaced = await mayRelease(at, only);
  if (replaced) refuse(`${replaced}. Nothing was done`);
  if ((await elsewhere(at))?.far.commit !== far.commit || agreedTo(at.run, at.team)?.commit !== agreed.commit)
    refuse("what's live, or what you trusted here, changed while you were reading, so nothing was done: run it again");
  const taken = startCarrying(at, shown.id, givenBy(values, {}), (owner) => {
    const made = addRelease(
      at.home,
      at.team,
      (all) => {
        const busy = cant(all);
        if (busy) return { not: busy };
        const now = make(all);
        return now.id === shown.id ? { ...now, owner } : { not: "another release was prepared while you were reading" };
      },
      `you took it back to ${back.slice(0, 9)} from ${machineName()}, after ${far.machine} put it live`
    );
    if ("not" in made) return made.not;
    // What this machine had put live before that one's was over then.
    for (const r of releases(at.home))
      if (r.id !== made.id && r.promotedAt && !r.endedAt) changeRelease(at.home, at.team, r.id, { when: () => null, to: { endedAt: far.at } });
    saidYes(at.run, at.team, { release: made.id, commit: live, from: back, file: agreed.file, scripts: agreed.commit });
    return null;
  });
  if (taken !== null) refuse(`${taken}. Nothing was done`);
  noteTrail(at.team, at.run, { does: "release.taken-back", target: `release ${shown.id}`, commit: back, detail: ground.rules.name });
  await follow(at, shown.id);
  return theRelease(at, shown.id).state === "rolled-back" ? 0 : 1;
}

// One of the factory's jobs, now and by the operator's hand: as code does it, but for how often it has tried.
async function now(at: Here, job: Partial<StepJob> & { own: string }, tasks?: (store: Store) => Promise<Partial<StepJob>>): Promise<number> {
  if (at.team.board.type !== "tasks") refuse("this team's board isn't a task graph, so code does none of this for it");
  const unled = await mayRelease(at, "does this");
  if (unled) refuse(unled);
  const store = await openTeamStore(at.team, at.run, at.home);
  try {
    const more = (await tasks?.(store)) ?? {};
    const said = await runJob(at, { ...job, ...more } as StepJob, store);
    if (said.startsWith("failed")) refuse(said.replace(/^failed: /, ""));
    console.info(`release: ${said}`);
    return 0;
  } finally {
    await store.close();
  }
}
async function preview(at: Here, id: string): Promise<number> {
  if (at.team.sandbox) refuse(NO_PREVIEWS);
  const rules =
    previewRules(at.home, at.team, at.rules) ??
    refuse(
      at.rules.preview
        ? 'previews are off until you unlock them ("previews": "allow" under policies in team.json)'
        : "release.json says nothing of previews"
    );
  return now(at, { own: "make preview" }, async (store) => {
    const t = (await store.tasks.get(id.replace(/^#/, ""))) ?? refuse(`no task ${id || "named"}: a6g release preview <task>`);
    if (t.status !== "review" || !t.branch || !t.sha) return refuse(`#${t.id} is ${t.status}: a preview shows a branch that's in review`);
    const [name, up] = [previewName(t.branch), previewsUp(at.home)];
    if (!up.some((p) => p.name === name) && up.length >= rules.most)
      refuse(`${up.length} are up already, as many as release.json allows (preview.most): a6g release down ${up[0]?.name} makes room`);
    const from = branchRef(at.home, at.team, t.branch);
    if (!from.ok || !known(at.home, t.sha)) refuse(from.ok ? `${t.sha.slice(0, 9)} isn't in the team's checkout` : from.said);
    console.info(`release: putting ${t.branch} up at ${t.sha.slice(0, 9)}`);
    return { preview: name, branch: t.branch, task: t.id, sha: t.sha };
  });
}
async function collect(at: Here): Promise<number> {
  if (!at.rules.collect) refuse("release.json says nothing of what comes back (collect)");
  const waits = needsYou(at, "collect");
  return waits ? refuse(waits) : now(at, { own: "collect" });
}
async function rehearse(at: Here, what: string): Promise<number> {
  if (what !== "restore" && what !== "rollback") refuse(`rehearse what? restore, or rollback\n${USAGE}`);
  if (what === "restore") {
    if (!at.rules.backup) refuse("release.json has no backup to restore (backup)");
    const waits = needsYou(at, "backup");
    if (waits) refuse(waits);
  } else if (!previewRules(at.home, at.team, at.rules))
    refuse("it's rehearsed on a preview, and this team has none (preview in release.json, unlocked in team.json)");
  console.info(`release: ${what === "restore" ? "restoring a backup into a throwaway place" : "taking a preview back a version"}, which may take a while`);
  return now(at, { own: `rehearse ${what}` });
}

async function down(at: Here, name: string, gone: boolean): Promise<number> {
  if (isRehearsal(name)) {
    if (leftShown(at.home)?.place !== name) refuse(`nothing says ${name} is there: a6g release lists what is`);
    if (gone) forgetLeft(at.home, name);
    else {
      const went = await clearRehearsal(at, { asked: true });
      if (!went.ok) refuse(went.why);
    }
    console.info(`release: ${name} is ${gone ? "struck off" : "taken away"}`);
    return 0;
  }
  const preview = readPreview(at.home, name) ?? refuse(`no preview ${name || "named"}: a6g release lists them`);
  const store = at.team.board.type === "tasks" ? await openTeamStore(at.team, at.run, at.home) : null;
  try {
    if (gone) forgetPreview(at.home, name);
    else {
      const went = await takeDown(at, at.rules.preview, name, { asked: true });
      if (!went.ok) return refuse(`${name} is still up: ${went.why}`);
    }
    if (store) await showOnTask(store, preview.task, null);
    console.info(`release: ${name} is ${gone ? "struck off" : "down"}`);
    return 0;
  } finally {
    await store?.close();
  }
}

async function secret(at: Here, name: string, forget: boolean): Promise<number> {
  const asked = [at.rules.preview, at.rules.production, at.rules.backup, at.rules.collect].flatMap((part) => part?.secrets ?? []);
  if (forget) {
    console.info(forgetSecret(at.run, name) ? `release: ${name} is forgotten here` : `release: ${name} wasn't kept here`);
    return 0;
  }
  if (!asked.includes(name)) refuse(`release.json names no secret "${name}" (${[...new Set(asked)].join(", ") || "it names none"})`);
  if (process.stdin.isTTY) console.info(`The value of ${name}, then Ctrl-D (or pipe it in, so it's never on the screen):`);
  const problem = await keepSecret(at.run, at.team.name, name, await fromStdin());
  if (problem) refuse(`${name}: ${problem}`);
  console.info(`release: ${name} is kept, sealed to this machine's key; no member and no log has it`);
  return 0;
}

async function show(at: Here, json: boolean): Promise<number> {
  const far = (await elsewhere(at))?.far ?? null;
  const previews = previewsUp(at.home);
  const all = releases(at.home);
  const live = readLive(at.home);
  // What's out there now isn't always what last held: one that's being watched, or that failed and couldn't go back.
  const there = far ? null : thereNow(all);
  const before = there?.from ? (all.findLast((r) => r.commit === there.from && r.id !== there.id)?.id ?? null) : null;
  if (json) {
    console.info(
      JSON.stringify(
        {
          production: at.rules.production?.name ?? null,
          live,
          now: there && {
            release: there.id,
            commit: there.commit,
            state: there.state,
            since: there.promotedAt,
            before: there.from,
            beforeRelease: before,
          },
          ...(far ? { elsewhere: far } : {}),
          faults: faults(at.home),
          leftOut: leftOut(at.home),
          jobs: lastRuns(at.home),
          releases: all.map(({ owner: _, ...rest }) => rest),
          previews: previews.map(({ rules: _, ...rest }) => rest),
        },
        null,
        2
      )
    );
    return 0;
  }
  console.info(`${at.team.title}: ${at.rules.production?.name ?? "no production named in release.json"}`);
  if (at.rules.production) {
    const [what, since] = there ? [there, there.promotedAt as string] : [live, live?.at ?? ""];
    console.info(
      `Live: ${
        far
          ? elsewhereWords(far)
          : what
            ? `${there?.id ?? live?.release ?? "what was there before"}, ${what.commit.slice(0, 9)}, since ${since.slice(0, 16)}`
            : `nothing the factory put there${mayBeElsewhere(at.team)}`
      }${there && there.state !== "live" ? `: ${stateWords(there)}${there.why ? ` (${there.why})` : ""}` : ""}`
    );
    if (there?.from) console.info(`Before it: ${before ? `${before}, ` : ""}${there.from.slice(0, 9)}`);
  }
  for (const r of all.slice(-5).reverse())
    console.info(
      `  ${r.id} ${r.commit.slice(0, 9)}: ${stateWords(r)}, ${r.tasks.length} task${r.tasks.length === 1 ? "" : "s"}${r.why ? ` (${r.why})` : ""}`
    );
  const wrong = faults(at.home).filter((f) => f.state === "new" || f.state === "fixed").length;
  if (wrong) console.info(`Faults of the live app that aren't a task yet: ${wrong} (a6g release fault)`);
  const flood = leftOut(at.home);
  if (flood) console.info(`Left out today, of what came back from the live app: ${flood}, more than is taken in an hour or a day`);
  for (const [job, last] of Object.entries(lastRuns(at.home)))
    console.info(`${job}: ${last.ok ? "went well" : "doesn't work"} at ${last.at.slice(0, 16)}: ${last.said}`);
  const waits = Object.entries(at.team.board.type === "tasks" && isLead(at.team) ? waitsForYou(at) : {});
  for (const [job, why] of waits) console.info(`Waits for you: ${WAITS[job as keyof typeof WAITS]}: ${why}`);
  const left = leftShown(at.home);
  if (left && left.there !== false && !sameProcess(left.owner.pid, left.owner.started))
    console.info(
      `Still there from a rehearsal: ${left.place}, since ${left.at.slice(0, 16)}, with a copy of your data. It's tried again each hour; a6g release down ${left.place} tries now, with --gone once you've taken it away yourself.`
    );
  if (at.rules.preview && at.team.sandbox) console.info(`Previews: ${NO_PREVIEWS}`);
  else if (at.rules.preview && !allows(at.team, "previews"))
    console.info(`Previews: off until you unlock them ("previews": "allow" under policies in team.json)`);
  for (const p of previews)
    console.info(
      `  ${p.name}: ${p.state === "up" ? p.url : p.state === "making" ? "being made" : `${p.state === "stuck" ? "couldn't be taken down" : "didn't come up"} (${p.why})`}, ${p.branch ?? `cycle ${p.cycle}`} at ${p.sha.slice(0, 9)}, since ${p.at.slice(0, 16)}`
    );
  if (!previews.length && at.rules.preview && !at.team.sandbox) console.info("Previews: none up");
  const asked = [...new Set([at.rules.preview, at.rules.production, at.rules.backup, at.rules.collect].flatMap((part) => part?.secrets ?? []))];
  const kept = secretNames(at.run);
  const missing = asked.filter((name) => !kept.includes(name));
  if (missing.length && !inTeam()) console.info(`Not kept here: ${missing.join(", ")} (a6g release secret <NAME>)`);
  return 0;
}

const VERBS: Record<string, string[]> = {
  show: ["json"],
  prepare: ["commit", "from"],
  ready: ["notes-file", "undo"],
  drop: ["why"],
  promote: ["from"],
  rollback: ["to"],
  trust: [],
  preview: [],
  rehearse: [],
  collect: [],
  fault: ["json", "test-file", "test-path", "run", "says", "sev", "why"],
  watch: [],
  down: ["gone"],
  secret: ["forget"],
};
const YOURS = ["promote", "rollback", "trust", "watch", "down", "secret", "preview", "rehearse", "collect"];
export async function release(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["json", "gone", "forget", "none", "help"] });
  if (options["help"] || positional[0] === "help") {
    console.info(`${USAGE}\n\n${STATUS_USAGE}`);
    return 0;
  }
  if (STATUS.includes(positional[0] ?? "")) {
    try {
      return await releaseStatus(argv, where);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      console.error(`release: ${error.message}`);
      return 2;
    }
  }
  const verb = Object.hasOwn(VERBS, positional[0] ?? "") ? (positional.shift() as string) : "show";
  const unknown = Object.keys(options).filter((key) => key !== "team" && !VERBS[verb]?.includes(key));
  if (
    unknown.length ||
    positional.length > (verb === "fault" ? 2 : verb === "collect" ? 0 : 1) ||
    (positional[1] && !["reproduced", "unexplained"].includes(positional[1])) ||
    (verb === "show" && positional.length && !/^r\d+$/.test(positional[0] ?? ""))
  ) {
    console.error(`release: ${unknown.length ? `no option --${unknown[0]} for ${verb}` : `no verb "${positional[1] ?? positional[0]}"`}\n${USAGE}`);
    return 2;
  }
  if (YOURS.includes(verb)) onlyYou(verb);
  try {
    const [name = ""] = positional;
    if (verb === "watch" && isRehearsal(name)) {
      const went = await clearRehearsal(where(text(options["team"])));
      console.info(`${new Date().toISOString().slice(0, 19)} ${went.ok ? went.said : went.why}`);
      return went.ok ? 0 : 1;
    }
    if (verb === "watch") {
      // Nothing on its input is a terminal that went away before it said to begin.
      const said = await fromStdin();
      if (!said) return 1;
      const given = JSON.parse(said) as Partial<Given>;
      await carry(where(text(options["team"])), name, given.values ? (given as Given) : null);
      return 0;
    }
    const at = here(text(options["team"]), [...ASKS, "down", "preview", "rehearse", "collect"].includes(verb), verb === "down");
    if (verb === "preview") return await preview(at, name);
    if (verb === "rehearse") return await rehearse(at, name);
    if (verb === "collect") return await collect(at);
    if (verb === "down") return await down(at, name, Boolean(options["gone"]));
    if (verb === "secret") return await secret(at, name, Boolean(options["forget"]));
    if (verb === "prepare") return await prepare(at, text(options["commit"]), text(options["from"]));
    if (verb === "ready") return await makeReady(at, name, text(options["notes-file"]), text(options["undo"]));
    if (verb === "drop") return drop(at, name, text(options["why"]));
    if (verb === "promote") return await promote(at, name, text(options["from"]));
    if (verb === "trust") return await trust(at);
    if (verb === "fault") return await fault(at, name || undefined, positional[1], options);
    if (verb === "rollback") return await rollback(at, name || undefined, options["to"] === undefined ? undefined : (text(options["to"]) ?? ""));
    if (name) {
      const r = theRelease(at, name);
      console.info(options["json"] ? JSON.stringify(r, null, 2) : releaseWords(r));
      return 0;
    }
    return await show(at, Boolean(options["json"]));
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`release: ${error.message}`);
    return 2;
  }
}
