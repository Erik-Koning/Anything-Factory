// The app checklist (lib/ready.ts, a6g ready): what a team's .a6g/app.json may say, how each line is shown by what the
// factory recorded and never by anyone saying so, what goes stale, the open lines filed as work once, and the finish
// line that holds a level.
import { a6g, baseTeam, bash, commit, git, holds, makeRepo, ROOT, tmp, tool, write } from "./helpers.ts";
import { validator } from "./jsonschema.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam, type RawTeam } from "../lib/config.ts";
import { type Evidence, evidenceFile, readEvidence, writeEvidence } from "../lib/evidence.ts";
import { gather } from "../lib/commands/ready.ts";
import { auditPackages, licenceProblem, licencesNow, recordAudited } from "../lib/packages.ts";
import { stateDir } from "../lib/paths.ts";
import { compile } from "../lib/prompts.ts";
import {
  APP_KINDS,
  type Facts,
  GROUPS,
  isReady,
  LEVELS,
  linesToFile,
  RECORDED,
  loadApp,
  PROOFS,
  resolveApp,
  type Standing,
  standings,
  sweepFile,
} from "../lib/ready.ts";
import { leaksInTree } from "../lib/secrets.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { landedAt, newTask, type Task } from "../lib/tasks/model.ts";
import type { SpecResult } from "../lib/suite.ts";
import { fileAudit } from "../lib/verify.ts";

const json = (path: string): Record<string, unknown> => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as Record<string, unknown>;
const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const task = (fields: Partial<Task> & { id: string }): Task => ({
  ...newTask({ team: "fixture", title: `task ${fields.id}`, kind: "feature", status: "approved", by: "planner", ...fields }),
  version: 1,
  ...fields,
});
// An app with everything shown, for a test to take one thing away from.
const facts = (changes: Partial<Facts> = {}): Facts => ({
  now: NOW,
  head: HEAD,
  current: (sha) => sha === HEAD,
  landed: (t) => landedAt(t, (sha) => sha === HEAD),
  tasks: [task({ id: "1", kind: "journey" })],
  journeys: { problems: [], commit: HEAD, at: "2026-12-01T10:00:00.000Z" },
  criteria: { count: 2, tasks: 1, problems: [], commit: HEAD, at: "2026-12-01T10:00:00.000Z" },
  hollow: { tests: 3, problems: [] },
  phoneSafari: { problems: [], commit: HEAD, at: "2026-12-01T10:00:00.000Z" },
  weight: { problems: [], at: "2026-12-01T10:00:00.000Z" },
  walks: { problems: [], at: "2026-12-01T10:00:00.000Z" },
  states: { problems: [], at: "2026-12-01T10:00:00.000Z" },
  access: { tests: 2, failing: [], commit: HEAD, at: "2026-12-01T10:00:00.000Z" },
  secrets: [],
  sweep: { verdict: "pass", commit: OLD, at: "2026-11-25T10:00:00.000Z", note: "", changedSince: [] },
  packages: { problems: [], at: "2026-11-30T10:00:00.000Z" },
  licences: { problems: [], packages: 4 },
  pages: { problems: [], pages: 3, at: "2026-12-01T10:00:00.000Z" },
  ux: { problems: [], pages: 3, at: "2026-12-01T10:00:00.000Z" },
  evidence: () => null,
  ...changes,
});
const appOf = (raw: Record<string, unknown> = {}) => {
  const { app, problems } = resolveApp({ kind: "web-app", level: "launch", ...raw });
  assert.deepEqual(problems, []);
  return app;
};
const line = (lines: Standing[], id: string): Standing => lines.find((l) => l.id === id) as Standing;
const as = (home: string, role: string, run: string) => ({ cwd: home, env: { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run } });

describe("a team's .a6g/app.json", () => {
  test("the default covers the eight groups, and the schema takes it and lists what the loader does", () => {
    const schema = json("schema/app.schema.json") as {
      properties: { kind: { enum: string[] }; level: { enum: string[] } };
      $defs: { line: { properties: Record<string, { enum: string[] }> } };
    };
    const lines = Object.values(appOf().lines);
    assert.deepEqual([...new Set(lines.map((l) => l.group))].sort(), Object.keys(GROUPS).sort());
    assert.deepEqual(validator(schema)({ ...json("templates/app.json"), kind: "web-app", level: "launch" }), []);
    assert.deepEqual(schema.properties.kind.enum, Object.keys(APP_KINDS));
    assert.deepEqual(schema.properties.level.enum, [...LEVELS]);
    assert.deepEqual(schema.$defs.line.properties["group"]?.enum, Object.keys(GROUPS));
    assert.deepEqual(schema.$defs.line.properties["proof"]?.enum, Object.keys(PROOFS));
  });

  test("the kind of app says which lines it starts with", () => {
    assert.ok(appOf({ kind: "web-app" }).lines["data-export"]);
    assert.equal(appOf({ kind: "site" }).lines["data-export"], undefined);
    assert.equal(appOf({ kind: "api" }).lines["accessible"], undefined);
  });

  test("lists every problem, and refuses a setting nothing acts on", () => {
    const refused: [unknown, RegExp][] = [
      [[], /an object with kind, level and lines/],
      [{ levl: "launch" }, /levl: not a setting/],
      [{ level: "gold" }, /level: "preview", "launch", "enterprise"/],
      [{ kind: "game" }, /kind: "web-app", "site", "api"/],
      [{ lines: { terms: { leftOut: "" } } }, /lines\.terms\.leftOut: the reason it doesn't apply/],
      [{ lines: { terms: { leftOut: true } } }, /lines\.terms\.leftOut: the reason/],
      [{ lines: { terms: { title: "x" } } }, /lines\.terms\.title: not a setting/],
      [{ lines: { terms: { signed: { by: "A. Lawyer", on: "yesterday" } } } }, /signed\.on: the day they did/],
      [{ lines: { backups: { signed: { by: "me", on: "2026-11-01" } } } }, /backups\.signed: this line is shown by a record the factory's own/],
      [{ lines: { "our-own": { group: "works" } } }, /our-own\.title: what should be true/],
      [{ lines: { "our-own": { group: "works", title: "x", proof: "journeys" } } }, /our-own\.proof: "task", "person", "evidence"/],
      [{ lines: { "our-own": { group: "works", title: "x", proof: "task", check: "true" } } }, /check or proof, not both/],
      [{ lines: { Bad: { group: "works", title: "x" } } }, /Bad: a name in lower case/],
      [{ lines: { backups: { timeoutMin: 5 } } }, /timeoutMin: for a line with a check/],
      [{ kind: "site", lines: { "data-export": { leftOut: "none" } } }, /data-export: not a line for a site/],
      [{ licences: { allow: "x" } }, /licences\.allow: a list/],
    ];
    for (const [file, problem] of refused) assert.match(resolveApp(file).problems.join("\n"), problem, JSON.stringify(file));
  });

  test("a check, a sign-off, a level, a line left out and a line of the operator's own", () => {
    const app = appOf({
      level: "enterprise",
      lines: {
        languages: { leftOut: "English only" },
        "load-test": { check: "npm run load", days: 30 },
        terms: { signed: { by: "A. Lawyer", on: "2026-11-20", what: "fine for Canada" } },
        prices: { group: "works", title: "Prices match the till", level: "preview", check: "node prices.ts" },
      },
    });
    const lines = standings(app, facts());
    assert.deepEqual([line(lines, "languages").state, line(lines, "languages").what], ["left out", "English only"]);
    assert.equal(line(lines, "terms").state, "proven");
    assert.match(line(lines, "terms").what, /A\. Lawyer read it on 2026-11-20: fine for Canada/);
    assert.equal(line(lines, "prices").state, "open");
    assert.match(line(lines, "prices").what, /its check hasn't run/);
    assert.equal(app.lines["load-test"]?.proof, "check");
  });
});

describe("where a line stands", () => {
  const at = (id: string, changes: Partial<Facts> = {}, raw: Record<string, unknown> = {}): Standing =>
    line(standings(appOf({ level: "enterprise", ...raw }), facts(changes)), id);

  test("only the lines of the level asked about, and those below it", () => {
    const app = appOf({ level: "enterprise" });
    assert.ok(standings(app, facts(), "preview").every((l) => l.level === "preview"));
    assert.ok(standings(app, facts(), "launch").every((l) => l.level !== "enterprise"));
    assert.ok(standings(app, facts()).some((l) => l.level === "enterprise"));
  });

  test("each source shows its line, and says what's missing when it doesn't", () => {
    for (const id of ["journeys", "no-findings", "access", "secrets", "sweep", "packages", "licences", "accessible", "looked-at"])
      assert.equal(at(id).state, "proven", id);
    const open: [string, Partial<Facts>, RegExp][] = [
      ["journeys", { journeys: null }, /the suite hasn't run/],
      ["journeys", { tasks: [] }, /no journeys yet/],
      ["journeys", { journeys: { problems: ["no test is tagged @journey-1"], commit: HEAD, at: "2026-12-01T10:00:00.000Z" } }, /tagged @journey-1/],
      ["no-findings", { tasks: [task({ id: "7", kind: "bug", severity: "major", status: "triage" })] }, /1 is open: #7/],
      ["asserts", { hollow: { tests: 0, problems: [] } }, /no test was found in the suite/],
      ["access", { access: { tests: 2, failing: ["a member can't"], commit: HEAD, at: "2026-12-01T10:00:00.000Z" } }, /a member can't/],
      ["packages", { packages: { problems: ["lodash, in package-lock.json"], at: "2026-11-30T10:00:00.000Z" } }, /lodash/],
      ["access", { access: { tests: 0, failing: [], commit: HEAD, at: "2026-12-01T10:00:00.000Z" } }, /tagged @access/],
      ["secrets", { secrets: ["a live Stripe key at src/a.ts:3"] }, /src\/a\.ts:3/],
      ["sweep", { sweep: null }, /no sweep/],
      [
        "sweep",
        { sweep: { verdict: "pass", commit: OLD, at: "2026-11-25T10:00:00.000Z", note: "", changedSince: ["lib/auth.ts"] } },
        /changed since.*lib\/auth\.ts/,
      ],
      ["accessible", { pages: { problems: ["home: checks stale"], pages: 3, at: null } }, /home: checks stale/],
      ["accessible", { pages: { problems: [], pages: 0, at: null } }, /no page is listed/],
      ["journeys", { tasks: null }, /GitHub issues/],
    ];
    for (const [id, change, says] of open) {
      const found = at(id, change);
      assert.equal(found.state, "open", id);
      assert.match(found.what, says);
      assert.ok(found.needs, "and what it takes");
    }
  });

  test("evidence goes stale: for a commit whose code changed since, or older than the line allows", () => {
    const behind = at("journeys", { journeys: { problems: [], commit: OLD, at: "2026-11-30T10:00:00.000Z" } });
    assert.equal(behind.state, "stale");
    assert.match(behind.what, /at bbbbbbbbb: the code has changed since/);
    const old = at("packages", { packages: { problems: [], at: "2026-10-01T00:00:00.000Z" } });
    assert.equal(old.state, "stale");
    assert.match(old.what, /61 days ago; it holds for 14/);
    // A bill is of no commit: only its age counts.
    const bill: Evidence = { line: "cost", ok: true, what: "$41 in November", at: "2026-11-30T00:00:00.000Z", commit: null, by: "a6g cost" };
    assert.equal(at("cost", { evidence: (id) => (id === "cost" ? bill : null) }).state, "proven");
    assert.equal(at("terms", {}, { lines: { terms: { signed: { by: "A", on: "2025-01-01" } } } }).state, "stale", "a sign-off lasts a year");
  });

  test("a line someone has to build is shown by its own task, reviewed and merged, and by nothing else", () => {
    assert.equal(at("admin").state, "open");
    const mine = task({ id: "5", title: "An admin view", line: "admin", status: "building" });
    assert.match(at("admin", { tasks: [mine] }).what, /#5 is for it \(building\)/);
    const closed = { ...mine, status: "done" as const };
    assert.equal(at("admin", { tasks: [closed] }).state, "open", "closed without a merge shows nothing");
    assert.equal(at("admin", { tasks: [{ ...closed, sha: OLD }] }).state, "open", "handed in at a commit that merged nowhere");
    assert.equal(at("admin", { tasks: [{ ...closed, sha: HEAD }] }).state, "proven", "merged, and closed by hand");
    const history = [{ at: "2026-11-01T00:00:00.000Z", by: "merge-queue", what: "", from: "review", to: "done", sha: OLD }];
    const merged = at("admin", { tasks: [{ ...closed, sha: OLD, history }] });
    assert.equal(merged.state, "proven", "and later merges don't undo it");
    assert.match(merged.what, /#5 was reviewed and merged at bbbbbbbbb: An admin view/);
    assert.equal(
      at("admin", { tasks: [{ ...closed, sha: OLD, history, line: null, title: "admin" }] }).state,
      "open",
      "another task's title says nothing"
    );
  });

  test("what a person has to say waits for one", () => {
    const waiting = at("privacy-notice");
    assert.equal(waiting.state, "person");
    assert.equal(isReady([waiting]), false);
  });
});

describe("the open lines as work", () => {
  test("each is filed once, never one a task stands for, someone turned down, or only a person can show", () => {
    const app = appOf({ level: "launch" });
    const file = (tasks: Task[], changes: Partial<Facts> = {}) => linesToFile(app, standings(app, facts({ tasks, ...changes })), tasks);
    const first = file([]);
    const ids = first.file.map((l) => l.line);
    assert.ok(ids.includes("admin") && ids.includes("backups"));
    for (const id of ["terms", "privacy-notice", "no-findings", "sweep"]) assert.ok(!ids.includes(id), id);
    assert.match(first.file.find((l) => l.line === "admin")?.body ?? "", /never by anyone saying so/);

    const again = file([task({ id: "9", line: "admin", status: "proposed" }), task({ id: "10", line: "backups", status: "rejected" })]);
    assert.ok(!again.file.some((l) => l.line === "admin" || l.line === "backups"));
    assert.match(again.kept.find((k) => k.line === "backups")?.why ?? "", /#10 was turned down/);

    // Its work is done, and no evidence has come since: filing it again would only go round.
    const done = task({ id: "11", line: "backups", status: "done", sha: OLD, updatedAt: "2026-11-20T00:00:00.000Z" });
    assert.match(file([done]).kept.find((k) => k.line === "backups")?.why ?? "", /#11 is done, and nothing shows it since/);
    const failed: Evidence = { line: "backups", ok: false, what: "the restore failed", at: "2026-11-30T00:00:00.000Z", commit: null, by: "a6g backup" };
    assert.ok(
      file([done], { evidence: (id) => (id === "backups" ? failed : null) }).file.some((l) => l.line === "backups"),
      "it came back"
    );
  });
});

describe("a line filed once already", () => {
  const app = appOf({ level: "launch", lines: { "load-test": { check: "npm run load" } } });
  const [FILED, SHOWN, CLOSED, LATER] = ["01", "10", "20", "30"].map((day) => `2026-11-${day}T00:00:00.000Z`) as [string, string, string, string];
  const file = (at: string | null, ok = true) => {
    const tasks = [task({ id: "11", line: "load-test", status: "done", sha: OLD, createdAt: FILED, updatedAt: CLOSED })];
    const record: Evidence | null = at ? { line: "load-test", ok, what: "it held", at, commit: OLD, by: "check", check: "npm run load" } : null;
    const lines = standings(app, facts({ tasks, evidence: (id) => (id === "load-test" ? record : null) }), "launch");
    return linesToFile(app, lines, tasks);
  };
  const filed = (found: ReturnType<typeof file>) => found.file.some((l) => l.line === "load-test");

  test("is filed again when what showed it went stale, even if that came before its task closed", () => {
    assert.equal(filed(file(SHOWN)), true, "shown while its task was open, and the code has changed since");
    assert.equal(filed(file(LATER)), true);
    assert.equal(filed(file("2026-10-01T00:00:00.000Z")), false, "the task was for that very one, and nothing has shown it since");
    assert.equal(filed(file(null)), false);
    assert.equal(filed(file(SHOWN, false)), false, "never shown: its work is done, and its check has yet to run");
  });
});

describe("what a filed line says of closing it", () => {
  test("names the command, and who registers it, for one no merge closes", () => {
    const body = (id: string, lines: Record<string, unknown> = {}): string => {
      const app = appOf({ level: "enterprise", lines });
      return linesToFile(app, standings(app, facts({ tasks: [] })), []).file.find((l) => l.line === id)?.body ?? "";
    };
    const registers = /Building it doesn't close it.*ask the operator to register it in \.a6g\/app\.json.*a6g ready --check --line/s;
    for (const id of ["headers", "load-test", "slow-queries", "migrations", "cost", "usage", "unused"]) assert.match(body(id), registers, id);
    for (const id of Object.keys(RECORDED)) assert.match(body(id), /Building it doesn't close it\. What does: .*\.a6g\/release\.json/, id);
    assert.match(body("load-test", { "load-test": { check: "npm run load" } }), /a6g ready --check --line load-test runs its check \(npm run load\)/);
    assert.doesNotMatch(body("admin"), /close/, "its own task, merged, closes it");
  });
});

describe("the records", () => {
  test("evidence is kept whole, and one that doesn't hold up is said, never counted", () => {
    const home = makeRepo();
    const record: Evidence = { line: "backups", ok: true, what: "restored", at: "2026-12-01T00:00:00.000Z", commit: HEAD, by: "a6g backup" };
    writeEvidence(home, record);
    assert.deepEqual(readEvidence(home, "backups"), record);
    assert.equal(readEvidence(home, "rollback"), null);
    assert.throws(() => writeEvidence(home, { ...record, commit: "abc" }), /commit is neither/);
    writeFileSync(evidenceFile(home, "backups"), JSON.stringify({ ...record, line: "rollback" }));
    assert.deepEqual(readEvidence(home, "backups"), { problem: "it's for rollback" });
    writeFileSync(evidenceFile(home, "backups"), "{");
    assert.deepEqual(readEvidence(home, "backups"), { problem: "it isn't JSON" });
  });

  test("a live key in the files at the head is found, wherever it is, and a documentation one isn't", () => {
    const home = makeRepo();
    const body = "4eC39HqLyjWDarjtT1zdp7dcTYooMQauv";
    const run = (...args: string[]) => git(home, ...args);
    assert.deepEqual(leaksInTree(run, "HEAD"), []);
    const sha = commit(home, { "src/pay.ts": `const a = 1;\nconst key = "${["sk", "live", body].join("_")}";\n`, "docs/a.md": "AKIAIOSFODNN7EXAMPLE\n" });
    assert.deepEqual(
      leaksInTree(run, sha).map((leak) => [leak.kind, leak.file, leak.line]),
      [["a live Stripe key", "src/pay.ts", 2]]
    );
  });

  test("licences are read from the lockfile: one that asks something, or none, is named; a choice is fine", () => {
    assert.equal(licenceProblem("MIT"), null);
    assert.equal(licenceProblem("(MIT OR GPL-3.0)"), null);
    assert.match(licenceProblem("AGPL-3.0-only") ?? "", /AGPL/);
    assert.match(licenceProblem("(MIT AND GPL-3.0)") ?? "", /GPL/);
    assert.equal(licenceProblem("LGPL-3.0"), null, "using a library under the LGPL asks nothing of the app");
    const home = makeRepo(baseTeam(), {
      "package-lock.json": {
        lockfileVersion: 3,
        packages: {
          "": { name: "shop" },
          "node_modules/good": { license: "MIT" },
          "node_modules/odd": { license: "AGPL-3.0" },
          "node_modules/bare": {},
          "node_modules/tool": { license: "GPL-3.0", dev: true },
        },
      },
    });
    assert.deepEqual(licencesNow(home, []), { problems: ["odd is under AGPL-3.0", "bare names no licence"], packages: 3 });
    assert.deepEqual(licencesNow(home, ["odd", "bare"]).problems, []);
  });
});

describe("a6g ready", () => {
  const team = (overrides: RawTeam = {}) => baseTeam({ board: "tasks", ...overrides });
  const setup = (raw: RawTeam, app: Record<string, unknown> | null) => {
    const home = makeRepo(raw, app ? { ".a6g/app.json": app } : {});
    const run = tmp("a6g-run-");
    return { home, run, person: { cwd: home, env: { A6G_RUN: run } }, planner: as(home, "planner", run) };
  };

  test("a team with no checklist is as it was: the command says so, and the finish line doesn't ask", async () => {
    const { home, person, planner } = setup(team({ finish: "true" }), null);
    const said = await a6g(["ready"], person);
    assert.equal(said.code, 2);
    assert.match(said.out, /has no app checklist/);
    const finish = await a6g(["finish"], planner);
    assert.equal(finish.code, 0);
    assert.doesNotMatch(finish.out, /ready/);
    assert.doesNotMatch(compile(loadTeam(home), "planner"), /app checklist|a6g ready/);
    assert.match((await a6g(["verdict", "sweep", "app", "pass", "--ref", git(home, "rev-parse", "HEAD")], person)).out, /no app checklist/);
  });

  test("the operator starts the file, and no agent does", async () => {
    const { home, person, planner } = setup(team(), null);
    assert.match((await a6g(["ready", "--init"], planner)).out, /operator's/);
    assert.equal(existsSync(join(home, ".a6g/app.json")), false);
    assert.equal((await a6g(["ready", "--init", "--kind", "site"], person)).code, 0);
    assert.equal(loadApp(home)?.kind, "site");
    assert.equal((await a6g(["ready", "--init"], person)).code, 2, "never over a file that's there");
    const { code, out } = await a6g(["ready", "--level", "preview"], person);
    assert.equal(code, 1);
    assert.match(out, /Fixture team: not ready for preview, safe to show: 2 of 5 lines shown/);
    assert.match(out, /Works\n {2}open +journeys/);
    write(home, { ".a6g/app.json": { kind: "site", levl: 1 } });
    const broken = await a6g(["ready"], person);
    assert.equal(broken.code, 2);
    assert.match(broken.out, /levl: not a setting/);
    assert.match((await a6g(["check", home], person)).out, /FAIL {2}app\.json: levl/);
  });

  test("a registered check runs in the checkout, and what it showed goes stale with the code", async () => {
    const lines = {
      "load-test": { check: "echo slowest 210 ms; test -f src/app.ts" },
      prices: { group: "works", title: "Prices match", check: "echo they differ; exit 3" },
    };
    const { home, person, planner } = setup(team(), { kind: "web-app", level: "launch", lines });
    const ran = await a6g(["ready", "--check"], planner);
    assert.equal(ran.code, 1, ran.out);
    assert.match(ran.out, /ok load-test: slowest 210 ms/);
    assert.match(ran.out, /FAIL prices: its check failed: they differ/);
    const lineOf = async (id: string) =>
      (JSON.parse((await a6g(["ready", "--json"], person)).out) as { lines: Standing[] }).lines.find((l) => l.id === id) as Standing;
    assert.equal((await lineOf("load-test")).state, "proven");
    assert.equal((await lineOf("prices")).state, "open");
    commit(home, { ".a6g/lessons.md": "- one\n" });
    assert.equal((await lineOf("load-test")).state, "proven", "the team's notes change nothing it checked");
    commit(home, { "src/app.ts": "export const a = 2;\n" });
    assert.equal((await lineOf("load-test")).state, "stale");
    write(home, { ".a6g/app.json": { kind: "web-app", level: "launch", lines: { ...lines, "load-test": { check: "true" } } } });
    assert.match((await lineOf("load-test")).what, /hasn't run since it was registered/, "another command's evidence isn't this one's");
  });

  test("a check shows only what's committed on the team's branch, and only while the checkout stays put", async () => {
    const own = (more: Record<string, unknown>) => ({ kind: "web-app", level: "launch", lines: { mine: { group: "works", title: "Mine", ...more } } });
    const { home, person } = setup(team(), own({ check: "grep -q limit src/app.ts && echo limited" }));
    const check = () => a6g(["ready", "--check"], person);
    const mine = async () =>
      (JSON.parse((await a6g(["ready", "--json"], person)).out) as { lines: Standing[] }).lines.find((l) => l.id === "mine") as Standing;
    const kept = readFileSync(join(home, "src/app.ts"), "utf8");
    writeFileSync(join(home, "src/app.ts"), "export const limit = 5;\n");
    const loose = await check();
    assert.deepEqual([loose.code, /aren't committed \(src\/app\.ts\)/.test(loose.out)], [2, true], loose.out);
    writeFileSync(join(home, "src/app.ts"), kept);
    write(home, { "src/limit.ts": "" });
    assert.match((await check()).out, /aren't committed \(src\/limit\.ts\)/);
    git(home, "clean", "-qf", "src");
    assert.equal((await mine()).state, "open");
    git(home, "checkout", "-q", "-b", "a6g/b1-x");
    commit(home, { "src/app.ts": "export const limit = 5;\n" });
    assert.match((await check()).out, /only on a6g\/next/);
    git(home, "checkout", "-q", "a6g/next");
    // One that changes the checkout, or commits to it, shows nothing.
    for (const moves of ["echo x >> src/app.ts", "git commit -q --allow-empty -m x"]) {
      write(home, { ".a6g/app.json": own({ check: `${moves}; echo fine` }) });
      const moved = await check();
      assert.deepEqual([moved.code, /moved while its check ran/.test(moved.out)], [1, true], moved.out);
      git(home, "checkout", "-q", "--", "src/app.ts");
      assert.equal((await mine()).state, "open", moves);
    }
    // The team's own notes may be on their way to a commit.
    write(home, { ".a6g/app.json": own({ check: "echo fine" }), ".a6g/lessons.md": "- one\n" });
    assert.equal((await check()).code, 0);
    assert.equal((await mine()).state, "proven");
    // Its check taken away, what that check left isn't the evidence the line asks for now.
    write(home, { ".a6g/app.json": own({ proof: "evidence" }) });
    assert.equal((await mine()).state, "open");
  });

  test("what the suite's newest run and the package audit say is what the lines show", async () => {
    const lock = { lockfileVersion: 3, packages: { "": {} } };
    const home = makeRepo(team({ security: { audit: true } }), {
      ".a6g/app.json": { kind: "web-app", level: "launch" },
      "package-lock.json": lock,
      "e2e/pay.spec.ts": 'import { test } from "@playwright/test";\ntest("pays", async () => {});\n',
    });
    const run = tmp("a6g-run-");
    process.env.A6G_RUN = run;
    try {
      const app = loadApp(home) as NonNullable<ReturnType<typeof loadApp>>;
      const loaded = loadTeam(home, { strict: false });
      const store = fileStore(run, "fixture");
      const line = async (id: string): Promise<Standing> => standings(app, await gather(home, loaded, app)).find((l) => l.id === id) as Standing;
      const { id: _id, version: _version, ...journey } = task({ id: "1", kind: "journey" });
      await store.tasks.create(journey);

      const spec = (outcome: SpecResult["outcome"], ...tags: string[]): SpecResult => ({
        id: `s${tags.join()}`,
        file: "e2e/pay.spec.ts",
        title: `for ${tags.join() || "nobody"}`,
        project: "",
        tags,
        outcome,
      });
      const ran = (...specs: SpecResult[]): void => {
        const record = { commit: git(home, "rev-parse", "HEAD"), at: new Date().toISOString(), ran: true, timedOut: false, status: 0, specs, errors: [] };
        write(home, { ".a6g/run/state/e2e/history.json": [record] });
      };
      ran(spec("passed", "@journey-1"), spec("passed", "@access"));
      assert.deepEqual([(await line("journeys")).state, (await line("access")).state], ["proven", "proven"]);
      ran(spec("passed", "@journey-1"), spec("failed", "@access"));
      assert.equal((await line("access")).state, "open", "a failing access test shows nothing");
      ran(spec("passed", "@journey-1"), spec("failed"));
      assert.match((await line("journeys")).what, /fails/, "nor does a suite with a failure in it");
      ran(spec("passed"));
      assert.match((await line("journeys")).what, /journey-1/, "nor one with no test of a journey");

      const state = stateDir(home);
      const names = ["a", "b", "c", "d", "e", "f", "g"];
      const npm = (named: string[]) => ({
        vulnerabilities: Object.fromEntries(
          named.map((name) => {
            const via = [{ title: `hole in ${name}`, url: `https://x/${name}`, severity: "critical", range: "*" }];
            return [name, { name, severity: "critical", isDirect: true, via, effects: [], range: "*", fixAvailable: false }];
          })
        ),
      });
      assert.match((await line("packages")).what, /package-lock\.json/, "never audited");
      const audit = async (report: unknown, days: number): Promise<void> => {
        const round = await auditPackages(home, state, {
          run: () => Promise.resolve({ stdout: JSON.stringify(report), stderr: "" }),
          now: Date.now() + days * 86_400_000,
        });
        await fileAudit(store, loaded, {}, round, "abc1234567");
        recordAudited(state, round);
      };
      await audit(npm(["a"]), 0);
      const [only] = (await store.tasks.all()).filter((t) => t.body.includes("(a6g: audit:"));
      assert.match((await line("packages")).what, new RegExp(`#${only?.id} `), "its one finding is filed, and open");
      await audit(npm(names), 8);
      const filed = (await store.tasks.all()).filter((t) => t.body.includes("(a6g: audit:"));
      assert.equal(filed.length, 5, "a few at a time");
      assert.equal((await line("packages")).state, "open");
      const settle = async (status: Task["status"]): Promise<void> => {
        for (const t of filed) await store.tasks.replace({ ...((await store.tasks.get(t.id)) as Task), status });
      };
      await settle("rejected");
      const left = await line("packages");
      assert.deepEqual([left.state, /f, in package-lock\.json/.test(left.what), /\ba, in/.test(left.what)], ["open", true, false], left.what);
      await settle("done");
      assert.match((await line("packages")).what, /\ba, in package-lock\.json/, "closed, and still in the lockfile that was audited");
      await audit(npm([]), 16);
      assert.equal((await line("packages")).state, "proven");
      git(home, "rm", "-q", "package-lock.json");
      git(home, "commit", "-q", "-m", "no lockfile");
      for (const id of ["packages", "licences"]) assert.match((await line(id)).what, /no lockfile says which packages/, id);
    } finally {
      delete process.env.A6G_RUN;
    }
  });

  test("the planner files each open line once, as a proposal of the line's own", async () => {
    const { run, planner, person } = setup(team(), { kind: "web-app", level: "launch", lines: { admin: { level: "preview" } } });
    const store = fileStore(run, "fixture");
    const first = await a6g(["ready", "--file", "--level", "preview"], planner);
    assert.equal(first.code, 0, first.out);
    const filed = (await store.tasks.all()).find((t) => t.line === "admin") as Task;
    assert.deepEqual([filed.status, filed.kind, filed.by], ["proposed", "feature", "planner"]);
    const count = (await store.tasks.all()).length;
    const second = await a6g(["ready", "--file", "--level", "preview"], planner);
    assert.match(second.out, new RegExp(`admin: not filed: #${filed.id} already`));
    assert.match(second.out, /ready: 0 filed/);
    assert.equal((await store.tasks.all()).length, count);
    assert.equal((await a6g(["ready", "--level", "preview"], person)).code, 1);
  });

  test("the finish line holds the level the checklist names", async () => {
    const lines = Object.fromEntries(["journeys", "asserts", "access", "accessible"].map((id) => [id, { leftOut: "a test" }]));
    const { home, run, planner } = setup(team({ finish: "true" }), { kind: "web-app", level: "launch", finish: "preview", lines });
    const store = fileStore(run, "fixture");
    assert.match((await a6g(["finish"], planner)).out, /every line for preview is shown/);
    const { id: _id, version: _version, ...bug } = task({ id: "1", kind: "bug", severity: "major", status: "triage" });
    await store.tasks.create(bug);
    const held = await a6g(["complete"], planner);
    assert.equal(held.code, 1);
    assert.match(held.out, /not ready for preview \(1\):\n- no-findings: .*#1/);
    assert.equal(existsSync(join(run, "complete")), false);
    assert.match(compile(loadTeam(home), "planner"), /The finish line holds `preview`/);
  });

  test("a sweep is the security reviewer's to record, and stands until a security path changes", async () => {
    const roles = { planner: {}, builder: {}, reviewer: {}, "security-reviewer": {} };
    const { home, run, person } = setup(team({ roles }), { kind: "web-app", level: "launch", lines: {} });
    const sha = git(home, "rev-parse", "HEAD");
    const sweep = ["verdict", "sweep", "app", "pass", "--ref", sha, "--note", "every route"];
    assert.equal((await a6g(sweep, as(home, "reviewer", run))).code, 2);
    assert.equal((await a6g(sweep, as(home, "security-reviewer", run))).code, 0);
    const state = async () =>
      ((JSON.parse((await a6g(["ready", "--json"], person)).out) as { lines: Standing[] }).lines.find((l) => l.id === "sweep") as Standing).state;
    assert.equal(await state(), "proven");
    commit(home, { "src/colour.ts": "export {};\n" });
    assert.equal(await state(), "proven");
    commit(home, { "src/auth/session.ts": "export {};\n" });
    assert.equal(await state(), "open");
    const again = async (): Promise<void> => {
      const now = [...sweep.slice(0, 5), git(home, "rev-parse", "HEAD"), ...sweep.slice(6)];
      assert.equal((await a6g(now, as(home, "security-reviewer", run))).code, 0);
      assert.equal(await state(), "proven");
    };
    await again();
    git(home, "mv", "src/auth/session.ts", "src/plain.ts");
    git(home, "commit", "-q", "-m", "moved");
    assert.equal(await state(), "open", "moved out of the way, it still changed");
    await again();
    const file = sweepFile(home);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll(/\b[0-9a-f]{40}\b/g, "0".repeat(40)));
    assert.equal(await state(), "open", "of a commit that's gone, it shows nothing");
    assert.match(compile(loadTeam(home), "security-reviewer"), /verdict sweep app/);
  });
});

describe("agents and the checklist", () => {
  test("none writes the file or a record, and only the planner checks and files", async () => {
    const home = makeRepo(baseTeam({ roles: { planner: {}, builder: {}, reviewer: {}, "security-reviewer": {} } }), { ".a6g/app.json": { kind: "site" } });
    const record = join(home, ".a6g/run/state/evidence/backups.json");
    await holds([
      ...["planner", "builder", "reviewer"].flatMap((role) => [
        tool(home, role, "Write", { file_path: join(home, ".a6g/app.json"), content: "{}" }, "refuse"),
        tool(home, role, "Write", { file_path: record, content: "{}" }, "refuse"),
        bash(home, role, `echo '{}' > ${record}`, "refuse"),
        bash(home, role, "a6g ready --init", "refuse"),
        bash(home, role, "a6g ready --json", "allow"),
      ]),
      bash(home, "planner", "a6g ready --check", "allow"),
      bash(home, "planner", "a6g ready --level launch --file", "allow"),
      bash(home, "builder", "a6g ready --file", "refuse"),
      bash(home, "builder", "a6g ready --check --line prices", "refuse"),
      bash(home, "planner", "a6g verdict sweep app pass --ref abcdef1", "refuse"),
      bash(home, "security-reviewer", "a6g verdict sweep app pass --ref abcdef1", "allow"),
    ]);
  });
});
