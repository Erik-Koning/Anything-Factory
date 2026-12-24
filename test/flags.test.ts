// Feature flags (lib/flags.ts): the operator starts the list, whoever builds behind a flag keeps it, and one past its
// day is filed once. A team without the list has none of it.
import { baseTeam, bash, commit, fakeKeychain, git, holds, makeRepo, ROOT, tool, write, a6g } from "./helpers.ts";
import { validator } from "./jsonschema.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { FLAG_DAYS, FLAGS_FILE, fileFlags, readFlags } from "../lib/flags.ts";
import { loadHandoffs } from "../lib/handoffs.ts";
import { outsideLane } from "../lib/commands/merge.ts";
import { compile } from "../lib/prompts.ts";
import { fileStore } from "../lib/tasks/files.ts";

fakeKeychain();
const NOW = Date.parse("2026-12-22T12:00:00");
const flag = (until: string, more = {}) => ({ task: "1", hides: "the new checkout", until, ...more });

test("a list says what each flag is for, hides and must be gone by, and its schema says the same", () => {
  const check = validator(JSON.parse(readFileSync(join(ROOT, "schema/flags.schema.json"), "utf8")) as Record<string, unknown>);
  const good = { flags: { "new-checkout": flag("2027-02-01") } };
  assert.deepEqual([readFlags(JSON.stringify(good)).problems, check(good)], [[], []]);
  for (const [raw, wrong] of [
    [{ flags: { a1: flag("soon") } }, /flags\.a1\.until: the day it must be gone/],
    [{ flags: { a1: flag("2027-02-01", { task: "#1" }) } }, /flags\.a1\.task/],
    [{ flags: { a1: flag("2027-02-01", { hides: "" }) } }, /flags\.a1\.hides/],
    [{ flags: { a1: flag("2027-02-01", { owner: "x" }) } }, /flags\.a1\.owner: not a setting/],
    [{ flags: { "a b": flag("2027-02-01") } }, /flags\.a b: a name of/],
    [{ flag: {} }, /an object with "flags"/],
  ] as const) {
    assert.match(readFlags(JSON.stringify(raw)).problems.join("; "), wrong);
    assert.notDeepEqual(check(raw), [], JSON.stringify(raw));
  }
  assert.match(readFlags('{"flags":{"a1":{"task":"1","hides":"x","until":"2027-02-30"}}}').problems.join(), /until/);
  // A branch promises no day too far off, and one that was there may stay.
  const far = JSON.stringify({ flags: { a1: flag("2028-01-01") } });
  assert.match(readFlags(far, { before: [], now: NOW }).problems.join(), new RegExp(`${FLAG_DAYS} days ahead at most`));
  assert.deepEqual(readFlags(far, { before: [{ name: "a1", task: "1", hides: "x", until: "2028-01-01" }], now: NOW }).problems, []);
});

test("one past its day is filed once, with where it is; given another day, again after that", async () => {
  const home = makeRepo(baseTeam({ board: "tasks", tasks: { store: "files" } }), {
    [FLAGS_FILE]: { flags: { old: flag("2026-12-01"), today: flag("2026-12-22"), gone: flag("2026-12-02") } },
    "src/pay.ts": 'export const on = flag("old");\n',
  });
  const store = fileStore(mkdtempSync(join(tmpdir(), "a6g-flags-")), "fixture");
  const team = { name: "fixture", branch: "a6g/next" };
  assert.equal(await fileFlags(home, team, store, NOW), "filed #1 #2");
  assert.equal(await fileFlags(home, team, store, NOW), "no flag is past its day");
  const [old, gone] = await store.tasks.all();
  assert.deepEqual([old?.title, old?.kind, old?.status], ["Take out the flag old", "chore", "triage"]);
  assert.match(old?.body ?? "", /hides the new checkout\. It was to be gone by 2026-12-01[\s\S]*named in: src\/pay\.ts\./);
  assert.match(gone?.body ?? "", /Nothing in the code names it any more: take it off \.a6g\/flags\.json/);
  // Only what's merged: a list somebody left in the checkout files nothing.
  write(home, { [FLAGS_FILE]: { flags: { old: flag("2026-12-20") } } });
  assert.equal(await fileFlags(home, team, store, NOW), "no flag is past its day");
  commit(home, {});
  assert.equal(await fileFlags(home, team, store, NOW), "filed #3");
  commit(home, { [FLAGS_FILE]: "{oops" });
  assert.match(await fileFlags(home, team, store, NOW), /^failed: \.a6g\/flags\.json: not valid JSON/);
});

test("nobody of the team starts the list; once it's there, who builds keeps it, and nobody else", async () => {
  const home = makeRepo(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {}, tester: { write: ["^e2e/", "\\.json$"] } } }));
  const file = join(home, FLAGS_FILE);
  const team = () => loadTeam(home, { strict: false });
  const writes = (role: string, expected: "allow" | "refuse") => tool(home, role, "Write", { file_path: file, content: "{}" }, expected);
  await holds([writes("builder", "refuse"), writes("planner", "refuse"), bash(home, "builder", `echo '{}' > ${FLAGS_FILE}`, "refuse")]);
  assert.deepEqual(outsideLane(team(), "builder", [FLAGS_FILE, "src/a.ts"]), [FLAGS_FILE]);
  assert.equal(loadHandoffs(home, team()).schedules["flags"], undefined);
  assert.doesNotMatch(compile(team(), "builder"), /Feature flags/);

  commit(home, { [FLAGS_FILE]: { flags: {} } });
  await holds([
    writes("builder", "allow"),
    writes("planner", "refuse"),
    writes("reviewer", "refuse"),
    tool(home, "builder", "Write", { file_path: join(home, ".a6g/release.json"), content: "{}" }, "refuse"),
  ]);
  assert.deepEqual(outsideLane(team(), "builder", [FLAGS_FILE, ".a6g/team.json"]), [".a6g/team.json"]);
  assert.deepEqual(outsideLane(team(), "tester", [FLAGS_FILE, "e2e/a.ts"]), [FLAGS_FILE], "one that writes tests alone keeps no list");
  assert.deepEqual(loadHandoffs(home, team()).schedules["flags"]?.do, ["file flags"]);
  assert.match(compile(team(), "builder"), /## Feature flags\n\nWhen your task says its work goes behind a flag, it's off by default/);
  commit(home, { [FLAGS_FILE]: { flags: { old: flag("2026-01-01") } } });
  const checked = await a6g(["check"], { cwd: home, env: { A6G_HOME: mkdtempSync(join(tmpdir(), "a6g-flags-")) } });
  assert.match(checked.out, /\.a6g\/flags\.json loads: 1 flags, past their day: old/);
});

test("the merge queue takes a flag listed on its branch, and no list that doesn't read or promises too much", async () => {
  const home = makeRepo(baseTeam({ review: { required: [] } }), { [FLAGS_FILE]: { flags: {} } });
  const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const merge = async (branch: string, list: unknown): Promise<string> => {
    git(home, "checkout", "-q", "-b", branch, "a6g/next");
    if (list === null) git(home, "rm", "-q", FLAGS_FILE);
    commit(home, { ...(list === null ? {} : { [FLAGS_FILE]: list }), "src/a.ts": `export const by = "${branch}";\n` }, branch);
    git(home, "checkout", "-q", "a6g/next");
    const env = { A6G_HOME_DIR: home, A6G_RUN: `${home}-run`, A6G_TEAM: "fixture", A6G_ROLE: "reviewer" };
    await a6g(["verdict", "review", branch, "approve", "--sha", git(home, "rev-parse", branch), "--risk", "low", "--note", "ok"], { cwd: home, env });
    return (await a6g(["merge", branch], { cwd: home, env: { A6G_HOME_DIR: home, A6G_RUN: `${home}-run` } })).out;
  };
  assert.match(await merge("a6g/b1-far", { flags: { a1: flag("2999-01-01") } }), /flags\.a1\.until: 180 days ahead at most/);
  assert.match(await merge("a6g/b2-odd", "{oops"), /a6g\/b2-odd's \.a6g\/flags\.json: not valid JSON/);
  assert.match(await merge("a6g/b2-gone", null), /a6g\/b2-gone's \.a6g\/flags\.json: the list is the operator's to take away: leave it empty/);
  assert.match(await merge("a6g/b3-good", { flags: { a1: flag(soon) } }), /a6g\/next is now/);
});
