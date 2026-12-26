// A machine that's renamed while it runs teams: what they have under its earlier name is still its own.
import { a6g, atTerminal, baseTeam, commit, fakeKeychain, git, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { fakeMongo } from "./fake-mongo.ts";
import { holdsTip, lease, type Machine, type Pair, pair } from "./pair.ts";
import { leadsHere } from "../lib/lead.ts";
import { MACHINE_FILE, saveMachineName } from "../lib/machine.ts";
import { A6G_HOME } from "../lib/paths.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask } from "../lib/tasks/model.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { claimMark, renewClaims } from "../lib/tasks/ops.ts";
import type { UsageDay } from "../lib/tasks/spend.ts";
import * as usage from "../lib/usage.ts";

const registered = (): void => write(A6G_HOME, { "teams/shop.json": {} });
beforeEach(() => {
  writeFileSync(MACHINE_FILE, JSON.stringify({ name: "studio" }));
  registered();
});

describe("a claim made before the machine was renamed", () => {
  const board = baseTeam({ board: "tasks", roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 } } });
  async function claimed() {
    const [home, run, tree] = [makeRepo(board), tmp("a6g-run-"), join(tmp("a6g-tree-"), "b1")];
    git(home, "worktree", "add", "-q", "--detach", tree);
    const env = { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: "builder", A6G_RUN: run };
    const store = fileStore(run, "fixture");
    for (const id of ["1", "2"])
      await store.tasks.createAs(id, newTask({ team: "fixture", title: "a", kind: "feature", status: "approved", by: "planner" }));
    const claim = await a6g(["task", "claim", "1"], { cwd: tree, env });
    assert.equal(claim.code, 0, claim.out);
    assert.equal((await store.tasks.get("1"))?.claim?.machine, "studio");
    saveMachineName("attic");
    return { home, run, tree, env, store };
  }

  test("is renewed by its heartbeats, seen by the stop hook, and handed in", async () => {
    const { run, tree, env, store, home } = await claimed();
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(claimMark(run, tree), old, old);
    assert.equal(await renewClaims(async () => store, run, tree, 45), 1);
    assert.equal(existsSync(claimMark(run, tree)), true, "its mark stays");
    const second = await a6g(["task", "claim", "2"], { cwd: tree, env });
    assert.match(second.out, /this worktree holds task 1 already/);
    const stop = spawnSync(process.execPath, [join(import.meta.dirname, "..", "plugin", "hooks", "stop.ts")], {
      input: JSON.stringify({ session_id: "s-1", cwd: tree, agent_type: "a6g:builder" }),
      env: { ...process.env, ...env, A6G_HOME_DIR: home, CLAUDE_PROJECT_DIR: tree },
      encoding: "utf8",
    });
    assert.equal(stop.status, 2, stop.stderr);
    assert.match(stop.stderr, /a6g task release 1 --blocked/);
    git(tree, "checkout", "-q", "-b", "a6g/b1-a");
    commit(tree, { "src/a.ts": "export const a = 2;\n" });
    const submit = await a6g(["task", "submit", "1"], { cwd: tree, env });
    assert.equal(submit.code, 0, submit.out);
    assert.equal((await store.tasks.get("1"))?.status, "review");
  });

  test("is handed back, and one made from then on has the new name", async () => {
    const { tree, env, store } = await claimed();
    const back = await a6g(["task", "release", "1"], { cwd: tree, env });
    assert.equal(back.code, 0, back.out);
    assert.equal((await a6g(["task", "claim", "2"], { cwd: tree, env })).code, 0);
    assert.equal((await store.tasks.get("2"))?.claim?.machine, "attic");
  });
});

test("a team.json that names the lead by the name it had still means this machine", () => {
  const led = (lead: string) => leadsHere({ name: "shop", tasks: { store: "mongo", database: "a6g", lead } as never });
  saveMachineName("attic");
  assert.deepEqual([led("studio"), led("attic"), led("mini")], [true, true, false]);
});

describe("the lease of a machine that was renamed", { timeout: 300_000 }, () => {
  const withPair = (body: (p: Pair) => Promise<void>) => async (): Promise<void> => {
    const p = await pair();
    try {
      await body(p);
    } finally {
      await p.close();
    }
  };
  const rename = (m: Machine, name: string): void => write(m.a6gHome, { "machine.json": { name, formerly: [m.name] } });
  const watch = async (m: Machine): Promise<void> => {
    const said = await m.a6g("watchdog");
    assert.equal(said.code, 0, said.out);
  };

  test(
    "stays its own: it goes on leading under the new name, and nothing is taken over again",
    withPair(async (p) => {
      await watch(p.studio);
      rename(p.studio, "attic");
      const one = await p.ready("One");
      const merged = await p.studio.a6g("merge", one.branch, "--no-after");
      assert.equal(merged.code, 0, merged.out);
      assert.ok(holdsTip(p, one.tip), merged.out);
      await watch(p.studio);
      assert.deepEqual([(await lease(p)).number, (await lease(p)).machine, p.studio.copy().ready], [1, "attic", true]);
      assert.equal(p.studio.entry().worker, undefined);
      assert.doesNotMatch(p.studio.log(), /stands down/);

      // One that took the lead over, too: a lease that isn't the first is only its own once that's done.
      await watch(p.mini);
      const taken = await p.mini.a6g("start", "fixture", "--take-over");
      assert.equal(taken.code, 0, taken.out);
      rename(p.mini, "cellar");
      await watch(p.mini);
      const { number, machine, from } = await lease(p);
      assert.deepEqual([number, machine, from], [2, "cellar", "attic"]);
      assert.equal(p.mini.copy().ready, true);
      assert.doesNotMatch(p.mini.log(), /stands down|can't take over yet/);
      assert.match((await p.mini.a6g("start", "fixture", "--take-over")).out, /cellar leads fixture already \(lease 2\)/);
      await watch(p.studio);
      assert.match(p.studio.log(), /cellar leads the team now \(lease 2\): this machine stands down/);
    })
  );
});

describe("what a machine counted before it was renamed", () => {
  const day = (machine: string, cost: number, more: Record<string, unknown> = {}): UsageDay =>
    ({
      ...{ team: "shop", day: "2026-11-02", machine, updatedAt: "2026-11-02T10:00:00.000Z" },
      rows: [{ role: "builder", model: "opus", task: "1", requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost, unpriced: 0 }],
      ...more,
    }) as UsageDay;
  const ID = "00000000-0000-4000-8000-000000000001";
  const OTHER = "00000000-0000-4000-8000-000000000002";
  const later = "2026-11-02T12:00:00.000Z";
  const costs = (days: UsageDay[]): string[] => days.map((d) => `${d.machine} ${d.rows[0]?.cost}`).sort();

  for (const kind of ["mongo", "files"] as const) {
    test(`is replaced by the same day under its new name, in ${kind}, and never counted twice`, async () => {
      const client = fakeMongo();
      const run = tmp("a6g-run-");
      const store =
        kind === "mongo" ? storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } }) : fileStore(run, "shop");
      const kept = async (): Promise<string[]> =>
        (kind === "mongo"
          ? (await client.db("a6g").collection("usage").find({}).toArray()).map((doc) => String(doc["machine"]))
          : readdirSync(join(run, "usage-days")).map((name) => name.split(".")[1] ?? "")
        ).sort();
      // Its own from before there were ids; its own with one; and another machine's, under a name this one once had.
      await store.usage.publish([day("studio", 1), day("den", 2, { id: ID }), day("loft", 4, { id: OTHER })]);
      await store.usage.publish([day("attic", 3, { id: ID, formerly: ["studio", "den", "loft"], updatedAt: later })]);
      assert.deepEqual(costs(await store.usage.since("2026-11-01")), ["attic 3", "loft 4"]);
      assert.deepEqual(await kept(), ["attic", "loft"]);

      // Stopped between the two writes: both are there, and only the later one counts, whichever way it was renamed.
      await store.usage.publish([day("den", 2, { id: ID, formerly: ["attic"], updatedAt: "2026-11-02T11:00:00.000Z" })]);
      assert.deepEqual(await kept(), ["attic", "den", "loft"]);
      assert.deepEqual(costs(await store.usage.since("2026-11-01")), ["attic 3", "loft 4"]);
      if (kind === "mongo") assert.deepEqual(costs((await store.usage.of?.(["shop"], "2026-11-01")) ?? []), ["attic 3", "loft 4"]);
    });
  }

  test("is counted once, and the rest of what it publishes with it, where the database user may not take the old day away", async () => {
    const client = fakeMongo();
    const refused = Object.assign(new Error("not authorized"), { code: 13 });
    const team = { name: "shop", tasks: { store: "mongo" as const, database: "a6g", lead: null } };
    const store = storeOver(
      { ...client, db: (name) => ({ collection: (c) => ({ ...client.db(name).collection(c), deleteOne: () => Promise.reject(refused) }) }) },
      team
    );
    await store.usage.publish([day("studio", 1, { id: ID })]);
    const next = { id: ID, formerly: ["studio"], updatedAt: later };
    await store.usage.publish([day("attic", 3, next), day("attic", 5, { ...next, day: "2026-11-03" })]);
    assert.deepEqual(costs(await store.usage.since("2026-11-01")), ["attic 3", "attic 5"]);
  });

  test("goes out with the machine's id and the names it had", () => {
    const run = tmp("a6g-run-");
    write(run, { "usage.json": { version: 2, cursors: {}, days: { "2026-11-02": [] } } });
    saveMachineName("attic");
    const [sent] = usage.toPublish(usage.countedDays(run, "shop", "attic"), {});
    assert.equal(sent?.id, JSON.parse(readFileSync(MACHINE_FILE, "utf8")).id);
    assert.deepEqual([sent?.machine, sent?.formerly], ["attic", ["studio"]]);
  });
});

test("a rename says which teams it touches, and that their work carries on", async () => {
  const keychain = fakeKeychain();
  write(keychain, { "a6g-mongo": Buffer.from("mongodb://db.example.net/").toString("base64url") });
  const renamed = await atTerminal(["connect", "mongo", "--machine", "attic"], { cwd: A6G_HOME });
  assert.equal(renamed.code, 0, renamed.out);
  assert.match(renamed.out, /this machine is attic now, and was studio\. It runs shop, and their work carries on/);
  assert.match(renamed.out, /Give the name studio to no other machine/);
  // The same name again changes nothing, and says nothing of it.
  assert.doesNotMatch((await atTerminal(["connect", "mongo", "--machine", "attic"], { cwd: A6G_HOME })).out, /carries on/);
});
