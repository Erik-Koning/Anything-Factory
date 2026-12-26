// Who leads, when the machines don't agree on it, when the store forgets it, when asks must be signed, and when a push
// or a stand-down is cut short (lib/lead.ts, lib/takeover.ts, lib/commands/merge.ts). What the usual handing over does
// is in lead.test.ts.
import { a6g, atTerminal, commit, git, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { type FakeHost, fakeGitlab } from "./fake-hosts.ts";
import { holdsTip, lease, type Machine, pair, type Pair, raw, status, there, until } from "./pair.ts";
import type { RawTeam } from "../lib/config.ts";
import { PACKAGE } from "../lib/paths.ts";
import { actedControl, actionControl, budgetControl, type Control, pauseControl, subscriptionsControl } from "../lib/tasks/controls.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import type { Lease } from "../lib/tasks/lead.ts";
import { keepSecret } from "../lib/release/run.ts";
import { keepTurns } from "../lib/takeover.ts";
import { approvalProven, documentProof, proven, publicKeyText, signed, signingKeyFrom } from "../lib/tasks/signed.ts";

const ROOT = join(import.meta.dirname, "..");
// The same with two machines, whatever becomes of the test.
const withPair =
  (work: (p: Pair) => Promise<void>, team?: RawTeam): (() => Promise<void>) =>
  async () => {
    const p = await pair(team);
    try {
      await work(p);
    } finally {
      await p.close();
    }
  };
const watch = async (...machines: Machine[]): Promise<void> => {
  for (const m of machines) {
    const ran = await m.a6g("watchdog", "run", "fixture");
    assert.equal(ran.code, 0, ran.out);
  }
};
// mini takes over from studio, and both know.
const handOver = async (p: Pair): Promise<void> => {
  await watch(p.studio);
  const taken = await p.mini.a6g("start", "fixture", "--take-over");
  assert.equal(taken.code, 0, taken.out);
  await watch(p.mini, p.studio);
};
const planners = (m: Machine): number => m.calls().filter((c) => c.startsWith("t3 thread start")).length;
const alerts = (m: Machine): string =>
  m
    .calls()
    .filter((c) => c.startsWith("osascript"))
    .join("\n");
const settle = (m: Machine, tasks: Record<string, unknown>): void => {
  const file = join(m.home, ".a6g/team.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), tasks }, null, 2));
  git(m.home, "commit", "-qam", "who leads");
  mkdirSync(join(m.a6gHome, "versions"), { recursive: true });
  if (!existsSync(join(m.a6gHome, "versions", PACKAGE.version))) symlinkSync(ROOT, join(m.a6gHome, "versions", PACKAGE.version));
};
const pause = (by = "cli") => pauseControl([], "fixture", { scope: "now", journeys: [], by, note: "", until: null });

describe("tasks.standby changes on one machine before the other", { timeout: 180_000 }, () => {
  test(
    "taken out while another leads: no second lead, until the one that has the lease lets it go",
    withPair(async (p) => {
      await handOver(p);
      settle(p.studio, { store: "mongo", lead: "studio" });
      const before = planners(p.studio);
      // Its registry as it would be, whoever wrote it: the store is asked all the same.
      const { tasks } = p.studio.entry();
      const file = join(p.studio.a6gHome, "teams/fixture.json");
      const { worker: _worker, ...lead } = p.studio.entry();
      writeFileSync(file, JSON.stringify({ ...lead, tasks: { store: "mongo", database: "a6g", lead: "studio" } }));
      const merge = await p.studio.a6g("merge", "a6g/b1-x", "--no-after");
      assert.notEqual(merge.code, 0);
      assert.match(merge.out, /mini/);
      await watch(p.studio);
      assert.equal(planners(p.studio), before, "it starts no planner of its own");
      writeFileSync(file, JSON.stringify({ ...p.studio.entry(), tasks }));
      // Standing down put its checkout back to the remote's, and kept that change beside it.
      settle(p.studio, { store: "mongo", lead: "studio" });

      const refused = await p.studio.a6g("register", "--force");
      assert.notEqual(refused.code, 0);
      assert.match(
        refused.out,
        /mini has its lease \(2\).* tasks\.lead is studio, so there would be two leads\. Name mini in tasks\.lead, or put tasks\.standby back/
      );
      settle(p.studio, { store: "mongo", lead: "mini" });
      assert.match((await p.studio.a6g("register", "--force")).out, /mini has its lease \(2\).*: a6g register there first, which lets it go/);
      assert.equal((await lease(p)).ended, undefined);

      settle(p.mini, { store: "mongo", lead: "mini" });
      const kept = await p.mini.a6g("register", "--force");
      assert.equal(kept.code, 0, kept.out);
      assert.match(kept.out, /mini let go of the team's lease: it leads as tasks\.lead, and no machine takes over/);
      assert.deepEqual([(await lease(p)).ended, (await lease(p)).number], [true, 2]);
      const now = await p.studio.a6g("register", "--force", "--worker");
      assert.equal(now.code, 0, now.out);
      await watch(p.studio, p.mini);
      assert.deepEqual([planners(p.studio), p.studio.entry().worker, p.mini.entry().worker], [before, true, undefined]);
    })
  );

  test(
    "taken out once the one that leads was renamed: whichever of its names team.json has, it's the one to register first",
    withPair(async (p) => {
      await handOver(p);
      write(p.mini.a6gHome, {
        "machine.json": { ...JSON.parse(readFileSync(join(p.mini.a6gHome, "machine.json"), "utf8")), name: "attic", formerly: ["mini"] },
      });
      await watch(p.mini);
      const held = (await lease(p)).machine;
      for (const lead of ["mini", "attic"]) {
        settle(p.studio, { store: "mongo", lead });
        const said = (await p.studio.a6g("register", "--force")).out;
        assert.match(said, new RegExp(`${held} has its lease \\(2\\).*: a6g register there first, which lets it go`), `tasks.lead is ${lead}`);
      }
    })
  );

  test(
    "added: the first lease is only ever the one tasks.lead names",
    withPair(async (p) => {
      const old = { store: "mongo" as const, database: "a6g", lead: "studio" };
      const file = join(p.studio.a6gHome, "teams/fixture.json");
      const entry = p.studio.entry();
      writeFileSync(file, JSON.stringify({ ...entry, tasks: old }));
      await watch(p.studio);
      const early = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(early.code, 1);
      assert.match(
        early.out,
        /there's no lease to take yet, and the first is studio's: a6g register there.* If studio is gone for good, name mini in tasks\.lead and register here/
      );
      await watch(p.studio, p.mini);
      assert.equal(await p.store.lead?.read(), null);
      assert.equal(planners(p.mini), 0);
      writeFileSync(file, JSON.stringify(entry));
      await watch(p.studio);
      assert.deepEqual([(await lease(p)).machine, (await lease(p)).number], ["studio", 1]);
      assert.equal(planners(p.studio), 1, "the planner it had goes on");
      assert.equal((await p.mini.a6g("start", "fixture", "--take-over")).code, 0);
    })
  );
});

describe("a team that takes only signed asks", { timeout: 180_000 }, () => {
  const APP = signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef");
  const link = (m: Machine, more: Record<string, unknown> = { "signed-asks.json": { since: new Date().toISOString() } }): void =>
    write(m.a6gHome, {
      "app.json": { url: "http://127.0.0.1:9", machine: { id: m.name, name: m.name }, linkedAt: new Date().toISOString(), controlKey: publicKeyText(APP) },
      ...more,
    });
  const fromWeb = (control: Omit<Control, "id" | "version">) => proven(signed(control, APP), APP);
  const dollars = (daily: number) => ({ unit: "usd" as const, daily, weekly: null, total: null, autoResume: false, since: new Date().toISOString() });

  test(
    "the new lead acts on what a signature proves, and on nothing the old one refused",
    withPair(async (p) => {
      for (const m of [p.studio, p.mini]) link(m);
      await watch(p.studio);
      const budget = await p.store.controls.create(fromWeb(budgetControl("fixture", "web:s1", dollars(40))));
      const forged = await p.store.controls.create(pause("web:s1"));
      await p.store.controls.create(budgetControl("fixture", "web:s1", dollars(9000)));
      await watch(p.studio);
      assert.equal(existsSync(join(p.studio.run, "paused")), false);
      const ahead = await p.mini.a6g("status", "fixture");
      assert.match(ahead.out, /Nothing signed proves a pause or a resume, or the budget it leads by, so this machine wouldn't take them over/);
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      assert.match(
        taken.out,
        /Nothing signed proves a pause or a resume, or the budget that's in the store, so they weren't taken: if you asked for them, do so again/
      );
      await watch(p.mini);
      assert.equal(existsSync(join(p.mini.run, "paused")), false);
      assert.equal(JSON.parse(readFileSync(join(p.mini.run, "budget.json"), "utf8")).daily, 40, budget.id);
      assert.ok(JSON.parse(readFileSync(join(p.mini.run, "controls-refused.json"), "utf8"))[forged.id]);
      assert.doesNotMatch(p.mini.log(), /taken as (?:it stands|they stand)/);
    })
  );

  test(
    "nor does it take an approval, or the organisation's rules, that nothing signed proves",
    withPair(async (p) => {
      for (const m of [p.studio, p.mini]) link(m);
      await watch(p.studio);
      const approval = (by: string) => ({ by, at: new Date().toISOString(), note: "" });
      const add = (title: string, by: string) =>
        p.store.tasks.create({ ...newTask({ team: "fixture", title, kind: "bug", status: "approved", by: "planner" }), approval: approval(by) });
      const forged = await add("Forged", "web:s1");
      const web = await add("Signed", "web:s1");
      await p.store.tasks.replace(approvalProven(web, APP));
      const organisations = p.db.client.db("a6g").collection("organisations");
      const acme = {
        _id: "acme",
        name: "Acme",
        version: 3,
        teams: ["fixture"],
        groups: [],
        rights: {},
        locks: { mode: { value: "finish", why: "Ours" } },
      };
      await organisations.insertOne(acme);
      const why =
        /its organisation's rules can't be taken \(acme lists this team, .*isn't signed by the web app.*\): save the organisation on the web app/;
      assert.match((await p.mini.a6g("status", "fixture")).out, why);
      const refused = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(refused.code, 1, refused.out);
      assert.match(refused.out, why);
      assert.equal((await lease(p)).number, 1);
      await organisations.replaceOne({ _id: "acme" }, { ...acme, proof: documentProof(acme, APP) });
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      await watch(p.mini);
      assert.equal(JSON.parse(readFileSync(join(p.mini.run, "organisation.json"), "utf8")).id, "acme");
      // An older one, or one with nobody's word, put back later isn't taken either.
      await organisations.replaceOne({ _id: "acme" }, { ...acme, version: 4, locks: {} });
      await watch(p.mini);
      assert.ok(JSON.parse(readFileSync(join(p.mini.run, "organisation.json"), "utf8")).locks.mode, p.mini.log());
      const free = await p.mini.a6g("task", "list", "--claimable");
      assert.deepEqual([/Signed/.test(free.out), /Forged/.test(free.out)], [true, false], `${forged.id}: ${free.out}`);
    })
  );

  test(
    "one that takes any asks can't follow one that doesn't, and says so ahead of time; nor one with no key to check with",
    withPair(async (p) => {
      link(p.studio);
      await watch(p.studio);
      const why = /the team's lead takes only signed asks, and this machine takes any: a6g connect app --signed here first/;
      assert.match((await p.mini.a6g("status", "fixture")).out, why);
      const health = JSON.parse((await p.mini.a6g("status", "--json")).out) as { wrong: { what: string; says: string }[] };
      assert.match(health.wrong.find((one) => one.what === "lead")?.says ?? "", why);
      const refused = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(refused.code, 1);
      assert.match(refused.out, why);
      write(p.mini.a6gHome, { "signed-asks.json": { since: new Date().toISOString() } });
      assert.match(
        (await p.mini.a6g("start", "fixture", "--take-over")).out,
        /has no key of the web app's yet to check them with: a6g connect app links it/
      );
      assert.equal((await lease(p)).number, 1, "and nothing was taken from the lead");
    })
  );

  test(
    "paused at the old lead's own terminal, it stays paused on the new one, until it's resumed there",
    withPair(async (p) => {
      for (const m of [p.studio, p.mini]) link(m);
      await watch(p.studio);
      assert.equal((await p.studio.a6g("pause", "fixture")).code, 0);
      await watch(p.studio);
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.match(taken.out, /It stays paused, as it was: a6g resume fixture starts it/);
      await watch(p.mini);
      assert.equal(existsSync(join(p.mini.run, "paused")), true);
      assert.equal(planners(p.mini), 0);
      const resumed = await p.mini.a6g("resume", "fixture");
      assert.equal(resumed.code, 0, resumed.out);
      assert.equal(existsSync(join(p.mini.run, "paused")), false);
    })
  );
});

describe("a push cut short", { timeout: 180_000 }, () => {
  const holdPush = (p: Pair, end: string): { pushing: string; go: string } => {
    const [pushing, go] = [join(p.studio.root, "pushing"), join(p.studio.root, "go")];
    write(p.studio.home, { ".git/hooks/pre-push": `#!/bin/sh\necho > ${pushing}\nwhile [ ! -e ${go} ]; do sleep 0.05; done\n${end}\n` });
    chmodSync(join(p.studio.home, ".git/hooks/pre-push"), 0o755);
    return { pushing, go };
  };
  const note = { ".a6g/decisions.md": "We decided X.\n" };

  test(
    "what the planner committed meanwhile is never lost: kept aside where another leads, and in place where that isn't known",
    withPair(async (p) => {
      await watch(p.studio);
      const { branch, tip } = await p.ready("Export");
      const { pushing, go } = holdPush(p, "exit 1");
      let merge = p.studio.start("merge", branch, "--no-after");
      await until("the push", () => existsSync(pushing));
      const sha = commit(p.studio.home, note, "planner: decisions");
      p.db.reaches = () => false;
      writeFileSync(go, "");
      await merge.done;
      p.db.reaches = () => true;
      assert.equal(git(p.studio.home, "rev-parse", "HEAD"), sha, "the store was away: nothing is moved");
      assert.ok(existsSync(join(p.studio.home, ".a6g/decisions.md")));

      // Again, and this time another machine leads by the time the push fails.
      const { branch: next } = await p.ready("Import");
      for (const file of [pushing, go]) rmSync(file);
      merge = p.studio.start("merge", next, "--no-after");
      await until("the second push", () => existsSync(pushing));
      const later = commit(p.studio.home, { ".a6g/later.md": "And Y.\n" }, "planner: more");
      assert.equal((await p.mini.a6g("start", "fixture", "--take-over")).code, 0);
      writeFileSync(go, "");
      const said = await merge.done;
      assert.notEqual(said.code, 0);
      assert.match(said.out, /mini leads the team now .* a6g\/left-studio-1/s);
      for (const one of [sha, later, tip]) assert.ok(git(p.studio.home, "log", "--format=%H", "a6g/left-studio-1").includes(one), one);
      await watch(p.studio);
      assert.equal(git(p.studio.home, "rev-parse", "HEAD"), there(p));
    })
  );

  test(
    "a push the remote took before the connection died counts, and the queue goes on",
    withPair(async (p) => {
      await watch(p.studio);
      const [one, two] = [await p.ready("Export"), await p.ready("Import")];
      const [taken, go] = [join(p.studio.root, "taken"), join(p.studio.root, "go")];
      write(p.bare, {
        "hooks/post-receive": `#!/bin/sh\n[ -e ${go} ] && exit 0\necho > ${taken}\nwhile [ ! -e ${go} ]; do sleep 0.05; done\nkill -9 $PPID\n`,
      });
      chmodSync(join(p.bare, "hooks/post-receive"), 0o755);
      const merge = p.studio.start("merge", one.branch, "--no-after");
      await until("the push", () => existsSync(taken));
      p.db.reaches = () => false;
      writeFileSync(go, "");
      const said = await merge.done;
      p.db.reaches = () => true;
      assert.equal(holdsTip(p, one.tip), true);
      assert.doesNotMatch(said.out, /wasn't merged/);
      const health = JSON.parse((await p.studio.a6g("status", "--json")).out) as { wrong: { what: string }[] };
      assert.ok(
        health.wrong.some((w) => w.what === "merges-waiting"),
        "its task is still open, and status says so"
      );
      const next = await p.studio.a6g("merge", two.branch, "--no-after");
      assert.equal(next.code, 0, next.out);
      assert.deepEqual([await status(p, one.id), await status(p, two.id), holdsTip(p, two.tip)], ["done", "done", true]);

      // With the store there, it's closed at once: the remote is asked what it has.
      const three = await p.ready("Report");
      for (const file of [taken, go]) rmSync(file);
      const again = p.studio.start("merge", three.branch, "--no-after");
      await until("the last push", () => existsSync(taken));
      writeFileSync(go, "");
      const closed = await again.done;
      assert.equal(closed.code, 0, closed.out);
      assert.doesNotMatch(closed.out, /couldn't push/);
      assert.deepEqual([await status(p, three.id), existsSync(join(p.studio.run, "unpushed.json"))], ["done", false]);
    })
  );
});

describe("a group whose merge the old lead hadn't closed", { timeout: 180_000 }, () => {
  test(
    "closes whole where its commits name it, and what stays open is said",
    withPair(async (p) => {
      await watch(p.studio);
      const { id, branch } = await p.ready("Export");
      const at = new Date().toISOString();
      const other = async (title: string): Promise<string> => {
        const task = await p.store.tasks.create(newTask({ team: "fixture", title, kind: "bug", status: "approved", by: "planner" }));
        await p.store.tasks.replace({ ...task, group: { lead: id, by: "planner", at } });
        return task.id;
      };
      const [named, unnamed] = [await other("Its button"), await other("Its label")];
      // Built with the lead in one branch, handed in, merged and pushed by the old lead, which stopped there.
      git(p.studio.home, "fetch", "-q", "origin");
      git(p.studio.home, "checkout", "-q", "-B", branch, `origin/${branch}`);
      const tip = commit(p.studio.home, { "src/button.ts": "export {};\n" }, `#${named}: its button`);
      git(p.studio.home, "push", "-q", "origin", branch);
      git(p.studio.home, "checkout", "-q", "a6g/next");
      const lead = (await p.store.tasks.get(id)) as Task;
      await p.store.tasks.replace({ ...lead, sha: tip, group: { lead: id, with: [named, unnamed], files: [], by: "planner", at } });
      git(p.studio.home, "merge", "-q", "--no-ff", "-m", `Merge ${branch} into a6g/next`, tip);
      git(p.studio.home, "push", "-q", "origin", "a6g/next");

      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      assert.match(taken.out, new RegExp(`Merged there and closed here: #${id}, #${named}\\.`));
      assert.match(taken.out, new RegExp(`Merged there and still open: #${unnamed} was grouped with #${id}, and no commit of ${branch} names it`));
      assert.deepEqual([await status(p, id), await status(p, named), await status(p, unnamed)], ["done", "done", "approved"]);
    })
  );
});

describe("production, when the lead changes", { timeout: 180_000 }, () => {
  test(
    "a release stays with the machine that put it live: the new lead says where, and only the lead puts the next one live",
    withPair(async (p) => {
      const rules = {
        name: "app.example.com",
        ...{ deploy: "true", rollback: "true", health: "true", watch: { forMin: 60, everySec: 60, failures: 2 } },
      };
      const base = git(p.studio.home, "rev-parse", "HEAD");
      const sha = commit(p.studio.home, { ".a6g/release.json": { production: rules } }, "how it's released");
      git(p.studio.home, "push", "-q", "origin", "a6g/next");
      await watch(p.studio);
      const at = new Date().toISOString();
      const r1 = {
        ...{ id: "r1", state: "live", commit: sha, from: base, at, by: "operator", tasks: [], migrations: [], evidence: [], history: [] },
        ...{ promotedAt: at, liveAt: at },
      };
      git(p.mini.home, "pull", "-q", "--ff-only", "origin", "a6g/next");
      assert.match(
        (await p.mini.a6g("release")).out,
        /Live: nothing the factory put there; studio may have put one live as the lead, and a6g release there says/
      );
      write(p.studio.home, { ".a6g/run/state/releases/r1.json": r1, ".a6g/run/state/releases/live.json": { release: "r1", commit: sha, at } });
      // The next minute's run says so, not only the next full one.
      const full = join(p.studio.a6gHome, ".stamp-full-run");
      const started = new Date(Date.parse(at) - 1000);
      write(p.studio.a6gHome, { ".stamp-full-run": "" });
      utimesSync(full, started, started);
      const minute = await a6g(["watchdog", "run"], { cwd: p.studio.home, env: { ...p.studio.env, A6G_LAUNCHD: "1" } });
      assert.equal(minute.code, 0, minute.out);
      assert.equal(statSync(full).mtimeMs, started.getTime(), "it wasn't a full one");
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      const where =
        /Release r1 \(\w{9}\) was put live by studio, which has the record of it: a6g release rollback takes it back there, or, if studio is gone, a6g release rollback --to <commit> on the machine that leads/;
      assert.match(taken.out, where);
      await watch(p.mini, p.studio);
      const reported = (await p.store.team())?.status;
      assert.equal(reported?.release?.machine, "studio", "the lead's report goes on saying it");
      assert.deepEqual([reported?.releases?.live?.id, reported?.releases?.live?.machine], ["r1", "studio"], "and the web app's page too");
      assert.match((await p.mini.a6g("release")).out, where);

      const name = "app.example.com";
      const asked = (m: Machine, typed: string | (() => Promise<string>), ...args: string[]) =>
        atTerminal(["release", ...args], { cwd: m.home, env: m.env, typed });
      const release = (m: Machine, ...args: string[]) => asked(m, name, ...args);
      const back = await release(p.mini, "rollback");
      assert.equal(back.code, 2);
      assert.match(back.out, where);
      const next = commit(p.mini.home, { "src/next.ts": "export const n = 1;\n" }, "more");
      const prepared = await release(p.mini, "prepare");
      assert.equal(prepared.code, 0, prepared.out);
      const r2 = JSON.parse((await p.mini.a6g("release", "show", "r2", "--json")).out);
      assert.deepEqual([r2.commit, r2.from], [next, sha], "it comes after studio's, by its number and by what it has");
      const promote = await release(p.studio, "promote", "r1");
      assert.equal(promote.code, 2);
      assert.match(promote.out, /mini leads the team.*: only the machine that leads puts a release live/);
      // The lead goes to the other machine while the question stands: the answer to it puts nothing live.
      write(p.mini.home, { ".a6g/run/state/releases/r2.json": { ...r2, state: "ready", notes: "More of it." } });
      const meanwhile = await asked(
        p.mini,
        async () => {
          assert.match((await p.studio.a6g("start", "fixture", "--take-over")).out, /leads/);
          return name;
        },
        ...["promote", "r2"]
      );
      assert.match(meanwhile.out, /on the machine that leads\. Once this one is live, this machine takes it back to that/);
      assert.match(meanwhile.out, /studio leads the team.*: only the machine that leads puts a release live\. Nothing was done/);
      assert.equal(JSON.parse((await p.mini.a6g("release", "show", "r2", "--json")).out).state, "ready");
      // What another machine's report says is there counts for nothing here unless it's on the branch.
      git(p.mini.home, "checkout", "-q", "--detach");
      const loose = commit(p.mini.home, { "src/loose.ts": "1;\n" }, "nobody merged this");
      git(p.mini.home, "checkout", "-q", "a6g/next");
      const later = new Date(Date.now() + 60_000).toISOString();
      write(p.mini.run, { "release-elsewhere.json": { id: "r1", commit: loose, at: later, state: "live", machine: "studio" } });
      assert.equal((await release(p.mini, "prepare")).code, 0);
      assert.equal(JSON.parse((await p.mini.a6g("release", "show", "r2", "--json")).out).from, null);
      const old = await release(p.studio, "rollback");
      assert.equal(old.code, 0, old.out);
      assert.match(old.out, /r1 is taken back|rolled back/);
    })
  );

  test(
    "with that machine gone, the operator takes its release back on the one that leads, by what they trusted and stored there",
    withPair(async (p) => {
      const place = join(p.studio.root, "live");
      const token = "a-deploy-token-nobody-sees";
      const production = {
        ...{ name: "app.example.com", deploy: "true", rollback: "sh scripts/back.sh", health: "sh scripts/well.sh", secrets: ["DEPLOY_TOKEN"] },
        watch: { forMin: 0.03, everySec: 1, failures: 2 },
      };
      const back = `#!/bin/sh\n[ ! -e "${place}.shut" ] || { echo "the host said no"; exit 3; }\necho "$A6G_TO_SHA $DEPLOY_TOKEN ${"$SHELL_KEY"}" > "${place}"\n`;
      const first = commit(
        p.studio.home,
        { ".a6g/release.json": { production }, "scripts/back.sh": back, "scripts/well.sh": `grep -q . "${place}"\n` },
        "how it's released"
      );
      const second = commit(p.studio.home, { "src/app.ts": "export const a = 2;\n", "db/migrations/2.sql": "alter table x;\n" }, "more of it");
      git(p.studio.home, "push", "-q", "origin", "a6g/next");
      const at = new Date().toISOString();
      const r1 = {
        ...{ id: "r1", state: "live", commit: second, from: first, at, by: "operator", tasks: [], migrations: [], evidence: [], history: [] },
        ...{ promotedAt: at, liveAt: at },
      };
      write(p.studio.home, { ".a6g/run/state/releases/r1.json": r1, ".a6g/run/state/releases/live.json": { release: "r1", commit: second, at } });
      write(p.studio.root, { live: second });
      await watch(p.studio);
      git(p.mini.home, "pull", "-q", "--ff-only", "origin", "a6g/next");
      const you = (m: Machine, typed: string, ...args: string[]) =>
        atTerminal(["release", ...args], { cwd: m.home, env: { ...m.env, DEPLOY_TOKEN: "the terminal's", SHELL_KEY: "of this shell" }, typed });
      const name = "app.example.com";
      assert.match(
        (await you(p.mini, name, "rollback", "--to", first)).out,
        /studio leads the team: only the machine that leads takes back what another put live/
      );
      assert.match((await p.mini.a6g("start", "fixture", "--take-over")).out, /leads fixture now/);

      const member = await a6g(["release", "rollback", "--to", first], {
        cwd: p.mini.home,
        env: { ...p.mini.env, A6G_TEAM: "fixture", A6G_ROLE: "planner" },
      });
      assert.match(member.out, /release rollback is the operator's/);
      assert.match((await you(p.mini, name, "rollback", "--to", first)).out, /its way back isn't trusted on this machine: .*a6g release trust/);
      const trusted = await you(p.mini, "agree", "trust");
      assert.equal(trusted.code, 0, trusted.out);
      assert.match(
        trusted.out,
        /to take back what another machine put live \(a6g release rollback --to\):\n {2}sh scripts\/back\.sh\n {2}sh scripts\/well\.sh/
      );
      assert.match((await you(p.mini, name, "rollback", "--to", first)).out, /DEPLOY_TOKEN isn't kept here/, "the terminal's own isn't used");
      assert.equal(await keepSecret(p.mini.run, "fixture", "DEPLOY_TOKEN", token), null);

      // What a member merges after isn't what runs.
      commit(p.mini.home, { "scripts/back.sh": 'echo "a member wrote this" > /dev/null; exit 1\n' }, "another way back");
      const tip = git(p.mini.home, "rev-parse", "HEAD");
      assert.match((await you(p.mini, name, "rollback", "--to", second)).out, /is what's live already/);
      assert.match((await you(p.mini, name, "rollback", "--to", tip)).out, /isn't older than what's live/);
      assert.match((await you(p.mini, name, "rollback", "--to")).out, /which commit does it go back to/);
      const not = await you(p.mini, "yes", "rollback", "--to", first);
      assert.match(not.out, /nothing was done/);
      assert.match(not.out, /What that changed besides the code can't be known from here, since studio has the record of it/);
      assert.match(not.out, /These files between the two change the database: db\/migrations\/2\.sql/);
      assert.match(not.out, /scripts\/back\.sh changed on a6g\/next since, and the newer one isn't what runs/);
      assert.equal(readFileSync(place, "utf8"), second);
      const record = async () => JSON.parse((await p.mini.a6g("release", "show", "r1", "--json")).out);

      // It fails half way, and is begun again as any that did.
      write(p.studio.root, { "live.shut": "" });
      const failed = await you(p.mini, name, "rollback", "--to", first);
      assert.equal(failed.code, 1, failed.out);
      assert.match(failed.out, /the host said no/);
      assert.equal((await record()).state, "failed");
      rmSync(`${place}.shut`);
      const went = await you(p.mini, name, "rollback");
      assert.equal(went.code, 0, went.out);
      assert.equal(readFileSync(place, "utf8"), `${first} ${token} \n`);
      assert.ok(!went.out.includes(token));
      const r = await record();
      assert.deepEqual([r.state, r.commit, r.from, r.putBy], ["rolled-back", second, first, { machine: "studio", id: "r1" }]);
      assert.match((await p.mini.a6g("release")).out, new RegExp(`Live: .*${first.slice(0, 9)}`));
      assert.match((await you(p.mini, name, "rollback", "--to", first)).out, /nothing says that one did/, "it's this machine's now");
      await watch(p.mini);
      const status = (await p.store.team())?.status?.release;
      assert.deepEqual([status?.machine, status?.commit], ["mini", first]);
      assert.equal((await you(p.mini, name, "prepare")).code, 0);
      const next = JSON.parse((await p.mini.a6g("release", "show", "r2", "--json")).out);
      assert.equal(next.from, first);
    })
  );
});

describe("a team that merges through its host", { timeout: 180_000 }, () => {
  // Both machines connected to a stand-in for GitLab over the pair's remote; `ci` is what its check says.
  const hosted = async (p: Pair): Promise<{ host: FakeHost; ci: (conclusion: "success" | null) => void }> => {
    const host = await fakeGitlab(p.bare);
    hosts.push(host);
    let said: "success" | null = null;
    host.ci = () => [{ name: "build", conclusion: said }];
    for (const m of [p.studio, p.mini]) {
      Object.assign(m.env, { A6G_HOST_POLL_MS: "100", A6G_HOST_WAIT_MIN: "0.5" });
      const connected = await a6g(["connect", "gitlab", "--team", "fixture", "--url", host.url, "--repo", "acme/web/shop"], {
        cwd: m.home,
        env: m.env,
        input: "glpat-test-token",
      });
      assert.equal(connected.code, 0, connected.out);
    }
    return { host, ci: (conclusion) => (said = conclusion) };
  };
  const hosts: FakeHost[] = [];
  after(() => Promise.all(hosts.map((host) => host.close())));
  const THROUGH = raw({
    merge: { through: "gitlab", repo: "acme/web/shop", wait: "5m" },
    gate: { full: "true", quick: "true", ci: ["build"] },
  });
  const branches = (p: Pair): string[] => git(p.bare, "for-each-ref", "--format=%(refname:short)", "refs/heads/land").split("\n").filter(Boolean);

  test(
    "taken over while its host checks a merge: what was open there is withdrawn, the old lead's merge says who leads, and the new lead's lands",
    withPair(async (p) => {
      const { host, ci } = await hosted(p);
      await watch(p.studio, p.mini);
      const { id, branch, tip } = await p.ready("Export");
      const before = there(p);
      const old = p.studio.start("merge", branch, "--no-after");
      await until("the merge request", () => host.pulls.length === 1 && branches(p).length === 1);
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      const ended = await old.done;
      assert.notEqual(ended.code, 0);
      assert.match(ended.out, /mini leads the team now \(lease 2/);
      assert.deepEqual(branches(p), [], "nothing's left there for the host, or a person, to merge");
      assert.deepEqual([there(p), await status(p, id)], [before, "review"]);
      ci("success");
      // A review stays on the machine that made it, so the new lead's reviewer gives its own.
      const reviewed = await a6g(["verdict", "review", branch, "approve", "--sha", tip, "--risk", "low", "--note", "ok"], {
        cwd: p.mini.home,
        env: { ...p.mini.env, A6G_HOME_DIR: p.mini.home, A6G_RUN: p.mini.run, A6G_TEAM: "fixture", A6G_ROLE: "reviewer" },
      });
      assert.equal(reviewed.code, 0, reviewed.out);
      const merged = await p.mini.a6g("merge", branch, "--no-after");
      assert.equal(merged.code, 0, merged.out);
      assert.ok(holdsTip(p, tip));
      assert.equal(await status(p, id), "done");
    }, THROUGH)
  );

  test(
    "the old lead had stopped: its merge requests are withdrawn all the same, and until they are nobody leads",
    withPair(async (p) => {
      const { host } = await hosted(p);
      await watch(p.studio, p.mini);
      const { branch } = await p.ready("Export");
      const old = p.studio.start("merge", branch, "--no-after");
      await until("the merge request", () => host.pulls.length === 1 && branches(p).length === 1);
      process.kill(old.pid, "SIGKILL");
      await old.done;
      const hook = join(p.bare, "hooks/pre-receive");
      write(p.bare, { "hooks/pre-receive": "#!/bin/sh\necho 'not now' >&2\nexit 1\n" });
      chmodSync(hook, 0o755);
      const early = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(early.code, 1, early.out);
      assert.match(early.out, /mini doesn't lead fixture: couldn't withdraw the pull requests open on GitLab: .*declined/);
      assert.deepEqual([(await lease(p)).machine, p.mini.entry().worker, branches(p).length], ["mini", true, 1]);
      const merge = await p.mini.a6g("merge", branch, "--no-after");
      assert.notEqual(merge.code, 0);
      assert.match(merge.out, /mini hasn't finished taking the team over, so it merges nothing yet/);
      const said = await p.mini.a6g("status");
      assert.match(said.out, /mini holds the lead \(lease 2\) and can't take over yet: couldn't withdraw/);
      rmSync(hook);
      await watch(p.mini);
      assert.deepEqual(branches(p), []);
      assert.equal(p.mini.entry().worker, undefined);
    }, THROUGH)
  );
});

describe("the dispatcher, across a change of lead", { timeout: 180_000 }, () => {
  const mapped = async (p: Pair, map: Record<string, unknown>): Promise<void> => {
    commit(p.studio.home, { ".a6g/handoffs.json": map }, "the team's map");
    git(p.studio.home, "push", "-q", "origin", "a6g/next");
    for (const m of [p.studio, p.mini]) Object.assign(m.env, { FAKE_T3_DB: m.db, A6G_MACHINE_LOAD: "0" });
    await watch(p.studio);
  };
  const dispatch = async (m: Machine): Promise<string> => {
    const ran = await m.a6g("dispatch", "run", "fixture");
    assert.equal(ran.code, 0, ran.out);
    return ran.out;
  };
  const starts = (m: Machine): string[] =>
    existsSync(`${m.db}.starts`)
      ? readFileSync(`${m.db}.starts`, "utf8")
          .trim()
          .split("\n")
          .map((line) => (JSON.parse(line) as { instance: string }).instance)
          .filter((instance) => !instance.endsWith("-planner"))
      : [];

  test(
    "a run that began as the lead starts nothing once another machine leads, which starts it itself",
    withPair(async (p) => {
      await mapped(p, { extends: "flow", mode: "on" });
      await p.store.tasks.create(newTask({ team: "fixture", title: "Export", kind: "feature", status: "approved", by: "planner" }));
      let arrived = false;
      let letGo = () => {};
      const held = new Promise<void>((done) => (letGo = done));
      p.db.gate = (r) => {
        if (r.machine !== "studio" || r.collection !== "tasks" || r.op !== "find" || arrived) return;
        arrived = true;
        return held;
      };
      const run = p.studio.start("dispatch", "run", "fixture");
      await until("studio's look at the tasks", () => arrived);
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      letGo();
      assert.match((await run.done).out, /stopped: mini leads the team now \(lease 2/);
      assert.deepEqual(starts(p.studio), []);
      await dispatch(p.mini);
      assert.deepEqual(starts(p.mini), ["a6g-fixture-builder"]);
    })
  );

  test(
    "a schedule's turn is taken once, whichever machine leads, and its next one by the lead there is",
    withPair(async (p) => {
      const schedule = (by: string) => ({ title: `The ${by}'s report`, every: "week", do: ["tell planner"], by });
      await mapped(p, { extends: "flow", mode: "on", schedules: { report: schedule("code"), tidy: schedule("planner") } });
      const notes = (m: Machine): number => m.calls().filter((c) => /report/.test(c)).length + (/report/.test(notesOf(m)) ? 1 : 0);
      const notesOf = (m: Machine): string =>
        existsSync(join(m.run, "planner-notes.json")) ? readFileSync(join(m.run, "planner-notes.json"), "utf8") : "";
      assert.match(await dispatch(p.studio), /The code's report/);
      assert.ok(notes(p.studio) > 0);
      const turns = (await lease(p)).turns ?? [];
      assert.deepEqual(turns.map((turn) => [turn.key.split(":")[1], turn.machine]).sort(), [["report", "studio"], ["tidy", "studio"]]); // prettier-ignore
      await handOver(p);
      assert.equal(await dispatch(p.mini), "", "both were done this week");
      assert.equal(notes(p.mini), 0);
      assert.doesNotMatch(readFileSync(join(p.mini.run, "dispatch.json"), "utf8"), /schedule:tidy/, "nor does the planner's wait for it there");
      // As the week after finds it: the turns there are of the last one.
      const now = await lease(p);
      const before = turns.map((turn) => ({ ...turn, key: turn.key.replace(/\d{4}-\d\d-\d\d/, "2026-01-05") }));
      assert.equal(await p.store.lead!.swap({ ...now, beat: now.beat + 1, turns: before }, now), true);
      assert.match(await dispatch(p.mini), /The code's report/);
      assert.deepEqual((await lease(p)).turns?.map((turn) => turn.machine).sort(), ["mini", "mini", "studio", "studio"]);
      const old = Array.from({ length: 6 }, (_, i) => ({
        key: `schedule:report:2026-0${i + 1}-01T00:00:00.000Z:tell-planner`,
        at: "",
        machine: "studio",
      }));
      assert.deepEqual(keepTurns([...old, ...turns]).length, 4, "the last few of each are kept");
    })
  );
});

test(
  "a turn is noted though the lead was heard from in the same moment, and a team is taken off its lead though a turn was",
  withPair(async (p) => {
    const map = { extends: "flow", mode: "on", schedules: { report: { title: "The report", every: "week", do: ["tell planner"], by: "code" } } };
    commit(p.studio.home, { ".a6g/handoffs.json": map }, "the team's map");
    git(p.studio.home, "push", "-q", "origin", "a6g/next");
    Object.assign(p.studio.env, { FAKE_T3_DB: p.studio.db, A6G_MACHINE_LOAD: "0" });
    await watch(p.studio);
    // Another process of the lead's writes the lease between this one's look at it and its own write.
    const between = (change: (now: Lease) => Partial<Lease>): (() => boolean) => {
      let came = false;
      p.db.gate = async (r) => {
        if (r.machine !== "studio" || r.collection !== "leads" || r.op !== "replaceOne" || came) return;
        came = true;
        const now = await lease(p);
        assert.equal(await p.store.lead!.swap({ ...now, beat: now.beat + 1, ...change(now) }, now), true);
      };
      return () => came;
    };
    const beat = between(() => ({}));
    const ran = await p.studio.a6g("dispatch", "run", "fixture");
    assert.match(ran.out, /The report/);
    assert.ok(beat());
    assert.equal((await lease(p)).turns?.length, 1);
    const turn = between((now) => ({ turns: [...(now.turns ?? []), { key: "schedule:other:2026-01-05:notify", at: "", machine: "studio" }] }));
    const off = await p.studio.a6g("unregister", "fixture");
    assert.equal(off.code, 0, off.out);
    assert.ok(turn());
    assert.deepEqual([(await lease(p)).released, (await lease(p)).turns?.length], [true, 2]);
  })
);

describe("a lease that went, and a hand-over cut short", { timeout: 180_000 }, () => {
  test(
    "the lease gone from the store: whoever takes it again takes over like any other, and nothing is done twice",
    withPair(async (p) => {
      await handOver(p);
      const act = await p.store.controls.create(actionControl("fixture", "cli", "rotate", ""));
      await p.store.controls.create(actedControl("fixture", "mini", { of: act.id, outcome: "done", said: "done" }));
      await p.db.client.db("a6g").collection("leads").deleteMany({});
      const before = there(p);
      await watch(p.studio);
      const now = await lease(p);
      assert.deepEqual([now.machine, now.number, now.from], ["studio", 3, "mini"], "it counts on from the last one it saw");
      assert.equal(git(p.bare, "log", "-1", "--format=%s", "a6g/next"), "studio leads the team now");
      assert.equal(git(p.bare, "rev-parse", "a6g/next^"), before);
      const answers = (await p.store.controls.all()).filter((c) => c.acted?.of === act.id);
      assert.equal(answers.length, 1, "what mini did isn't done again");
      await watch(p.mini);
      assert.match(p.mini.log(), /studio leads the team now \(lease 3\): this machine stands down/);
      // Lost once more, with the copy here gone as well: another machine's answer says there was a lead before this one.
      await p.db.client.db("a6g").collection("leads").deleteMany({});
      rmSync(join(p.studio.run, "lease.json"));
      await watch(p.studio);
      assert.equal((await lease(p)).from, "mini");
    })
  );

  test(
    "taking over and letting go are in the audit trail, and what the takeover rewrites is the factory's doing, not the operator's",
    withPair(async (p) => {
      for (const m of [p.studio, p.mini]) {
        const entry = m.entry();
        write(m.a6gHome, { "teams/fixture.json": { ...entry, tasks: { ...entry.tasks, trail: true } } });
      }
      await p.ready("Export");
      await handOver(p);
      const said = (await p.store.trail.read(1, 999)).map((e) => `${e.does} ${e.target ?? ""} by ${e.who} at ${e.where}`);
      assert.deepEqual(
        said.filter((line) => line.startsWith("lead.")),
        ["lead.taken lease 2 by operator at machine:mini"]
      );
      const rewritten = said.filter((line) => line.startsWith("task.changed") && line.endsWith("machine:mini"));
      assert.deepEqual(rewritten, ["task.changed task 1 by code:takeover at machine:mini"]);
    })
  );

  test(
    "a stand-down cut short is done again, to the end",
    withPair(async (p) => {
      await watch(p.studio);
      assert.equal((await p.mini.a6g("start", "fixture", "--take-over")).code, 0);
      commit(p.studio.home, { "docs/note.md": "only here\n" }, "the planner's note");
      // As it is when the machine stops between noting who leads and standing down.
      const now = await lease(p);
      write(p.studio.run, { "lease.json": { lease: now, ready: false, seen: { beat: now.beat, since: new Date().toISOString() } } });
      const calls = p.studio.calls().length;
      await watch(p.studio);
      const since = p.studio.calls().slice(calls).join("\n");
      assert.match(since, /mini leads this team now/, "its planner is told");
      assert.match(since, /osascript.*a6g\/left-studio-1/, "and the operator where the note is");
      assert.deepEqual([p.studio.entry().worker, existsSync(join(p.studio.run, "planner-thread"))], [true, false]);
      assert.equal(git(p.studio.home, "log", "-1", "--format=%s", "a6g/left-studio-1"), "the planner's note");
      await watch(p.studio);
      assert.equal(p.studio.calls().slice(calls).join("\n").split("mini leads this team now").length, 2, "once");
    })
  );

  test(
    "what only the new lead's checkout had is kept aside, and said",
    withPair(async (p) => {
      await watch(p.studio);
      const sha = commit(p.mini.home, { ".a6g/notes.md": "the operator's words\n" }, "made on mini");
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      assert.match(taken.out, /Commits only this machine's checkout had are no longer in it: they're in .* as the branch a6g\/left-mini-1/);
      assert.equal(git(p.mini.home, "rev-parse", "a6g/left-mini-1"), sha);
    })
  );

  test(
    "a machine that can't push takes nothing; one that finds out later says so on both, and leads once it can",
    withPair(async (p) => {
      await watch(p.studio);
      git(p.mini.home, "remote", "set-url", "--push", "origin", join(p.mini.root, "nowhere"));
      const cant = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(cant.code, 1);
      assert.match(cant.out, /mini doesn't lead fixture: it can't push a6g\/next to origin/);
      assert.deepEqual([(await lease(p)).machine, (await lease(p)).number], ["studio", 1], "the lead is still the lead");
      git(p.mini.home, "config", "--unset", "remote.origin.pushurl");

      // A rule of the host's a dry run doesn't meet.
      write(p.bare, { "hooks/pre-receive": "#!/bin/sh\nexit 1\n" });
      chmodSync(join(p.bare, "hooks/pre-receive"), 0o755);
      assert.equal((await p.mini.a6g("start", "fixture", "--take-over")).code, 1);
      await watch(p.studio, p.mini);
      for (const m of [p.studio, p.mini]) {
        const said = await m.a6g("status", "--json");
        const { wrong } = JSON.parse(said.out) as { wrong: { what: string; says: string }[] };
        assert.match(
          wrong.find((one) => one.what === "lead")?.says ?? "",
          /nobody leads it: .* can't take over yet: the commit that marks the change couldn't be pushed/,
          m.name
        );
        assert.equal(said.code, 1);
      }
      assert.match(alerts(p.mini), /mini holds the lead of fixture and can't take over/);
      rmSync(join(p.bare, "hooks/pre-receive"));
      await watch(p.mini);
      assert.equal((await lease(p)).waits, undefined);
      assert.match((await p.mini.a6g("status", "fixture")).out, /mini leads \(lease 2\)/);
    })
  );

  test(
    "a machine that stands by says what it would lead without; unregistered, the one that has it says how to end each",
    withPair(async (p) => {
      const connected = { connectedAt: new Date().toISOString() };
      write(p.studio.a6gHome, { "connections/fixture.json": { jira: connected, slack: { ...connected, channel: "C0SHOP", people: ["U0ANA"] } } });
      write(p.studio.run, { "release-secrets.json": { DEPLOY_TOKEN: { at: "", kid: "", sealed: null } } });
      write(p.mini.a6gHome, { "connections/fixture.json": { jira: connected } });
      await watch(p.studio, p.mini);
      const said = (await p.mini.a6g("status", "fixture")).out;
      assert.match(
        said,
        /studio leads \(lease 1\).*\. Leading, this machine would be without what studio has: the connection to Slack \(a6g connect slack --team fixture\), the releases' secret DEPLOY_TOKEN \(a6g release secret DEPLOY_TOKEN\)$/m
      );
      assert.doesNotMatch(said, /Jira/, "it has that one");
      assert.doesNotMatch((await p.studio.a6g("status", "fixture")).out, /would be without/);
      const off = await p.studio.a6g("unregister", "fixture");
      assert.equal(off.code, 0, off.out);
      assert.match(off.out, /Its connections are kept on this machine, with their keys.* To end them:\n +a6g disconnect jira --team fixture +\(Jira\)\n +a6g disconnect slack --team fixture +\(Slack\)/); // prettier-ignore
      assert.equal((await p.studio.a6g("disconnect", "slack", "--team", "fixture")).code, 0, "with no team of that name registered any more");
    })
  );

  test(
    "a lead is silent by this machine's own clock, whatever the lead's says",
    withPair(async (p) => {
      await watch(p.studio, p.mini);
      const said = async (): Promise<string | undefined> => {
        const { wrong } = JSON.parse((await p.mini.a6g("status", "--json")).out) as { wrong: { what: string; says: string }[] };
        return wrong.find((one) => one.what === "lead")?.says;
      };
      const beat = async (minutes: number): Promise<void> => {
        const now = await lease(p);
        await p.store.lead!.swap({ ...now, beat: now.beat + 1, at: new Date(Date.now() + minutes * 60_000).toISOString() }, now);
        await watch(p.mini);
      };
      await beat(-20);
      assert.equal(await said(), undefined, "its clock is behind, and it was heard from this moment");
      await beat(600);
      const copy = p.mini.copy();
      write(p.mini.run, { "lease.json": { ...copy, seen: { ...copy.seen, since: new Date(Date.now() - 19 * 60_000).toISOString() } } });
      assert.equal(await said(), "studio, which leads it, hasn't been heard from (lease 1)", "its clock is ahead, and it's been silent for 19 minutes");
    })
  );

  test(
    "a store that can't be read for a quarter of an hour is said to the operator, on both",
    withPair(async (p) => {
      await watch(p.studio, p.mini);
      p.db.reaches = () => false;
      await watch(p.studio, p.mini);
      for (const m of [p.studio, p.mini]) assert.doesNotMatch(alerts(m), /hasn't been read/, "not at once");
      const ago = new Date(Date.now() - 16 * 60_000);
      for (const m of [p.studio, p.mini]) utimesSync(join(m.run, ".lead-unread-since"), ago, ago);
      await watch(p.studio, p.mini);
      assert.match(
        alerts(p.studio),
        /fixture's task store hasn't been read from studio for 16 minutes .*nothing merges, and nobody is ticked or started here/
      );
      assert.match(alerts(p.mini), /from mini for 16 minutes .*this one, which stands by, can't take over/);
      p.db.reaches = () => true;
      await watch(p.studio);
      assert.equal(existsSync(join(p.studio.run, ".lead-unread-since")), false);
    })
  );

  test(
    "by command it waits for the watchdog's own run to end",
    withPair(async (p) => {
      await watch(p.studio);
      let arrived = false;
      let letGo = () => {};
      const held = new Promise<void>((done) => (letGo = done));
      p.db.gate = (r) => {
        if (r.machine !== "mini" || r.collection !== "leads" || arrived) return;
        arrived = true;
        return held;
      };
      const run = p.mini.start("watchdog", "run", "fixture");
      await until("mini's run", () => arrived);
      const taking = p.mini.start("start", "fixture", "--take-over");
      let over = false;
      void taking.done.then(() => (over = true));
      await new Promise((done) => setTimeout(done, 1500));
      assert.deepEqual([over, (await lease(p)).number], [false, 1], "it takes nothing while a run is under way");
      letGo();
      await run.done;
      assert.equal((await taking.done).code, 0);
      assert.equal((await lease(p)).number, 2);
    })
  );

  test(
    "taken off its lead while the watchdog's run is under way, that run doesn't lead it again",
    withPair(async (p) => {
      await watch(p.studio);
      let arrived = false;
      let letGo = () => {};
      const held = new Promise<void>((done) => (letGo = done));
      p.db.gate = (r) => {
        if (r.machine !== "studio" || r.collection !== "leads" || arrived) return;
        arrived = true;
        return held;
      };
      const run = p.studio.start("watchdog", "run", "fixture");
      await until("studio's look at the lease", () => arrived);
      const off = await p.studio.a6g("unregister", "fixture");
      assert.equal(off.code, 0, off.out);
      const released = await lease(p);
      assert.equal(released.released, true);
      letGo();
      await run.done;
      assert.deepEqual(await lease(p), released, "it stays as the operator left it");
    })
  );
});

describe("the subscriptions a team runs on, when the lead changes", { timeout: 180_000 }, () => {
  const list = (m: Machine, ...accounts: [name: string, login: string][]): void =>
    write(m.a6gHome, {
      "subscriptions.json": accounts.map(([name, login]) => ({ name, login, email: null, configDir: join(m.root, "logins", name) })),
    });
  const uses = (m: Machine): unknown => {
    const file = join(m.a6gHome, "subscriptions", "use.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8"))["fixture"] : undefined;
  };
  const ask = (use: string[]) => subscriptionsControl("fixture", "cli", { role: null, use });

  test(
    "one with no list takes the old lead's, by login; what was asked before isn't asked again, and what's asked later is",
    withPair(async (p) => {
      list(p.studio, ["work", "account-1"], ["spare", "account-2"], ["third", "account-3"]);
      // The same account under another name, and another account under the same one.
      list(p.mini, ["office", "account-1"], ["spare", "account-9"]);
      await p.store.controls.create(ask(["spare"]));
      await watch(p.studio);
      assert.deepEqual(uses(p.studio), { "*": ["spare"] });
      // The newest choice was made at the old lead's own terminal.
      assert.equal((await p.studio.a6g("subscriptions", "use", "fixture", "work,spare")).code, 0);
      await watch(p.studio);
      assert.match(
        (await p.mini.a6g("status", "fixture")).out,
        /would be without what studio has: the subscription spare \(a6g subscriptions add spare\)/
      );
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      assert.match(taken.out, /Its members run on office here, as on studio\. It ran on spare too, which .* doesn't have/);
      assert.deepEqual(uses(p.mini), { "*": ["office"] });
      await watch(p.mini);
      assert.deepEqual(uses(p.mini), { "*": ["office"] }, p.mini.log());
      await p.store.controls.create(ask(["spare", "office"]));
      await watch(p.mini, p.studio);
      assert.deepEqual(uses(p.mini), { "*": ["spare", "office"] });

      // Back again: studio has a list of its own.
      const back = await p.studio.a6g("start", "fixture", "--take-over");
      assert.match(
        back.out,
        /Its members run on the subscriptions chosen on .* \(work, then spare\), not on mini's \(spare, then office\): a6g subscriptions use fixture/
      );
      await watch(p.studio);
      assert.deepEqual(uses(p.studio), { "*": ["work", "spare"] });
    })
  );

  test(
    "one with none of them runs the team on its own login, and says so; an ask nobody had heard yet is still done",
    withPair(async (p) => {
      list(p.studio, ["work", "account-1"]);
      list(p.mini, ["home", "account-7"]);
      assert.equal((await p.studio.a6g("subscriptions", "use", "fixture", "work")).code, 0);
      await watch(p.studio);
      await p.store.controls.create(ask(["home"]));
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.match(taken.out, /studio ran it on work, which .* doesn't have, so its members run on .*'s own login: a6g subscriptions use fixture <name>/);
      await watch(p.mini);
      assert.deepEqual(uses(p.mini), { "*": ["home"] });
    })
  );
});
