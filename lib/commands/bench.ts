// a6g bench: tries a role, with a prompt and a model, on code whose defects are known, and compares two tries
// (lib/bench.ts). The operator's: a run starts Claude sessions and spends money, so it takes --spend, and without it
// says what it would do and stops.
//
//   a6g bench import [<team>|<checkout>]                    cases from the team's finished bugs, into .a6g/bench.json
//   a6g bench run [<team>|<checkout>] --role reviewer [--model m] [--prompt <file>] [--cases t41,t52] --spend <dollars>
//   a6g bench show [<run>] [<team>|<checkout>] [--json]     the runs, or one: what it found, missed and made up
//   a6g bench compare <run> <run> [<team>|<checkout>]       two of them, over the cases both answered
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BROWSER_TOOLS, browserServers, noApp, runningCase } from "../bench-app.ts";
import {
  BENCH_NOTE,
  benchFile,
  type BenchRun,
  type Case,
  casesFrom,
  compareRuns,
  createRun,
  type Finding,
  loadBench,
  loadCases,
  readRuns,
  runCases,
  type Runner,
  saveRun,
  type Score,
  score,
  WALK_NOTE,
} from "../bench.ts";
import { browserProblem } from "../browser.ts";
import { type LoadedTeam, loadTeam } from "../config.ts";
import { defaultModel, MODEL_ID, modelId } from "../models.ts";
import { defaultRunDir, FACTORY_ROOT } from "../paths.ts";
import { isSecretFile } from "../policies.ts";
import { operatorOnly } from "../session.ts";
import { openTeamStore } from "../tasks/ops.ts";
import type { Device } from "../walks.ts";
import { hash, type Options, parseArgs, sh, teamEnv, text, which, writeJson } from "../util.ts";
import { homeOf } from "./ready.ts";

const USAGE = `usage: a6g bench import [<team>|<checkout>]
       a6g bench run [<team>|<checkout>] --role <role> [--model <model>] [--prompt <file>] [--cases <id>,<id>] --spend <dollars>
       a6g bench show [<run>] [<team>|<checkout>] [--json]
       a6g bench compare <run> <run> [<team>|<checkout>] [--json]`;
const OPTIONS: Record<string, string[]> = { import: [], run: ["role", "model", "prompt", "cases", "spend"], show: ["json"], compare: ["json"] };
// The roles whose work is reading or writing code, and the walker, who has only the app: each of its cases runs in an
// environment of its own (lib/bench-app.ts).
const ROLES = ["reviewer", "security-reviewer", "ux-specialist", "tester", "builder", "scaffolder", "walker"];
const RUN = /^r\d+$/;
const CHECK_MIN = 20;
const SESSION_MIN = 60;

class Refused extends Error {}
const refuse = (reason: string): never => {
  throw new Refused(reason);
};
const git = (home: string, ...args: string[]) => spawnSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const money = (dollars: number): string => `$${dollars.toFixed(2)}`;
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

// The code as it was at a commit, in a folder of its own outside the repository: no history, so the fix can't be read
// in it; none of the team's notes, which may name the defect; and no secrets files.
export function scratchCopy(home: string, commit: string): { dir: string; remove: () => void } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "a6g-bench-")));
  const remove = (): void => rmSync(root, { recursive: true, force: true });
  try {
    const dir = join(root, "code");
    mkdirSync(dir);
    const tar = join(root, "code.tar");
    const packed = git(home, "archive", "--format=tar", "-o", tar, commit);
    if (packed.status !== 0) throw new Error(`${commit.slice(0, 9)} isn't in ${home}: ${packed.stderr.trim().split("\n")[0]}`);
    const unpacked = spawnSync("tar", ["-xf", tar, "-C", dir], { encoding: "utf8" });
    if (unpacked.status !== 0) throw new Error(`couldn't unpack ${commit.slice(0, 9)}: ${unpacked.stderr.trim().split("\n")[0]}`);
    rmSync(tar);
    rmSync(join(dir, ".a6g"), { recursive: true, force: true });
    for (const path of git(home, "ls-tree", "-r", "--name-only", "-z", commit).stdout.split("\0"))
      if (path && isSecretFile(path)) rmSync(join(dir, path), { force: true });
    return { dir, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

const findingsSchema = (place: "file" | "page", is: string): unknown => ({
  type: "object",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: { what: { type: "string", description: "what goes wrong, and for whom" }, [place]: { type: "string", description: is } },
        required: ["what", place],
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
});
const IN_CODE = findingsSchema("file", "its path from this folder");
const IN_APP = findingsSchema("page", "the page's path in the app");

// One Claude Code session: restricted to the copy's files, with no shell, web, plugins, settings or MCP servers, and
// its own limit on what it spends. Costs are Claude Code's own estimate, on a subscription too. A walker's has a browser
// as well (`servers`), and of the files only the pictures it takes.
const claudeRunner =
  (serversFor: (dir: string, device: Device) => string): Runner =>
  async ({ model, instructions, ask, works, dir, cap, app, device = "phone" }) => {
    const env = teamEnv();
    for (const name of Object.keys(env)) if (name.startsWith("A6G_")) delete env[name];
    const session = spawnSync(
      "claude",
      [
        "-p",
        "--restricted",
        "--strict-mcp-config",
        "--no-session-persistence",
        ...["--permission-prompts", "none"],
        ...["--permission-mode", works ? "acceptEdits" : "dontAsk"],
        ...["--tools", works ? "Read,Grep,Glob,Edit,Write" : app ? "Read" : "Read,Grep,Glob"],
        ...(app ? ["--mcp-config", serversFor(dir, device), "--allowedTools", ["Read", ...BROWSER_TOOLS].join(",")] : []),
        ...["--model", model],
        ...["--max-budget-usd", cap.toFixed(2)],
        ...["--append-system-prompt", instructions],
        ...["--output-format", "json"],
        ...(works ? [] : ["--json-schema", JSON.stringify(app ? IN_APP : IN_CODE)]),
      ],
      { cwd: dir, env, input: ask, encoding: "utf8", timeout: SESSION_MIN * 60_000, maxBuffer: 64 * 1024 * 1024 }
    );
    let said: { is_error?: boolean; subtype?: string; result?: string; total_cost_usd?: number; structured_output?: { findings?: Finding[] } } = {};
    try {
      said = JSON.parse(session.stdout) as typeof said;
    } catch {
      // Nothing it can be read by. One that never started spent nothing; one that was cut off, nobody can say.
      const why = session.error?.message ?? session.stderr.trim().split("\n").at(-1) ?? "";
      const began = Boolean(session.signal) || (session.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
      return { findings: [], cost: began ? null : 0, problem: `claude: ${why.slice(0, 200) || `exit ${session.status}`}` };
    }
    const cost = typeof said.total_cost_usd === "number" ? said.total_cost_usd : null;
    const findings = said.structured_output?.findings;
    if (said.is_error || session.status !== 0 || (!works && !Array.isArray(findings)))
      return {
        findings: [],
        cost,
        problem: `claude: ${(said.result ?? "").trim().split("\n")[0]?.slice(0, 200) || (said.subtype ?? "it gave no answer")}`,
      };
    return { findings: findings ?? [], cost };
  };

const instructionsOf = (role: string, file: string | undefined): { from: string; words: string } => {
  const path = file ? resolve(file) : join(FACTORY_ROOT, "plugin", "agents", `${role}.md`);
  if (!existsSync(path)) return refuse(`no file ${path}`);
  // An agent file's own settings, at its head, aren't instructions.
  const words = readFileSync(path, "utf8")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim();
  return words ? { from: file ? path : `the ${role}'s own`, words } : refuse(`${path} says nothing`);
};

async function importCases(home: string, team: LoadedTeam): Promise<number> {
  if (team.board.type !== "tasks") return refuse("this team keeps its work on GitHub issues, so there are no finished tasks to make cases of");
  const { app, cases: had } = loadBench(home);
  const store = await openTeamStore(team, process.env.A6G_RUN ? resolve(process.env.A6G_RUN) : defaultRunDir(team.name), home);
  const tasks = await store.tasks.all().finally(() => store.close());
  const { cases, skipped } = casesFrom(
    tasks,
    {
      before: (sha) => {
        const parent = git(home, "rev-parse", "--verify", "--quiet", `${sha}^1`);
        return parent.status === 0 ? parent.stdout.trim() : null;
      },
      changed: (sha) => git(home, "diff", "--name-only", "--no-renames", "-z", `${sha}^1`, sha).stdout.split("\0").filter(Boolean),
    },
    had
  );
  if (cases.length) writeJson(benchFile(home), { ...(app ? { app } : {}), cases: [...had, ...cases] });
  console.info(
    `${plural(cases.length, "new case")} (${plural(cases.flatMap((c) => c.defects ?? []).length, "defect")})${cases.length ? ` in ${benchFile(home)}` : ""}${had.length ? `, beside the ${had.length} there` : ""}`
  );
  for (const { id, why } of skipped) console.info(`  left out #${id}: ${why}`);
  if (cases.length)
    console.info(
      'Read them over: "words" are what a finding of each would say, taken from its title, and yours to put right. Then commit it: the merge queue waits while a file it keeps has changes'
    );
  return 0;
}

function pickCases(cases: Case[], home: string, named: string | undefined): Case[] {
  if (!cases.length) return refuse(`no cases: a6g bench import makes them from finished bugs, or write ${benchFile(home)}`);
  if (named === undefined) return cases;
  const ids = named.split(",").map((id) => id.trim());
  const missing = ids.filter((id) => !cases.some((c) => c.id === id));
  if (missing.length) return refuse(`--cases: no case ${missing.join(", ")}`);
  return cases.filter((c) => ids.includes(c.id));
}

async function run(home: string, team: LoadedTeam, options: Options): Promise<number> {
  const role = text(options["role"]) ?? refuse(`which role? --role ${ROLES.join("|")}`);
  if (!ROLES.includes(role)) return refuse(`--role: ${ROLES.join(", ")}, not ${role}`);
  const model = modelId(text(options["model"]) ?? team.roles[role]?.model ?? defaultModel(role));
  if (!MODEL_ID.test(model)) return refuse(`--model: ${model} isn't a model's name`);
  const { app, cases: all } = loadBench(home);
  const walks = role === "walker";
  const place = { home, team, run: process.env.A6G_RUN ? resolve(process.env.A6G_RUN) : defaultRunDir(team.name) };
  const missing = walks ? noApp(place, app) : null;
  if (missing) return refuse(missing);
  const picked = pickCases(all, home, text(options["cases"]));
  const cases = walks ? picked.filter((c) => c.walk) : picked;
  if (!cases.length) return refuse('no case says who a walker is and what they want: give one a "walk" (docs/bench.md)');
  if (cases.length < picked.length) console.info(`left out, with no "walk" in them: ${picked.flatMap((c) => (c.walk ? [] : [c.id])).join(", ")}`);
  const { from, words } = instructionsOf(role, text(options["prompt"]));
  const plan = `${plural(cases.length, "case")}, one session each: the ${role} on ${model}, with ${from === `the ${role}'s own` ? "its own instructions" : from}`;
  const given = text(options["spend"]);
  if (given === undefined)
    return refuse(`${plan}. It starts Claude sessions and spends money, or a subscription's allowance: say how much it may, --spend <dollars>`);
  const cap = Number(given.replace(/^\$/, ""));
  if (!Number.isFinite(cap) || cap <= 0) return refuse(`--spend: dollars, not ${given}`);
  if (!which("claude")) return refuse("Claude Code (claude) isn't on PATH");
  const noBrowser = walks ? browserProblem() : null;
  if (noBrowser) return refuse(noBrowser);
  const record = createRun(home, {
    at: new Date().toISOString(),
    role,
    model,
    prompt: { from, hash: hash(words).slice(0, 12) },
    cap,
    spent: 0,
    cases: [],
  });
  const say = (said: string): void => console.info(`  ${said}`);
  console.info(`bench ${record.id}: ${plan}, up to ${money(cap)}`);
  const result = await runCases(
    cases,
    { role, model, instructions: `${words}\n\n${walks ? WALK_NOTE : BENCH_NOTE}` },
    {
      cap,
      runner: claudeRunner((dir, device) => browserServers(place, dir, device)),
      copy: ({ id, commit }) => (walks ? runningCase(place, { commit, name: `${record.id}-${id}`, app, say }) : scratchCopy(home, commit)),
      trouble: say,
      check: (command, dir) => sh(command, { cwd: dir, env: teamEnv(), timeoutMs: CHECK_MIN * 60_000 }).code === 0,
      saved: ({ cases: so, spent }) => {
        saveRun(home, { ...record, cases: so, spent });
        const last = so.at(-1);
        console.info(
          `  ${last?.case}: ${last?.problem ?? (last?.done === undefined ? plural(last?.findings.length ?? 0, "finding") : last.done ? "done" : "not done")}, ${money(last?.cost ?? 0)}`
        );
      },
    }
  );
  const done: BenchRun = { ...record, ...result };
  saveRun(home, done);
  if (done.stopped) console.info(`stopped: ${done.stopped}`);
  console.info(`${done.id}: ${scoreLine(score(done, loadCases(home)))}. a6g bench show ${done.id} has each`);
  return done.cases.some((ran) => !ran.problem) ? 0 : 1;
}

const scoreLine = (s: Score): string =>
  [
    s.defects ? `found ${s.found.length} of ${plural(s.defects, "defect")}` : null,
    s.defects ? `${s.unknown} that aren't known defects` : null,
    s.work ? `did ${s.done.length} of ${plural(s.work, "piece")} of work` : null,
    `${money(s.cost)}${s.found.length ? `, ${money(s.cost / s.found.length)} a defect` : ""}`,
    s.failed.length ? `${plural(s.failed.length, "case")} gave no answer` : null,
  ]
    .filter(Boolean)
    .join(", ");
const whereOf = ({ file, page }: Finding): string => file ?? page ?? "";
const runLine = (r: BenchRun): string => `${r.id}  ${r.at.slice(0, 16).replace("T", " ")}  ${r.role} on ${r.model}, ${r.prompt.from} (${r.prompt.hash})`;

function show(home: string, id: string | undefined, json: boolean): number {
  const cases = loadCases(home);
  const runs = readRuns(home);
  if (!id) {
    if (json) console.info(JSON.stringify({ cases, runs: runs.map((r) => ({ ...r, score: score(r, cases) })) }, null, 2));
    else {
      console.info(`${plural(cases.length, "case")} in ${benchFile(home)}, ${plural(cases.flatMap((c) => c.defects ?? []).length, "known defect")}`);
      for (const r of runs) console.info(`${runLine(r)}\n    ${scoreLine(score(r, cases))}`);
      if (!runs.length) console.info("No runs yet: a6g bench run --role <role> --spend <dollars>");
    }
    return 0;
  }
  const r = runs.find((other) => other.id === id) ?? refuse(`no run ${id}`);
  const scored = score(r, cases);
  if (json) {
    console.info(JSON.stringify({ ...r, score: scored }, null, 2));
    return 0;
  }
  console.info(`${runLine(r)}\n${scoreLine(scored)}${r.stopped ? `\nstopped: ${r.stopped}` : ""}`);
  const what = (defect: string): string => cases.flatMap((c) => c.defects ?? []).find((d) => d.id === defect)?.what ?? "";
  for (const ran of r.cases) {
    console.info(
      `\n${ran.case}: ${money(ran.cost)}, ${ran.seconds} s${ran.problem ? `. No answer: ${ran.problem}` : ran.done === undefined ? "" : ran.done ? ". Done" : ". Not done"}`
    );
    const s = scored.cases.find((other) => other.case === ran.case);
    if (scored.gone.includes(ran.case)) console.info("  no longer among the cases");
    for (const defect of s?.found ?? []) console.info(`  found   #${defect} ${what(defect)}`);
    for (const defect of s?.missed ?? []) console.info(`  missed  #${defect} ${what(defect)}`);
    for (const finding of s?.elsewhere ?? []) console.info(`  another case's   ${whereOf(finding)} ${finding.what}`);
    for (const finding of s?.unknown ?? []) console.info(`  not a known defect   ${whereOf(finding)} ${finding.what}`);
  }
  if (scored.unknown)
    console.info(
      "\nOne that isn't a known defect may be made up, or real and new: read them. If it's one of the known ones in other words, add its words to the case, and every run is scored again"
    );
  return 0;
}

function compare(home: string, [first, second]: string[], json: boolean): number {
  const runs = readRuns(home);
  const [a, b] = [first, second].map((id) => runs.find((r) => r.id === id) ?? refuse(`no run ${id}`)) as [BenchRun, BenchRun];
  const cases = loadCases(home);
  const c = compareRuns(a, b, cases);
  if (json) {
    console.info(JSON.stringify(c, null, 2));
    return 0;
  }
  if (!c.shared.length) return refuse(`${a.id} and ${b.id} answered no case in common`);
  console.info(`Over the ${plural(c.shared.length, "case")} both answered:`);
  for (const [r, s] of [
    [a, c.a],
    [b, c.b],
  ] as const)
    console.info(`${runLine(r)}\n    ${scoreLine(s)}`);
  console.info(`only ${a.id}: ${c.onlyA.join(", ") || "nothing"}\nonly ${b.id}: ${c.onlyB.join(", ") || "nothing"}`);
  const apart = c.onlyA.length + c.onlyB.length;
  console.info(
    !apart
      ? "They got the same, so what's left between them is the price and what they made up"
      : `If neither were better, a split this uneven would come up ${c.chance > 0.995 ? "nearly always" : `about ${Math.max(1, Math.round(c.chance * 100))} times in 100`}${c.chance > 0.05 ? ": too often to go by. More cases would tell" : ""}`
  );
  return 0;
}

export async function bench(argv: string[]): Promise<number> {
  operatorOnly("bench");
  const [verb = "", ...rest] = argv;
  const { positional, options } = parseArgs(rest, { booleans: ["json"] });
  const known = OPTIONS[verb];
  const odd = Object.keys(options).find((key) => !known?.includes(key));
  // Runs go by their number (r3); the other word, if any, is the team.
  const ids = positional.filter((word) => RUN.test(word));
  const named = positional.filter((word) => !RUN.test(word));
  const most = { show: 1, compare: 2 }[verb] ?? 0;
  if (!known || odd || named.length > 1 || ids.length > most || (verb === "compare" && ids.length !== 2)) {
    console.error(odd && known ? `bench ${verb}: --${odd} isn't an option\n${USAGE}` : USAGE);
    return 2;
  }
  try {
    const home = homeOf(named[0], USAGE);
    const json = options["json"] === true;
    if (verb === "show") return show(home, ids[0], json);
    if (verb === "compare") return compare(home, ids, json);
    const team = loadTeam(home, { strict: false });
    return verb === "import" ? await importCases(home, team) : await run(home, team, options);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`bench: ${error.message}`);
    return 2;
  }
}
