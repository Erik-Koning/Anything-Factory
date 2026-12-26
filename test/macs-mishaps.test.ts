// What can go wrong while a team changes its Macs from the web app (docs/plans/several-macs.md B): a merge under way, a
// remote that says no, a process that ends halfway, T3 Code away. Whatever does, the team goes on merging, it has one lead,
// and the next try works. Each over two Macs, as test/macs.test.ts.
import { a6g, git, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { MacAsk } from "../lib/tasks/mac.ts";
import { macsOf } from "../lib/tasks/mac.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { type Pair, until } from "./pair.ts";
import { ask, at, joins, log, MINI, reach, watch, withPair } from "./two-macs.ts";

const lead: MacAsk = { do: "lead", machine: MINI, name: "mini" };
const ATTIC = "maaaaaaaaaaaaaaaaaaaaaaaa";
// The lead's own checkout, and the remote's integration branch, as .a6g/team.json has them.
const rules = (p: Pair) => {
  const tasks = (text: string) => (JSON.parse(text) as { tasks: { lead?: string; standby?: string[] } }).tasks;
  return {
    here: tasks(git(p.studio.home, "show", "HEAD:.a6g/team.json")),
    there: tasks(git(p.bare, "show", "a6g/next:.a6g/team.json")),
    changed: git(p.studio.home, "status", "--porcelain"),
  };
};
// A task built and approved on studio, its branch only there.
async function built(p: Pair, title: string): Promise<{ id: string; branch: string }> {
  const task = await p.store.tasks.create(newTask({ team: "fixture", title, kind: "feature", status: "approved", by: "planner" }));
  const branch = `a6g/b${task.id}-work`;
  const tree = join(p.studio.root, `tree-${task.id}`);
  git(p.studio.home, "worktree", "add", "-q", "-b", branch, tree, "a6g/next");
  write(tree, { [`src/work-${task.id}.ts`]: "export const w = 1;\n" });
  git(tree, "add", ".");
  git(tree, "commit", "-qm", `work for #${task.id}`);
  const tip = git(tree, "rev-parse", "HEAD");
  await p.store.tasks.replace({ ...((await p.store.tasks.get(task.id)) as Task), status: "review", branch, sha: tip });
  const said = await a6g(["verdict", "review", branch, "approve", "--sha", tip, "--risk", "low", "--note", "ok"], {
    cwd: p.studio.home,
    env: { ...p.studio.env, A6G_HOME_DIR: p.studio.home, A6G_RUN: p.studio.run, A6G_TEAM: "fixture", A6G_ROLE: "reviewer" },
  });
  assert.equal(said.code, 0, said.out);
  return { id: task.id, branch };
}
const refuses = (p: Pair, script: string): void => {
  write(join(p.bare, "hooks"), { "pre-receive": `#!/bin/sh\n${script}\n` });
  chmodSync(join(p.bare, "hooks", "pre-receive"), 0o755);
};
const lets = (p: Pair): void => rmSync(join(p.bare, "hooks", "pre-receive"));

describe("the lead names a Mac in the team's rules", { timeout: 900_000 }, () => {
  test(
    "after the merge under way, which lands as it would have",
    withPair(async (p) => {
      const { id, branch } = await built(p, "One");
      rmSync(p.goOn);
      const merge = p.studio.start("merge", branch, "--no-after");
      await until("the gate", () => existsSync(p.gateRuns));
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "naming");
      await until("the job to wait for its turn", () => /waiting for a merge slot/.test(readFileSync(join(p.studio.run, "actions.log"), "utf8")));
      assert.equal(rules(p).changed, "");
      writeFileSync(p.goOn, "");
      const { code, out } = await merge.done;
      assert.equal(code, 0, out);
      await reach(p, p.studio, "named");
      assert.deepEqual([rules(p).here.lead, rules(p).there.lead, (await p.store.tasks.get(id))?.status], ["studio", "studio", "done"]);
    })
  );

  test(
    "or not at all, when the remote won't take a branch or the rules: work that was approved still merges, and asking again works",
    withPair(async (p) => {
      const [one, two] = [await built(p, "One"), await built(p, "Two")];
      // The remote has something else under the first one's name.
      const other = git(p.bare, "commit-tree", "a6g/next^{tree}", "-p", "a6g/next", "-m", "older");
      git(p.bare, "update-ref", `refs/heads/${one.branch}`, other);
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "failed");
      const { problem, fix } = await at(p);
      assert.match(
        `${problem} ${fix}`,
        new RegExp(`${one.branch}, couldn't be pushed to origin.*Put that right in the team's checkout on studio.*ask again`)
      );
      assert.deepEqual([rules(p).here.lead, rules(p).there.lead, rules(p).changed], [undefined, undefined, ""]);
      const merged = await p.studio.a6g("merge", two.branch, "--no-after");
      assert.equal(merged.code, 0, merged.out);

      git(p.bare, "update-ref", "-d", `refs/heads/${one.branch}`);
      refuses(p, 'while read -r _ _ ref; do [ "$ref" = refs/heads/a6g/next ] && { echo protected >&2; exit 1; }; done; exit 0');
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "failed");
      assert.match((await at(p)).problem ?? "", /couldn't be pushed to origin, so they're as they were/);
      assert.deepEqual([rules(p).here.lead, rules(p).there.lead, rules(p).changed], [undefined, undefined, ""]);

      lets(p);
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "named");
      assert.deepEqual([rules(p).here.lead, rules(p).there.lead], ["studio", "studio"]);
    })
  );

  test(
    "once, for two asked at the same time; and goes on by itself after its process was ended",
    withPair(async (p) => {
      // Held as a merge holds it.
      const held = p.studio.start("lock", "merge", "--", "sh", "-c", `while [ ! -e ${p.goOn}2 ]; do sleep 0.05; done`);
      await ask(p, joins);
      await ask(p, { ...joins, machine: ATTIC, name: "attic" });
      const step = async (machine: string) => macsOf(await p.store.controls.all()).find((state) => state.ask.machine === machine)?.step;
      await watch(p.studio);
      await until("both to be at it", async () => (await step(MINI)) === "naming" && (await step(ATTIC)) === "naming");
      const pid = Number(readFileSync(join(p.studio.a6gHome, "orders", "fixture.lead.pid"), "utf8").split(/\s/)[0]);
      process.kill(pid, "SIGKILL");
      assert.equal(rules(p).changed, "");
      await watch(p.studio);
      writeFileSync(`${p.goOn}2`, "");
      await held.done;
      await until("both to be named", async () => (await step(MINI)) === "named" && (await step(ATTIC)) === "named");
      assert.deepEqual([rules(p).here.lead, rules(p).there.lead, rules(p).changed], ["studio", "studio", ""]);
      assert.equal(git(p.studio.home, "log", "--oneline", "--grep", "leads it, so another Mac").split("\n").length, 1);
    })
  );
});

describe("a Mac takes the lead", { timeout: 900_000 }, () => {
  test(
    "of a team whose rules didn't let it: the lead puts it in them, and the Mac takes them in and leads",
    withPair(async (p) => {
      await watch(p.studio);
      await ask(p, lead);
      await watch(p.mini);
      await reach(p, p.mini, "waits");
      assert.match((await at(p)).problem ?? "", /rules don't say yet that mini may lead it/);
      await watch(p.studio);
      await reach(p, p.studio, "named");
      assert.deepEqual(
        [rules(p).here, rules(p).there].map(({ standby }) => standby),
        [["mini"], ["mini"]]
      );
      assert.match(git(p.bare, "show", "a6g/next:.a6g/team.json"), /"lead": "studio", "standby": \["mini"\]/);
      await watch(p.mini);
      await reach(p, p.mini, "done");
      const lease = await p.store.lead?.read();
      assert.deepEqual([lease?.machine, lease?.number, p.mini.entry().worker], ["mini", 2, undefined]);
      await watch(p.studio);
      assert.match(p.studio.log(), /mini leads the team now \(lease 2\): this machine stands down/);
      assert.equal(p.studio.entry().worker, true);
    }, "worker")
  );

  test(
    "only when it could lead: with T3 Code away the lead stays where it is",
    withPair(async (p) => {
      await watch(p.studio);
      rmSync(join(p.mini.root, "t3-up"));
      await ask(p, lead);
      await watch(p.mini, { A6G_LAUNCHD: "1" });
      await reach(p, p.mini, "failed");
      assert.match(`${(await at(p)).problem} ${(await at(p)).said}`, /T3 Code/);
      assert.equal((await p.store.lead?.read())?.machine, "studio");
    }, "standby")
  );

  test(
    "and has it from then on: while it can't finish taking over it says so, can't leave, and goes on by itself",
    withPair(async (p) => {
      await watch(p.studio);
      refuses(p, "echo protected >&2; exit 1");
      await ask(p, lead);
      await watch(p.mini);
      await reach(p, p.mini, "waits");
      assert.match((await at(p)).problem ?? "", /mini has the lead now, and is still taking over/);
      assert.equal((await p.store.lead?.read())?.machine, "mini");
      await ask(p, { do: "leave", machine: MINI, name: "mini", stop: "finish" });
      await watch(p.mini);
      await reach(p, p.mini, "refused");
      assert.match((await at(p)).problem ?? "", /mini has the lead of fixture, and is still taking over/);
      lets(p);
      await until("mini to lead", async () => {
        await watch(p.mini);
        return !p.mini.entry().worker;
      });
      assert.deepEqual([(await p.store.lead?.read())?.machine, (await p.store.lead?.read())?.waits], ["mini", undefined]);
    }, "standby")
  );
});

describe("a Mac joins", { timeout: 900_000 }, () => {
  test(
    "from a whole clone after one was cut short; and again later on what it's asked to use then",
    withPair(async (p) => {
      const second = join(p.mini.root, "claude-two");
      write(second, { ".claude.json": { oauthAccount: { accountUuid: "acct-two", planDisplayName: "Max 5x" } } });
      const added = await a6g(["subscriptions", "add", "two", "--config-dir", second], { cwd: p.mini.root, env: p.mini.env });
      assert.equal(added.code, 0, added.out);
      // As git leaves one that was ended while it fetched.
      const cut = join(p.projects, ".fixture-a6g.cloning-a6g");
      write(cut, { "half.txt": "" });
      git(cut, "init", "-q");
      await ask(p, { ...joins, use: ["two"] });
      await watch(p.studio);
      await reach(p, p.studio, "named");
      await watch(p.mini);
      await reach(p, p.mini, "done");
      const checkout = join(p.projects, "fixture-a6g");
      assert.deepEqual(
        [git(checkout, "symbolic-ref", "--short", "HEAD"), git(checkout, "status", "--porcelain"), existsSync(cut)],
        ["a6g/next", "", false]
      );
      const uses = (): unknown => JSON.parse(readFileSync(join(p.mini.a6gHome, "subscriptions", "use.json"), "utf8"));
      assert.deepEqual(uses(), { fixture: { "*": ["two"] } });

      await ask(p, { do: "leave", machine: MINI, name: "mini", stop: "now" });
      await watch(p.mini);
      await reach(p, p.mini, "done");
      rmSync(checkout, { recursive: true });
      await ask(p, joins);
      await watch(p.mini);
      await reach(p, p.mini, "done");
      assert.deepEqual(uses(), {}, log(p.mini));
    })
  );
});
