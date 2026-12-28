#!/usr/bin/env node
// a6g: Anything Factory's command line. `a6g help` lists the commands; README.md explains them.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { entryOf, FACTORY_ROOT, findHome, PACKAGE, readRegistry, teamFile, VERSION_NAME, versionDir, versionsDir } from "../lib/paths.ts";

const HELP = `Anything Factory ${PACKAGE.version}: provision a software engineering team in any repository, on T3 Code.

Set up and run a team (the operator)
  a6g setup [--url <url>] [--projects <dir>] [--machine <name>]
                                      make this machine ready to run projects the web app asks for: its name, the task
                                      database, your account, the folder, the watchdog; asks only for what's missing
                                      (--check: only says how it stands)
  a6g doctor                          is this machine ready? (tools, T3 Code's version and contract, watchdog)
  a6g init [<repo>] [options]         detect, make the team's checkout and .a6g/, and interview you to finish it
                                      --name --branch --base --checkout <dir> | --in-place --owner --no-interview
                                      --non-technical (the team never asks you about the platform or the stack)
                                      --whole-journeys (a journey is done once a panel has used it as everyone in it;
                                      fewer features, more checking)
                                      --model <name> (the interview's; fable unless named)
                                      --store files|mongo (its tasks; mongo, where the web app shows it, on a Mac
                                      connected to MongoDB, files otherwise)
                                      --mode finish|cycles --approval operator|thresholds
                                      --push none|branch|pull-request (to its origin; a pull request into --base)
  a6g check [<checkout>] [--run]      prove the setup: rules, adapters, a guard self-test, prompts; --run also
                                      starts the environment and runs the gate
  a6g register [<checkout>] [--worker]   T3 project, one instance per role, compiled prompts, the registry (alias: sync);
                                      --worker on a machine other than a Mongo team's lead: builders and testers only
                                      --docker <context>: the Docker engine its containers run on, from then on
                                      --force: go on though T3 Code isn't ready, or though another machine leads the
                                      team or has this one's name there, when that one is gone for good
  a6g start <team>                    run the watchdog now (it starts the planner); a paused team stays paused
                                      (--take-over: this machine leads the team from now, tasks.standby)
  a6g status [<team>] --json          what's wrong here, for a program: exit 1 when something is
  a6g support [<team>] [--out <file>]
                                      versions, checks, errors and settings in a file for whoever helps you, with no
                                      name, path, key or word from a task in it; it's sent nowhere
  a6g backup <team> [--to <folder>] [--keep <n>]
                                      the team in one checked file: its tasks, records and settings, never a key
                                      (team.json backup does it on a schedule)
  a6g restore <file> --into <checkout> | --rehearse
                                      put a team back where there's nothing of it; --rehearse tries it and times it
  a6g pause <team> [--after tasks | --after journeys [--journeys 3,7]] [--until-reset] [--interrupt] [--note "…"]
                                      stop a team now, or once the work (or journeys) under way is merged;
                                      --until-reset: it starts again by itself when its usage limit resets;
                                      --interrupt: stop now and interrupt every member at work and the planner's turn
  a6g resume <team> [--note "…"]      start it again; the note goes to the planner
  a6g budget <team> [--account <sub> | --machine <name>] [--daily <$|%>] [--weekly <$|%>] [--total <$|%>] [--auto-resume] [--restart] [--clear]
                                      [--loop-task <$|off>] [--loop-team <$|off>]
                                      its spending limits, in API-equivalent $ or % of a subscription's week
                                      (60%; over 100% for more than one): warned at 80%, paused at 100%;
                                      --account: its limits on one subscription, which it moves off at 100%;
                                      --machine: on one Mac, which starts nobody more once there (a day, a week)
  a6g subscriptions [check | add <name> --config-dir <dir> | remove <name>]
                                      the Claude subscriptions, their usage, and what a subscription's week is in $
  a6g subscriptions use <team> <sub>[,<sub>…] [--role <role>] [--clear]
                                      what the team (or one role) runs on here, in order: the next when one closes
  a6g subscriptions limit <sub|all> [--weekly <n>%] [--session <n>%]
                                      how much of a subscription the teams may use (all: their weeks added up)
  a6g subscriptions token <sub> [--clear]
                                      its login for members in containers (team.json sandbox), from claude setup-token
  a6g subscriptions add <name> --route api|bedrock|google|foundry [--region <r>] [--project <p>] [--resource <r>]
                                      Claude by an API key or a cloud's, paid by use; its key asked for, or on stdin
  a6g subscriptions models <sub> <team> <model>[,<model>…] [--clear]
                                      the models a team may run on such a route
  a6g agreement <team> [--level hands-on|balanced|hands-off|yours-only|on-its-own] [--ask <topics>] [--never <topics>]
                                      [--follow <topics>]
                                      [--notes "…" | --notes-file <f> | --clear-notes] [--reset]
                                      [--messages digest --every <2h|30m|1d> | --messages priority | --messages team]
                                      the working agreement: how readily the team asks you, what's always or never
                                      asked, your standing instructions, and how often a message may reach you; it
                                      holds at once. Alone, it shows it
  a6g handoffs [show|check|graph|init] [<team>|<checkout>] [--json] [--out <file>]
                                      who does each hand-off, code by a rule or someone's judgment: the map, whether
                                      your .a6g/handoffs.json holds up, a diagram of it, and a file to change it in
  a6g handoffs try|use <team> <classic|flow|fast|regulated|upkeep>  ·  history|back <team>
                                      play the team's history back against a pack (or a file) before you use it; start
                                      from it; the versions there have been, and the one before
  a6g handoffs mode <team> shadow|half|on|off
                                      how far code goes with it: writes down what it would do, takes the odd-numbered
                                      tasks, takes them all, or none
  a6g config [<team>]  ·  explain <setting> [<team>] [--json]
                                      what the team's own files set; one setting's value, which layer set it, and what
                                      else it can be
  a6g dispatch [<team>]  ·  run <team> [--dry]  ·  report [<team>] [--days N] [--json]
                                      what code does of the hand-offs, where the map gives it any: what it did and is
                                      waiting on; one look now; and how it went beside the planner's half
  a6g ready [<team>|<checkout>] [--level preview|launch|enterprise] [--json]
                                      is the app finished? every line of its checklist, shown by evidence, open, stale
                                      or waiting for a person (your .a6g/app.json says which lines apply)
  a6g ready --init [<team>] [--kind web-app|site|api]   start that file; without it, a team has no checklist
                                      ·  --check runs the checks you registered in it, --file files its open lines as
                                      tasks (the planner's)
  a6g audit show|verify|export <team> [--organisation] [--last N] [--since <day>] [--csv]   the audit trail of a team that
                                      keeps one: what was done, by whom, and whether anything in it was changed since
  a6g release [--team <team>] [--json]  ·  show <id>   how the app reaches people: what's live, the releases the team
                                      prepared and the previews that are up (.a6g/release.json says how each is made)
  a6g release promote <id> [--from <commit>]  ·  rollback [<id>]   put a release live, after it says everything it will
                                      do and to what: it's watched, and taken back by itself if it isn't well; or take
                                      back what's live (rollback --to <commit>: on the lead, what another machine put live)
  a6g release fault [<id>] [--json]   what goes wrong in the live app, a fault each: how often, since when, since which
                                      release, and the task it became
  a6g release trust [--team <team>]   agree to the scripts that code runs with real keys (collect, backup), as they are now
  a6g release down <preview> [--gone]  ·  secret <NAME> [--forget]   take a preview down yourself (--gone: it is
                                      already); keep a secret its commands need, sealed here (the value on stdin)
  a6g release preview <task>  ·  rehearse restore|rollback  ·  collect   what code does by itself, now: put a branch in
                                      review up, practise going back, read what comes back from the live app
  a6g bench import|show|compare [<team>|<checkout>]     does a prompt or a model find more, and at what price? Cases from
                                      a team's finished bugs (your .a6g/bench.json), and the runs over them, scored
  a6g bench run [<team>] --role <role> [--model m] [--prompt <file>] --spend <dollars>   tries a role on each case, in a
                                      scratch copy from before its fix. It starts Claude sessions, up to that much
  a6g rotate <team>                   a fresh planner thread (refused while members run)
  a6g status [<team>]  ·  a6g teams   planner, members, environment, drain, the watchdog's last lines  ·  every team
  a6g metrics [--team <t>] [--since]  agents, runs, requests, tokens and time per role
  a6g metrics --quality [--since] [--until] [--json]
                                      how the merged work went: first-time reviews, found after merge, cost per task
  a6g metrics --spend [--since <day>] [--until <day>] [--json]
                                      where every dollar went: by member, each member's by task or reason; the
                                      costliest tasks by member; what had no task, by reason
  a6g prompt <team> <role>            the text a role works under
  a6g upgrade <team> [<version>] [--force] [--docker <context>]   move a team to another installed factory version
  a6g upgrade <team> --back           back to the release its last upgrade moved it from, keeping the work done since
  a6g unregister <team> [--force]     remove its T3 instances and registry entry (keeps its files), and take it off
                                      the web app (a6g register puts it back). Refused while something of it is still up
                                      that only this machine takes down (--force: leave it as it is)
  a6g unregister <team> --machine <name>   take another machine that's gone for good off the team's list
  a6g clean <team> [--remove] [--json]   the worktrees of finished members: which hold nothing that would be lost, and
                                      what each of the rest holds; --remove removes the first kind
  a6g act <team> <control>            run an action asked for on the web app (restart the planner or the environment,
                                      upgrade, wake, delete): the watchdog starts each as a job of its own
  a6g watchdog install|remove|run     the one launchd job that looks after every team
  a6g connect [email|whatsapp] [--test]  send you the watchdog's alerts and the planner's outbox: email through
                                      Resend (replies reach the planner), WhatsApp through your business number
  a6g connect heartbeat <url> [--test]  ping an outside check every watchdog run, so it tells you when this Mac stops
  a6g connect mongo [--machine <name>]  this machine's connection to a team's shared task graph (the string on stdin)
  a6g connect app [--url <url>] [--machine <name>] [--test]   sign in to the web app in your browser and link this
                                      machine to your account: the app shows you it and the teams it runs
  a6g connect app --projects <dir> | --no-projects   whether this machine starts the projects the web app asks for,
                                      in that folder only; off until you say so here
  a6g connect app --signed | --unsigned   whether the teams it leads act only on what the web app signed, and on what's
                                      asked at this terminal; off until you say so here
                                      ·  a6g disconnect email|whatsapp|heartbeat|app
  a6g connect webhooks --team <t> --url <https://…> [--only <events>]   tell your own address what happens on a team, signed
  a6g connect events --team <t> --from <source> [--port 4750]   take signed events, on this machine's own address only
  a6g connect events --team <t> --port <number>   the same at another port, for every team on this machine
  a6g connect github --team <t> --app <client id>   sign in to GitHub as your own App  ·  a6g connect gitlab --team <t>
  a6g connect jira|linear|issues --team <t> …   issues with the label a6g are requests, and their work goes back on them
  a6g connect slack|teams --team <t> --people <ids>   what waits on you goes to a channel, and your answers come back
  a6g connect otel --team <t> --url <https://…> [--header <name>]   the team's numbers and traces over OTLP/HTTP
                                      ·  a6g disconnect <kind> --team <t>   (docs/connections.md says what each may do)
  a6g mcp allow <name> --scopes read,requests,answers,control,trail --teams <a,b> [--days 30]   a token for your own assistant
                                      to reach those teams as an MCP server (a6g mcp)  ·  a6g mcp list|revoke <name>
  a6g projects [start|stop|join|leave|lead <team>]
                                      what the web app asked of this machine, and where each stands: a project to start,
                                      or its part in a team that runs elsewhere.
                                      All but stop carry on one that stopped; stop calls off a start under way
  a6g ditto <team> [--grant [--server <ditto-mcp.js>] [--categories <codes> | --all] [--sensitive]] [--off]
                                      connect a team to your Ditto, your own record of your taste: makes its grant
                                      there and keeps the token in the Keychain. Alone, it shows what's connected
  a6g harness allow <branch> --sha <commit> --why "…"   let that commit of a branch check less (the operator's call)
  a6g self-install [--link] [--force] install this checkout's version into ~/.a6g  ·  a6g versions
  a6g versions use <version>          this machine's commands and watchdog on another installed version

Team members (the guard decides who may run which)
  a6g merge <branch> --queue [--closes N…] [--rebased-from <sha>] [--light] [--next "<why>"]   the only way into the integration branch
  a6g verdict review <branch> approve|changes --sha <commit> --note "…"   ·   a6g verdict ux <subject> pass|issues --ref <commit> --note "…"
  a6g verdict check <check> <branch>|task:<id> pass|issues --sha <commit> --note "…"   one of the team's own checks (yours: from your terminal)
  a6g log [--label …] "<entry>"   a6g lock <name> [--slots N] [--wait-min M] -- <cmd>   a6g drain <role…>|off
  a6g gate [--quick]   a6g env up|down|restart|reset|status   a6g env up|down --branch <b>   a6g finish   a6g progress
                                      (yours: a6g env down --branch <b> --gone strikes off one you took down yourself)
  a6g pages run|shots|status|done   a6g e2e run|try|status|done   a6g harness check   a6g complete
  a6g walk start|look|data|record     a walker's: one journey through the running app as one kind of person, recorded
                                      (.a6g/app.json turns walks on)  ·  a6g walk status [<team>] where each stands.
                                      A team whose journeys are whole walks as one of the people in them (below)
  a6g release prepare|ready|drop      the planner's or the releaser's: a release, worded for people, for you to put live
  a6g release fault <id> reproduced|unexplained   the responder's: a test that shows a live fault, run before it's a task
  a6g pr --title "…" --body-file <file>   the planner's pull request into the branch you promote (push.pullRequest)

The task graph (a6g task help lists every form)
  a6g task add|list|show|note|graph   anyone on the team: findings go to triage, the planner's work is proposed
  a6g task edit|score|status|import   the planner: shape, score (the gate and the matrix) and move tasks
  a6g task approve|reject|research|escalate <id>   the approver (or you), within team.json approval
  a6g task hands-off <id> --reason "…" [--until <ids>]  ·  hands-on <id>   the planner (or you): keep code from acting on
                                      one task, until those are done or until it's given back
  a6g task claim [<id>]  ·  release <id>  ·  submit <id>   builders, testers and the scaffolder take the next task
  a6g decision record|route|agreement|list|show|note   what the team decided in your place, and why it didn't ask:
                                      the planner records each (a6g decision help); the working agreement routes it
  a6g decision review <id> agree|overturn [--note "…"]   yours: agree, or overturn it and say what to do instead
  a6g council open|close|show|list      the council that weighs a question before it reaches you: a few members, each from
                                      one seat, score its options; one they all rank the same way is decided and
                                      flagged for you, the rest reach you with each option's score (a6g council help)
  a6g principle list|withdraw           the principles you confirmed with your answers: the team decides what they cover
                                      itself, and flags it for you (a6g task answer <id> --recommended --principle
                                      confirms the one a question carries; a6g principle help)
  a6g direction ask|show|list|answer    where the product goes next: when the team has capacity it proposes a bigger
                                      scope or a new direction, as one decision for you to accept, hold off or turn
                                      down (a6g direction help)
  a6g journey record|show|read|settle|verdict|status   whole journeys (team.json journeys.whole): who is in each, every
                                      state it can be in, what each person sees and is told, and the panel that
                                      uses it once it's built (a6g journey help)
  a6g walk start <journey> --as <person>   where journeys are whole: use the product as one person in a journey, every
                                      step recorded (a6g walk help)
  a6g release status [--team <team>]  ·  a6g release settings --file <names.txt>   what waits to be promoted and what stops it; the
                                      names production has set are yours to give, never a value
  a6g benchmark <file.json>           how many of the defects known to be in one version a panel found
  a6g request add|list|show|note|reject   stakeholders' feature requests (you add them; the planner promotes them)
  a6g cycle close --report-file <f> | list   a cycles team's cycles (team.json mode "cycles")
  a6g blast [<ref>] [--base <branch>] [--json]   what a change touches: importers, related files, tests, UI, critical paths
  a6g serve [--port 4600] [--host …]   your page for a team: the request form, proposals to approve, the board and graph
`;

const [command = "help", ...args] = process.argv.slice(2);

// A team pinned to another installed version runs that version's commands, so a person's `a6g` and an agent's
// behave the same. Agents already arrive on the right version (their instance sets A6G_VERSION). A source checkout
// (node bin/a6g.ts, anywhere outside ~/.a6g/versions) never hands over: it runs its own code, whatever the team pins.
const installed = (): boolean => {
  if (!existsSync(versionsDir)) return false;
  const root = realpathSync(FACTORY_ROOT);
  const versions = realpathSync(versionsDir);
  return root.startsWith(`${versions}${sep}`);
};
function handOver(): void {
  if (!installed()) return;
  if (
    process.env.A6G_HANDED_OVER ||
    [
      "help",
      "--help",
      "-h",
      "self-install",
      "versions",
      "doctor",
      "setup",
      "watchdog",
      "teams",
      "clean",
      "subscriptions",
      "projects",
      "init",
      "upgrade",
      "backup",
      "restore",
      "support",
      // The watchdog starts it on its own version, whatever the team pins (lib/actions.ts).
      "act",
      "connect",
      "disconnect",
      "mcp",
      "--version",
    ].includes(command)
  )
    return;
  let home: string | null = null;
  const words = args.filter((arg) => !arg.startsWith("-"));
  // a6g handoffs check <team>: the team comes after the verb.
  // A bench's runs (r3) aren't teams.
  // So it does for a6g walk status <team>; a walk's other words name none (start 12, 3 press 4).
  const verbs: Record<string, string[]> = {
    handoffs: ["show", "check", "graph", "init", "use", "mode", "try", "history", "back"],
    dispatch: ["run", "report", "step"],
    audit: ["show", "verify", "export"],
    bench: ["import", "run", "show", "compare"],
    config: ["show", "explain"],
  };
  // a6g release promote r3 --team <team>: what's named isn't the team.
  const flagged = command === "release" && args.includes("--team") ? args[args.indexOf("--team") + 1] : undefined;
  const verb = verbs[command]?.includes(words[0] ?? "") ? words[0] : undefined;
  const named =
    command === "release"
      ? flagged
      : command === "walk"
        ? words[0] === "status"
          ? words[1]
          : undefined
        : verb === undefined
          ? words[0]
          : command === "bench"
            ? words.slice(1).find((word) => !/^r\d+$/.test(word))
            : words[verb === "explain" ? 2 : 1];
  const entry = named ? readRegistry(named) : null;
  if (entry) home = entry.home;
  else if (
    ["register", "sync", "check", "handoffs", "ready", "walk", "bench", "config"].includes(command) &&
    named &&
    existsSync(teamFile(resolve(named)))
  )
    home = resolve(named);
  else home = findHome();
  if (!home || !existsSync(teamFile(home))) return;
  let pin: string | undefined;
  try {
    pin = (JSON.parse(readFileSync(teamFile(home), "utf8")) as { factory?: string }).factory;
  } catch {
    return;
  }
  if (!pin || !VERSION_NAME.test(pin)) return;
  if (pin === PACKAGE.version || !existsSync(versionDir(pin)) || realpathSync(versionDir(pin)) === realpathSync(FACTORY_ROOT)) return;
  // A command the team's version doesn't have yet says so, rather than that version's "no command".
  const LOG = "keeps no decision log or working agreement";
  const since: Record<string, { file: string; lacks: string }> = {
    agreement: { file: "lib/commands/agreement.ts", lacks: LOG },
    decision: { file: "lib/commands/decision.ts", lacks: LOG },
    ditto: { file: "lib/commands/ditto.ts", lacks: "doesn't connect a team to Ditto" },
    council: { file: "lib/commands/council.ts", lacks: "has no council" },
    direction: { file: "lib/commands/direction.ts", lacks: "has no direction proposals" },
    config: { file: "lib/commands/config.ts", lacks: "doesn't explain its settings" },
    dispatch: { file: "lib/commands/dispatch.ts", lacks: "has no code that does hand-offs" },
    handoffs: { file: "lib/commands/handoffs.ts", lacks: "has no map of its hand-offs" },
    principle: { file: "lib/commands/principle.ts", lacks: "keeps no principles" },
    journey: { file: "lib/commands/journey.ts", lacks: "keeps no journey records" },
    benchmark: { file: "lib/commands/benchmark.ts", lacks: "scores no panels" },
    walk: { file: "lib/commands/walk.ts", lacks: "has no walks" },
    ready: { file: "lib/commands/ready.ts", lacks: "has no app checklist" },
    audit: { file: "lib/commands/audit.ts", lacks: "keeps no audit trail" },
    bench: { file: "lib/commands/bench.ts", lacks: "has no test bench" },
    release: { file: "lib/commands/release.ts", lacks: "has no previews or releases" },
  };
  const newer = since[command];
  if (newer && !existsSync(resolve(versionDir(pin), newer.file))) {
    console.error(`a6g ${command}: this team runs factory ${pin}, which ${newer.lacks}; a6g upgrade <team> moves it to ${PACKAGE.version}`);
    process.exit(2);
  }
  const result = spawnSync(process.execPath, [entryOf(versionDir(pin)), command, ...args], {
    stdio: "inherit",
    env: { ...process.env, A6G_HANDED_OVER: "1" },
  });
  process.exit(result.status ?? 1);
}

// Each command resolves to its exit code (or nothing, for 0).
const COMMANDS: Record<string, () => Promise<number | void>> = {
  doctor: () => import("../lib/commands/doctor.ts").then((m) => m.doctor(args)),
  setup: () => import("../lib/commands/setup.ts").then((m) => m.setup(args)),
  init: () => import("../lib/commands/init.ts").then((m) => m.init(args)),
  check: () => import("../lib/commands/check.ts").then((m) => m.check(args)),
  register: () => import("../lib/commands/team.ts").then((m) => m.register(args)),
  sync: () => import("../lib/commands/team.ts").then((m) => m.register(args)),
  clean: () => import("../lib/commands/clean.ts").then((m) => m.clean(args)),
  unregister: () => import("../lib/commands/team.ts").then((m) => m.unregister(args)),
  start: () => import("../lib/commands/team.ts").then((m) => m.start(args)),
  backup: () => import("../lib/commands/backup.ts").then((m) => m.backup(args)),
  support: () => import("../lib/commands/support.ts").then((m) => m.support(args)),
  restore: () => import("../lib/commands/backup.ts").then((m) => m.restore(args)),
  pause: () => import("../lib/commands/team.ts").then((m) => m.pause(args)),
  resume: () => import("../lib/commands/team.ts").then((m) => m.resume(args)),
  budget: () => import("../lib/commands/team.ts").then((m) => m.budget(args)),
  agreement: () => import("../lib/commands/agreement.ts").then((m) => m.agreement(args)),
  subscriptions: () => import("../lib/commands/subscriptions.ts").then((m) => m.subscriptions(args)),
  handoffs: () => import("../lib/commands/handoffs.ts").then((m) => m.handoffs(args)),
  config: () => import("../lib/commands/config.ts").then((m) => m.config(args)),
  dispatch: () => import("../lib/commands/dispatch.ts").then((m) => m.dispatch(args)),
  walk: () => import("../lib/commands/walk.ts").then((m) => m.walk(args)),
  ready: () => import("../lib/commands/ready.ts").then((m) => m.ready(args)),
  audit: () => import("../lib/commands/audit.ts").then((m) => m.audit(args)),
  bench: () => import("../lib/commands/bench.ts").then((m) => m.bench(args)),
  release: () => import("../lib/commands/release.ts").then((m) => m.release(args)),
  rotate: () => import("../lib/commands/team.ts").then((m) => m.rotate(args)),
  act: () => import("../lib/commands/act.ts").then((m) => m.act(args)),
  status: () => import("../lib/commands/team.ts").then((m) => m.status(args)),
  teams: () => import("../lib/commands/team.ts").then((m) => m.teams()),
  prompt: () => import("../lib/commands/team.ts").then((m) => m.prompt(args)),
  upgrade: () => import("../lib/commands/team.ts").then((m) => m.upgrade(args)),
  metrics: () => import("../lib/commands/metrics.ts").then((m) => m.run(args)),
  watchdog: () => import("../lib/commands/watchdog.ts").then((m) => m.watchdog(args)),
  projects: () => import("../lib/commands/projects.ts").then((m) => m.projects(args)),
  connect: () => import("../lib/commands/connect.ts").then((m) => m.connect(args)),
  disconnect: () => import("../lib/commands/connect.ts").then((m) => m.disconnect(args)),
  mcp: () => import("../lib/commands/mcp.ts").then((m) => m.mcp(args)),
  ditto: () => import("../lib/commands/ditto.ts").then((m) => m.ditto(args)),
  "self-install": () => import("../lib/commands/install.ts").then((m) => m.selfInstall(args)),
  versions: () => import("../lib/commands/install.ts").then((m) => m.versions(args)),
  merge: () => import("../lib/commands/merge.ts").then((m) => m.run(args)),
  verdict: () => import("../lib/commands/tools.ts").then((m) => m.verdict(args)),
  log: () => import("../lib/commands/tools.ts").then((m) => m.log(args)),
  lock: () => import("../lib/commands/tools.ts").then((m) => m.lock(args)),
  gate: () => import("../lib/commands/tools.ts").then((m) => m.gate(args)),
  env: () => import("../lib/commands/tools.ts").then((m) => m.env(args)),
  finish: () => import("../lib/commands/tools.ts").then((m) => m.finish()),
  complete: () => import("../lib/commands/tools.ts").then((m) => m.complete()),
  e2e: () => import("../lib/commands/e2e.ts").then((m) => m.e2e(args)),
  harness: () => import("../lib/commands/harness.ts").then((m) => m.harness(args)),
  progress: () => import("../lib/commands/tools.ts").then((m) => m.progress()),
  drain: () => import("../lib/commands/tools.ts").then((m) => m.drain(args)),
  pages: () => import("../lib/commands/pages.ts").then((m) => m.run(args)),
  pr: () => import("../lib/commands/pr.ts").then((m) => m.pr(args)),
  task: () => import("../lib/commands/task.ts").then((m) => m.task(args)),
  decision: () => import("../lib/commands/decision.ts").then((m) => m.decision(args)),
  council: () => import("../lib/commands/council.ts").then((m) => m.council(args)),
  principle: () => import("../lib/commands/principle.ts").then((m) => m.principle(args)),
  direction: () => import("../lib/commands/direction.ts").then((m) => m.direction(args)),
  journey: () => import("../lib/commands/journey.ts").then((m) => m.journey(args)),
  benchmark: () => import("../lib/commands/benchmark.ts").then((m) => m.benchmark(args)),
  request: () => import("../lib/commands/request.ts").then((m) => m.request(args)),
  cycle: () => import("../lib/commands/cycle.ts").then((m) => m.cycle(args)),
  blast: () => import("../lib/commands/blast.ts").then((m) => m.blast(args)),
  serve: () => import("../lib/commands/serve.ts").then((m) => m.serve(args)),
};

if (["help", "--help", "-h"].includes(command)) {
  process.stdout.write(HELP);
  process.exit(0);
}
// --help (or -h) on a command shows what the help says of it, and runs nothing: `a6g init --help` made a checkout,
// and `a6g e2e try --help` started a run. Words after "--" are a command's own (a6g lock … -- <command> -h).
// The commands with a usage of their own say it themselves.
const OWN_USAGE = ["task", "decision", "council", "principle", "direction", "request", "agreement", "ditto", "journey", "walk", "release"];
const own = args.indexOf("--");
if (!OWN_USAGE.includes(command) && (own === -1 ? args : args.slice(0, own)).some((arg) => arg === "--help" || arg === "-h")) {
  const lines = HELP.split("\n");
  const said: string[] = [];
  for (const [i, line] of lines.entries()) {
    if (!new RegExp(`\\ba6g ${command}\\b`).test(line)) continue;
    said.push(line);
    // The lines that go on from it: indented further than a command's own line.
    for (const next of lines.slice(i + 1)) {
      if (!/^ {10,}\S/.test(next) || /^\s+a6g /.test(next)) break;
      said.push(next);
    }
  }
  process.stdout.write(said.length ? `${[...new Set(said)].join("\n")}\n` : HELP);
  process.exit(0);
}
if (command === "--version") {
  console.info(PACKAGE.version);
  process.exit(0);
}
const run = COMMANDS[command];
if (!run) {
  console.error(`a6g: no command ${command}\n`);
  process.stdout.write(HELP);
  process.exit(2);
}
handOver();
try {
  const code = await run();
  process.exitCode = typeof code === "number" ? code : 0;
} catch (error) {
  console.error(`a6g ${command}: ${(error as Error).message}`);
  process.exitCode = (error as { problems?: unknown }).problems ? 2 : 1;
}
