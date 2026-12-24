// What becomes of what a team's own steps say (lib/commands/dispatch.ts step), from the map that sets them off to where
// a person sees it: each runs for real, in a throwaway home with a fake T3 Code.
import { a6g, baseTeam, commit, git, tmp, write } from "./helpers.ts";
import { fakeWorld, type World } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

const held = process.platform === "darwin";
const often = (step: string) => ({ [step]: { title: `Run ${step}`, every: "30m", do: [`run ${step}`], by: "code" } });

async function world(steps: Record<string, { run: string; gives: string }>, scripts: Record<string, string>): Promise<World> {
  const w = await fakeWorld(baseTeam({ board: "tasks", roles: { planner: {}, builder: {}, reviewer: {} }, tasks: { store: "files" } }));
  const schedules = Object.assign({}, ...Object.keys(steps).map(often));
  commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "on", steps, schedules }, ...scripts }, "the map");
  const file = join(w.a6gHome, "teams", "fixture.json");
  const entry = JSON.parse(readFileSync(file, "utf8"));
  write(w.a6gHome, { "teams/fixture.json": { ...entry, tasks: { store: "files", lead: null }, branch: "a6g/next" } });
  Object.assign(w.env, { FAKE_T3_DB: w.db, A6G_MACHINE_LOAD: "0" });
  return w;
}
const jobs = (w: World): { step: string; result?: string; ended?: string }[] => {
  const dir = join(w.run, "steps");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
};
async function ran(w: World, count: number): Promise<Record<string, string>> {
  const out = await w.a6g("dispatch", "run", "fixture");
  assert.equal(out.code, 0, out.out);
  for (const end = Date.now() + 60_000; ;) {
    const done = jobs(w).filter((job) => job.ended);
    if (done.length >= count) return Object.fromEntries(done.map((job) => [job.step, job.result ?? ""]));
    if (Date.now() > end) throw new Error(`waited a minute for ${count} steps: ${out.out}\n${JSON.stringify(jobs(w))}`);
    await new Promise((next) => setTimeout(next, 200));
  }
}
const notes = (w: World): string => {
  const file = join(w.run, "planner-notes.json");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};

describe("a check whose step can't be run", { skip: held ? false : "no sandbox on this machine" }, () => {
  test("says nothing about the branch: it's tried again, the planner hears why, and one put right runs afresh", async () => {
    const w = await world({}, {});
    const handoffs = {
      extends: "flow",
      mode: "off",
      steps: { scan: { run: "sh scripts/scan.sh", gives: "check" } },
      checks: { scan: { title: "Scan it", before: "merging", do: ["run scan"] } },
    };
    const env = { ...w.env, A6G_NO_DISPATCH: "1" };
    const operator = { cwd: w.home, env };
    const as = (role: string, cwd: string) => ({ cwd, env: { ...env, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: w.home, A6G_RUN: w.run } });
    const status = async () =>
      JSON.parse((await a6g(["task", "show", "1", "--json"], operator)).out) as { status: string; checks?: Record<string, { verdict: string }> };
    try {
      commit(w.home, { ".a6g/handoffs.json": handoffs }, "a check with no script");
      const checked = await a6g(["handoffs", "check"], operator);
      assert.equal(checked.code, 1, checked.out);
      assert.match(checked.out, /steps\.scan: there's no scripts\/scan\.sh on a6g\/next, so it can't run/);
      assert.match((await a6g(["check"], operator)).out, /FAIL.*handoffs\.json steps\.scan: there's no scripts\/scan\.sh/);

      assert.equal((await a6g(["task", "add", "Say hello", "--kind", "chore", "--files", "src/", "--approved"], operator)).code, 0);
      const wt = w.worktree("one", "scratch");
      assert.equal((await a6g(["task", "claim", "1"], as("builder", wt))).code, 0);
      git(wt, "branch", "-m", "a6g/b1-say-hello");
      commit(wt, { "src/hello.ts": "export const hello = 1;\n" }, "hello");
      const handed = await a6g(["task", "submit", "1"], as("builder", wt));
      assert.equal(handed.code, 0, handed.out);
      const sha = git(wt, "rev-parse", "HEAD");
      const approved = await a6g(["verdict", "review", "a6g/b1-say-hello", "approve", "--sha", sha, "--risk", "low"], as("reviewer", w.home));
      assert.equal(approved.code, 0, approved.out);

      await ran(w, 1);
      await ran(w, 2);
      assert.ok(
        jobs(w).every((job) => /^didn't run: .*scan\.sh/.test(job.result ?? "")),
        JSON.stringify(jobs(w))
      );
      assert.doesNotMatch(notes(w), /scan/, "tried again first");
      // (A look that a step's end began may still be at it, and then it takes this one's place.)
      for (const end = Date.now() + 30_000; !notes(w) && Date.now() < end; await new Promise((next) => setTimeout(next, 200)))
        assert.equal((await w.a6g("dispatch", "run", "fixture")).code, 0);
      assert.match(notes(w), /the step scan was run 2 times and gave no verdict \(.*scan\.sh/, notes(w));
      const still = await status();
      assert.deepEqual([still.status, still.checks?.["scan"]], ["review", undefined], "never the branch's fault");
      assert.equal(jobs(w).length, 2, "and it isn't run for ever");

      commit(w.home, { "scripts/scan.sh": "echo clean\n" }, "the script");
      assert.equal((await a6g(["handoffs", "check"], operator)).code, 0);
      await ran(w, 3);
      assert.equal((await status()).checks?.["scan"]?.verdict, "pass");
    } finally {
      await w.close();
    }
  });
});

describe("a step of the team's own", { skip: held ? false : "no sandbox on this machine" }, () => {
  test("that looks for something files what it found, and says so when it couldn't look", async () => {
    const w = await world(
      {
        finds: { run: "sh scripts/finds.sh", gives: "findings" },
        clean: { run: "sh scripts/clean.sh", gives: "findings" },
        broken: { run: "sh scripts/broken.sh", gives: "findings" },
        note: { run: "sh scripts/note.sh", gives: "note" },
        badnote: { run: "sh scripts/badnote.sh", gives: "note" },
      },
      {
        // A scanner that ends badly because it found something, as many do.
        "scripts/finds.sh": `echo '{"title":"A button with no name","severity":"major"}'\nexit 1\n`,
        "scripts/clean.sh": "echo looked at 12 pages\n",
        "scripts/broken.sh": "echo cannot reach the scanner >&2\necho cannot reach the scanner\nexit 3\n",
        "scripts/note.sh": "echo all is well\n",
        "scripts/badnote.sh": "echo half of it\nexit 4\n",
      }
    );
    try {
      const went = await ran(w, 5);
      const listed = await a6g(["task", "list", "--all", "--json"], { cwd: w.home, env: w.env });
      assert.match(listed.out, /A button with no name/, listed.out);
      assert.match(went["finds"] ?? "", /^filed #1$/);
      assert.equal(went["clean"], "nothing new to file");
      assert.match(went["broken"] ?? "", /^failed \(exit 3\)/);
      const said = notes(w);
      assert.match(said, /The step broken failed \(exit 3\), so what it looks for wasn't looked for: cannot reach the scanner/, said);
      assert.match(said, /\.a6g\/run\/steps\/[0-9a-f]{16}\.log/);
      assert.match(said, /The step note says:\\nall is well/);
      assert.match(said, /The step badnote says:\\nfailed \(exit 4\): half of it/);
      assert.doesNotMatch(said, /The step (finds|clean)/, "what went well wakes nobody");
    } finally {
      await w.close();
    }
  });
});

test("what two processes have to tell the planner at once is all kept", async () => {
  const run = tmp("a6g-notes-");
  const says = (who: number) =>
    `import { queueNote } from ${JSON.stringify(join(import.meta.dirname, "..", "lib", "holds.ts"))}; for (let i = 0; i < 20; i++) queueNote(${JSON.stringify(run)}, "${who} " + i);`;
  const codes = await Promise.all(
    [1, 2, 3, 4].map(
      (who) => new Promise((done) => spawn(process.execPath, ["--input-type=module", "-e", says(who)], { stdio: "inherit" }).on("exit", done))
    )
  );
  assert.deepEqual(codes, [0, 0, 0, 0]);
  const kept = JSON.parse(readFileSync(join(run, "planner-notes.json"), "utf8")) as string[];
  assert.equal(new Set(kept).size, 80);
});
