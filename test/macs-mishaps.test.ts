// What can go wrong while a team changes its Macs from the web app (docs/plans/several-macs.md B): a merge under way, a
// remote that says no, a process that ends halfway, T3 Code away. Whatever does, the team goes on merging, it has one lead,
// and the next try works. Each over two Macs, as test/macs.test.ts.
import { a6g, git, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { MacAsk } from "../lib/tasks/mac.ts";
import { type MacStep, macsOf, macWithdraws } from "../lib/tasks/mac.ts";
import { macWithdrawnControl } from "../lib/tasks/controls.ts";
import { proven } from "../lib/tasks/signed.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { type Machine, type Pair, until } from "./pair.ts";
import { APP, ask, at, joins, log, MINI, reach, STUDIO, watch, withPair } from "./two-macs.ts";

const lead: MacAsk = { do: "lead", machine: MINI, name: "mini" };
const ATTIC = "maaaaaaaaaaaaaaaaaaaaaaaa";
// Whoever commits straight to the remote, which has no identity of its own.
const SOMEONE = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
// The lead's own checkout, and the remote's integration branch, as .a6g/team.json has them.
const rules = (p: Pair) => {
  const tasks = (text: string) => (JSON.parse(text) as { tasks: { lead?: string; standby?: string[] } }).tasks;
  return {
    here: tasks(git(p.studio.home, "show", "HEAD:.a6g/team.json")),
    there: tasks(git(p.bare, "show", "a6g/next:.a6g/team.json")),
    changed: git(p.studio.home, "status", "--porcelain"),
  };
};
// A task built and approved on studio, its branch only there, or on the remote too, as a submit leaves it on several Macs.
async function built(p: Pair, title: string, pushed = false): Promise<{ id: string; branch: string }> {
  const task = await p.store.tasks.create(newTask({ team: "fixture", title, kind: "feature", status: "approved", by: "planner" }));
  const branch = `a6g/b${task.id}-work`;
  const tree = join(p.studio.root, `tree-${task.id}`);
  git(p.studio.home, "worktree", "add", "-q", "-b", branch, tree, "a6g/next");
  write(tree, { [`src/work-${task.id}.ts`]: "export const w = 1;\n" });
  git(tree, "add", ".");
  git(tree, "commit", "-qm", `work for #${task.id}`);
  const tip = git(tree, "rev-parse", "HEAD");
  if (pushed) git(tree, "push", "-q", "origin", branch);
  await p.store.tasks.replace({ ...((await p.store.tasks.get(task.id)) as Task), status: "review", branch, sha: tip });
  const said = await a6g(["verdict", "review", branch, "approve", "--sha", tip, "--risk", "low", "--note", "ok"], {
    cwd: p.studio.home,
    env: { ...p.studio.env, A6G_HOME_DIR: p.studio.home, A6G_RUN: p.studio.run, A6G_TEAM: "fixture", A6G_ROLE: "reviewer" },
  });
  assert.equal(said.code, 0, said.out);
  return { id: task.id, branch };
}
const hook = (p: Pair, name: string, script: string): void => {
  write(join(p.bare, "hooks"), { [name]: `#!/bin/sh\n${script}\n` });
  chmodSync(join(p.bare, "hooks", name), 0o755);
};
const refuses = (p: Pair, script: string): void => hook(p, "pre-receive", script);
// What the planner does beside a job: a document of its own, committed in the lead's checkout without the merges' lock.
const plannerCommits = (p: Pair): string =>
  `if grep -q "refs/heads/a6g/next"; then
  unset $(env | sed -n 's/^\\(GIT_[A-Z_]*\\)=.*/\\1/p')
  cd ${p.studio.home} && mkdir -p docs && echo plan > docs/plan.md && git add docs/plan.md && git -c user.name=Planner -c user.email=p@example.com commit -qm "The plan" || exit 1
fi`;
const withdraw = async (p: Pair): Promise<void> =>
  void (await p.store.controls.create(proven(macWithdrawnControl("fixture", "web:s1", (await at(p)).control.id), APP)));
// The store takes no word of `m`'s that says one of `steps`, until it's let. Resolves to how many it refused.
function away(p: Pair, m: Machine, ...steps: MacStep[]): { refused: number; back: () => void } {
  const words = new RegExp(`"step":"(${steps.join("|")})"`);
  const said = { refused: 0, back: () => void (p.db.gate = () => {}) };
  p.db.gate = (request) => {
    if (request.machine !== m.name || request.collection !== "controls" || !words.test(JSON.stringify(request.args))) return;
    said.refused++;
    throw new Error("the store is away");
  };
  return said;
}
const actionsLog = (p: Pair): string => {
  const file = join(p.studio.run, "actions.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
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
      const other = git(p.bare, ...SOMEONE, "commit-tree", "a6g/next^{tree}", "-p", "a6g/next", "-m", "older");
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

describe("while the rules are changed", { timeout: 900_000 }, () => {
  test(
    "what the planner commits meanwhile stays, whether the remote takes the rules or not",
    withPair(async (p) => {
      const plan = () => [git(p.studio.home, "log", "--format=%s", "--grep", "The plan"), readFileSync(join(p.studio.home, "docs", "plan.md"), "utf8")];
      refuses(p, `${plannerCommits(p)}\necho protected >&2; exit 1`);
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "failed");
      assert.deepEqual([plan(), rules(p).here.lead, rules(p).there.lead, rules(p).changed], [["The plan", "plan\n"], undefined, undefined, ""]);

      git(p.studio.home, "reset", "-q", "--hard", "HEAD~1");
      refuses(p, plannerCommits(p));
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "named");
      assert.deepEqual([plan(), rules(p).here.lead, rules(p).there.lead, rules(p).changed], [["The plan", "plan\n"], "studio", "studio", ""]);
      // The remote's is in it, so the next merge pushes both.
      git(p.studio.home, "merge-base", "--is-ancestor", git(p.bare, "rev-parse", "a6g/next"), "HEAD");
    })
  );

  test(
    "one that's withdrawn before its turn comes changes nothing",
    withPair(async (p) => {
      const held = p.studio.start("lock", "merge", "--", "sh", "-c", `while [ ! -e ${p.goOn}2 ]; do sleep 0.05; done`);
      await ask(p, joins);
      await watch(p.studio);
      await reach(p, p.studio, "naming");
      await until("the job to wait for its turn", () => /waiting for a merge slot/.test(actionsLog(p)));
      const was = git(p.bare, "rev-parse", "a6g/next");
      await withdraw(p);
      writeFileSync(`${p.goOn}2`, "");
      await held.done;
      await until("the job to end", () => /left its rules as they were/.test(actionsLog(p)));
      assert.deepEqual([rules(p).here.lead, rules(p).there.lead, git(p.bare, "rev-parse", "a6g/next")], [undefined, undefined, was]);
    })
  );

  test(
    "a process that ends right after the push leaves no merge waiting, also once the ask is taken back",
    withPair(async (p) => {
      const pid = join(p.studio.a6gHome, "orders", "fixture.lead.pid");
      hook(p, "post-receive", `grep -q "refs/heads/a6g/next" && kill -9 $(cut -d' ' -f1 ${pid}); exit 0`);
      await ask(p, joins);
      await watch(p.studio);
      await until("the rules to be on the remote", () => rules(p).there.lead === "studio");
      rmSync(join(p.bare, "hooks", "post-receive"));
      assert.deepEqual([rules(p).here.lead, rules(p).changed], [undefined, ""]);
      await withdraw(p);
      const { branch } = await built(p, "One", true);
      await watch(p.studio);
      await until("the checkout to have them", () => rules(p).here.lead === "studio" && p.studio.entry().tasks?.lead === "studio");
      const merged = await p.studio.a6g("merge", branch, "--no-after");
      assert.equal(merged.code, 0, merged.out);
    })
  );

  test(
    "a branch that another Mac took further isn't in the way of who may lead",
    withPair(async (p) => {
      const { branch } = await built(p, "One", true);
      await watch(p.mini);
      const more = git(p.bare, ...SOMEONE, "commit-tree", `${branch}^{tree}`, "-p", branch, "-m", "reworked on mini");
      git(p.bare, "update-ref", `refs/heads/${branch}`, more);
      await watch(p.studio);
      await ask(p, lead);
      await watch(p.studio);
      await reach(p, p.studio, "named");
      assert.deepEqual([rules(p).there.standby, git(p.bare, "rev-parse", branch)], [["mini"], more]);
    }, "worker")
  );

  test(
    "a job that couldn't say its first word is run again",
    withPair(async (p) => {
      const store = away(p, p.studio, "naming", "failed");
      await ask(p, joins);
      await watch(p.studio);
      await until("a word that was refused twice", () => store.refused > 1);
      store.back();
      await until("the job to end", async () => {
        await watch(p.studio);
        return (await at(p)).step === "named";
      });
      assert.equal(rules(p).there.lead, "studio");
    })
  );
});

describe("a Mac leaves", { timeout: 900_000 }, () => {
  test(
    "and can't be kept from the moment it hands back what was claimed there",
    withPair(async (p) => {
      await watch(p.mini);
      const could: boolean[] = [];
      p.db.gate = async (request) => {
        if (request.machine !== "mini" || request.collection !== "tasks" || !/mini left the team/.test(JSON.stringify(request.args))) return;
        could.push(macWithdraws(await at(p)));
      };
      const claim = { role: "builder", machine: "mini", worktree: "/wt/b1", at: "", until: new Date(Date.now() + 3_600_000).toISOString() };
      const task = await p.store.tasks.create(newTask({ team: "fixture", title: "Half built", kind: "feature", status: "building", by: "planner" }));
      await p.store.tasks.replace({ ...task, claim });
      await ask(p, { do: "leave", machine: MINI, name: "mini", stop: "finish" });
      await watch(p.mini);
      await reach(p, p.mini, "done");
      assert.deepEqual([[...new Set(could)], (await p.store.tasks.get(task.id))?.status], [[false], "approved"]);
    }, "worker")
  );
});

describe("a Mac's last word", { timeout: 900_000 }, () => {
  test(
    "is said again when the store was away for it: of a leave that was done, and of one that stopped",
    withPair(async (p) => {
      await watch(p.mini);
      const leave = { do: "leave", machine: MINI, name: "mini", stop: "now" } as const;
      // What it has claimed can't be read, which stops it halfway; and nor can it say so.
      const store = away(p, p.mini, "failed");
      const words = p.db.gate;
      p.db.gate = (request) => {
        if (request.machine === "mini" && request.collection === "tasks" && existsSync(join(p.mini.run, "leaving"))) throw new Error("the store is away");
        return words(request);
      };
      await ask(p, leave);
      await watch(p.mini);
      await until("the word that it stopped", () => store.refused > 0);
      store.back();
      assert.equal((await at(p)).step, "leaving");
      await watch(p.mini);
      const stopped = await at(p);
      assert.equal(stopped.step, "failed", JSON.stringify(stopped));
      assert.doesNotMatch(stopped.problem ?? "", /without saying why|acted on once already/);
      assert.ok(existsSync(join(p.mini.run, "leaving")), "nobody starts there until it's settled");

      const second = away(p, p.mini, "done");
      await ask(p, leave);
      await watch(p.mini);
      await until("the word that it's done", () => second.refused > 0);
      second.back();
      await watch(p.mini);
      assert.deepEqual([(await at(p)).step, existsSync(join(p.mini.a6gHome, "teams", "fixture.json"))], ["done", false]);
    }, "worker")
  );
});

describe("a Mac takes the lead", { timeout: 900_000 }, () => {
  test(
    "of one that's heard from in the same moment, as it is each minute",
    withPair(async (p) => {
      await watch(p.studio);
      let beaten = false;
      p.db.gate = async (request) => {
        if (request.machine !== "mini" || request.collection !== "leads" || request.op.startsWith("find") || beaten) return;
        beaten = true;
        await watch(p.studio);
      };
      await ask(p, lead);
      await watch(p.mini);
      await reach(p, p.mini, "done");
      assert.deepEqual([beaten, (await p.store.lead?.read())?.machine], [true, "mini"]);
    }, "standby")
  );

  test(
    "and takes in no other change of the rules, where the team merges through its host",
    withPair(
      async (p) => {
        await watch(p.studio);
        await watch(p.mini);
        const clone = join(p.studio.root, "elsewhere");
        git(p.bare, "clone", "-q", "-b", "a6g/next", p.bare, clone);
        const change = (edit: (team: { tasks: { standby?: string[] }; gate: { full: string } }) => void): void => {
          const file = join(clone, ".a6g", "team.json");
          const team = JSON.parse(readFileSync(file, "utf8"));
          edit(team);
          writeFileSync(file, `${JSON.stringify(team, null, 2)}\n`);
          git(clone, "-c", "user.name=Else", "-c", "user.email=e@example.com", "commit", "-qam", "rules, changed on the host");
          git(clone, "push", "-q", "origin", "a6g/next");
        };
        const gate = (): string => JSON.parse(readFileSync(join(p.mini.home, ".a6g", "team.json"), "utf8")).gate.full;
        const own = gate();
        change((team) => {
          team.tasks.standby = ["mini"];
          team.gate.full = "echo another";
        });
        await ask(p, lead);
        await watch(p.mini);
        await reach(p, p.mini, "failed");
        assert.match(
          (await at(p)).problem ?? "",
          /changes the team's own rules \(\.a6g\/team\.json\), and this machine takes those only from its operator/
        );
        assert.equal(gate(), own);
        // That it may lead is what it was asked for.
        change((team) => void (team.gate.full = own));
        await ask(p, lead);
        await watch(p.mini);
        await reach(p, p.mini, "leading", "waits", "done", "failed");
        assert.deepEqual(JSON.parse(readFileSync(join(p.mini.home, ".a6g", "team.json"), "utf8")).tasks.standby, ["mini"], JSON.stringify(await at(p)));
      },
      "worker",
      { merge: { through: "github", repo: "octocat/fixture" } }
    )
  );

  test(
    "and the one before it, once it left, builds for the team again when it's asked to",
    withPair(async (p) => {
      const app = join(p.studio.a6gHome, "app.json");
      write(p.studio.a6gHome, { "app.json": { ...JSON.parse(readFileSync(app, "utf8")), projects: { dir: tmp("a6g-studio-projects-") } } });
      write(join(p.studio.root, "home"), { ".claude.json": { oauthAccount: { accountUuid: "acct-two", planDisplayName: "Max 20x" } } });
      const studio = async (step: string): Promise<void> =>
        until(`studio: ${step}`, async () => {
          const state = macsOf(await p.store.controls.all()).find((each) => each.ask.machine === STUDIO);
          assert.ok(state?.step !== "failed" && state?.step !== "refused", JSON.stringify(state));
          return state?.step === step;
        });
      await watch(p.studio);
      await ask(p, lead);
      await watch(p.mini);
      await reach(p, p.mini, "done");
      await watch(p.studio);
      await ask(p, { do: "leave", machine: STUDIO, name: "studio", stop: "now" });
      await watch(p.studio);
      await studio("done");
      await ask(p, { ...joins, machine: STUDIO, name: "studio" });
      await watch(p.studio);
      await studio("done");
      assert.deepEqual([p.studio.entry().worker, (await p.store.lead?.read())?.machine], [true, "mini"]);
    }, "standby")
  );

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
      await until("mini to say so", async () => /mini has the lead now, and is still taking over/.test((await at(p)).problem ?? ""));
      // It's past taking back.
      assert.deepEqual([(await at(p)).step, macWithdraws(await at(p))], ["leading", false]);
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
