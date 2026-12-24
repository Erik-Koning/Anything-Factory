// How a team's app stands (lib/release/standing.ts): what's wrong with it is in a6g status and its JSON by name, on a
// paused team too; its lead reports what a page needs; and a team isn't taken off the machine that has something of it
// up. Nothing here for a team that says nothing of releases.
import { baseTeam, commit, write } from "./helpers.ts";
import { fakeWorld } from "./fake-t3.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { type Fault, saveFault } from "../lib/release/faults.ts";
import { type Preview, writePreview } from "../lib/release/previews.ts";
import { type Release, saveRelease } from "../lib/release/record.ts";
import { releasesOf } from "../lib/release/standing.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { actionControl, actionsOf, retiredOf } from "../lib/tasks/controls.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { openTeamStore } from "../lib/tasks/ops.ts";

const NOW = Date.now();
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const [ONE, TWO] = ["1".repeat(40), "2".repeat(40)];

async function world(files: Record<string, unknown> = {}) {
  const w = await fakeWorld(baseTeam({ board: "tasks", tasks: { store: "files" } }));
  commit(w.home, { "src/x.ts": "export {};\n", ...files });
  const file = join(w.a6gHome, "teams", "fixture.json");
  const entry = { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", lead: null }, branch: "a6g/next" } as RegistryEntry;
  write(w.a6gHome, { "teams/fixture.json": entry });
  Object.assign(w.env, { A6G_MACHINE_LOAD: "0", A6G_NO_DISPATCH: "1" });
  const team = loadTeam(w.home, { strict: false });
  const store = await openTeamStore(team, w.run, w.home);
  const release = (id: string, over: Partial<Release>): Release =>
    saveRelease(w.home, team, {
      ...{ id, state: "live", commit: ONE, from: null, at: ago(48), by: "releaser", tasks: [], migrations: [], evidence: [], history: [] },
      ...over,
    } as Release);
  const fault = (id: string, over: Partial<Fault>): Fault =>
    saveFault(w.home, {
      ...{ id, key: `key${id}`, kind: "error", state: "new", title: `fault ${id}`, place: "", body: "", count: 1, first: ago(3), last: ago(1) },
      ...{ release: null, commit: null, task: null },
      ...over,
    } as Fault);
  const preview = (over: Partial<Preview> = {}): void =>
    writePreview(w.home, team, {
      ...{ name: "b1-x-abcde", branch: "a6g/b1-x", task: "1", cycle: null, sha: ONE, url: "http://x.dev", state: "up", at: ago(2), rules: ONE },
      ...over,
    } as Preview);
  const task = (status: Task["status"], title: string) =>
    store.tasks.create(newTask({ team: "fixture", title, kind: "bug", status, by: "release" }) as Task);
  // What's said of the team, by its code.
  const wrong = async (): Promise<string[]> => {
    const { wrong } = JSON.parse((await w.a6g("status", "--json")).out) as { wrong: { team: string | null; what: string; says: string }[] };
    return wrong.filter((one) => one.team && ["release", "faults"].includes(one.what)).map((one) => `${one.what}: ${one.says}`);
  };
  const close = async (): Promise<void> => {
    await store.close();
    await w.close();
  };
  return { w, team, entry, file, store, release, fault, preview, task, wrong, close };
}
const RULES = { ".a6g/release.json": { production: { name: "app.example.com", deploy: "true", health: "https://app.example.com/health" } } };

describe("how a team's app stands", { concurrency: 3 }, () => {
  test("what's wrong with it is said by name, on a paused team too, and goes once it's dealt with", async () => {
    const { w, file, entry, store, release, fault, preview, task, wrong, close } = await world(RULES);
    try {
      release("r1", { state: "live", promotedAt: ago(30), endedAt: ago(5) });
      release("r2", { state: "live", commit: TWO, promotedAt: ago(5) });
      preview();
      assert.deepEqual(await wrong(), [], "it's well");

      release("r2", { state: "failed", commit: TWO, promotedAt: ago(5), why: "the way back failed" });
      preview({ state: "stuck", why: "the host said no" });
      const [one, two] = [await task("triage", "The basket"), await task("done", "The till")];
      fault("f1", { state: "filed", task: one.id, count: 12, title: "No total" });
      fault("f2", { state: "filed", task: two.id });
      fault("f3", { last: ago(30) });
      write(w.home, {
        ".a6g/run/state/release-jobs.json": {
          "reading what came back": { ok: false, said: "exit 7: the feed is gone", at: ago(1), since: ago(9) },
          "filing flags past their day": { ok: false, said: "not a release's", at: ago(1), since: ago(9) },
        },
      });
      write(w.run, { paused: "" });
      const said = [
        "release: release r2 went wrong, and needs you: the way back failed",
        "release: the preview of a6g/b1-x can't be taken down (a6g release down b1-x-abcde): the host said no",
        "release: reading what came back doesn't work: exit 7: the feed is gone",
        `faults: its live app went wrong in the last day in a way not dealt with yet: f1 «No total» (12 times, #${one.id}) (a6g release fault)`,
      ];
      assert.deepEqual(await wrong(), said);
      const words = (await w.a6g("status", "fixture")).out;
      for (const line of said) assert.ok(words.includes(`live app: ${line.replace(/^\w+: /, "")}`), `${line}\n${words}`);
      // What the live app wrote is in no support bundle.
      write(w.root, { out: "" });
      const bundle = await w.a6g("support", "--out", join(w.root, "bundle.json"));
      assert.equal(bundle.code, 0, bundle.out);
      const kept = readFileSync(join(w.root, "bundle.json"), "utf8");
      assert.ok(kept.includes('"faults"') && !/No total|the host said no|the feed is gone/.test(kept), kept.slice(0, 2000));

      // A machine that only builds says what it left itself, and nothing of the team's.
      const owner = { pid: 2 ** 22, started: null };
      write(w.home, { ".a6g/run/state/rehearsals.json": { place: "rehearsal-202601010000", there: true, folder: null, at: ago(4), owner } });
      write(w.a6gHome, { "teams/fixture.json": { ...entry, worker: true } });
      assert.deepEqual(await wrong(), [
        "release: rehearsal-202601010000, with a copy of its live data, is still there from a rehearsal (a6g release down rehearsal-202601010000)",
      ]);
      assert.ok(existsSync(file) && store);
    } finally {
      await close();
    }
  });

  test("its lead reports what a page needs, for a team with a release.json and no other", async () => {
    const { w, entry, store, release, fault, preview, task, close } = await world();
    try {
      const report = () => releasesOf(entry, (id) => store.tasks.get(id));
      release("r1", { state: "live", promotedAt: ago(30), endedAt: ago(5) });
      assert.equal(await report(), null, "nothing says how its app reaches people");
      commit(w.home, RULES);
      release("r2", { state: "rolled-back", commit: TWO, promotedAt: ago(5), endedAt: ago(4), why: "it wasn't well" });
      preview();
      const [one, two] = [await task("approved", "The basket"), await task("rejected", "The till")];
      fault("f1", { state: "filed", task: one.id, count: 12, title: "x".repeat(400) });
      fault("f2", { state: "filed", task: two.id });
      write(w.home, {
        ".a6g/run/state/releases/live.json": { release: "r1", commit: ONE, at: ago(4) },
        ".a6g/run/state/release-jobs.json": { "restoring a backup, for practice": { ok: true, said: "restored in 3 s", at: ago(9), since: ago(9) } },
      });
      const got = await report();
      assert.deepEqual([got?.live?.id, got?.live?.commit, got?.live?.at, got?.live?.how], ["r1", ONE, ago(4), "live"]);
      assert.deepEqual(got?.last, [
        { id: "r2", commit: TWO, at: ago(4), how: "taken back", why: "it wasn't well" },
        { id: "r1", commit: ONE, at: ago(5), how: "was live, until the next one" },
      ]);
      assert.deepEqual(got?.previews, [{ shows: "a6g/b1-x", task: "1", sha: ONE, at: ago(2), state: "up", url: "http://x.dev" }]);
      assert.deepEqual(got?.faults, [{ id: "f1", title: "x".repeat(120), count: 12, last: ago(1), task: one.id }]);
      assert.deepEqual(got?.rehearsals, [{ what: "restore", ok: true, at: ago(9), said: "restored in 3 s" }]);
      assert.equal(await releasesOf({ ...entry, worker: true }, async () => null), null, "the lead's to say");
    } finally {
      await close();
    }
  });

  test("it isn't taken off the machine that has something of it up, unless the operator says to leave it", async () => {
    const { w, file, store, release, preview, close } = await world(RULES);
    try {
      preview();
      release("r1", { state: "watching", promotedAt: ago(1) });
      const env = { branch: "a6g/b2-y", sha: ONE, project: "p", ports: {}, at: ago(1), until: ago(-9), up: true };
      write(w.run, { "envs/abc/env.json": env });
      const left =
        /- release r1 is live, and being watched: wait for how it ends[^]*- the preview of a6g\/b1-x, http:\/\/x\.dev: a6g release down b1-x-abcde\n[^]*- the environment of a6g\/b2-y: a6g env down --branch a6g\/b2-y/;
      const refused = await w.a6g("unregister", "fixture");
      assert.equal(refused.code, 2);
      assert.match(refused.out, /fixture still has what only this machine takes down:/);
      assert.match(refused.out, left);
      assert.ok(existsSync(file), "it's here still");

      // Asked for on the web app, which has the team off from the ask on: it's back there, with why.
      const asked = await store.controls.create(actionControl("fixture", "web:s1", "unregister"));
      assert.equal((await w.a6g("act", "fixture", asked.id)).code, 1);
      const controls = await store.controls.all();
      assert.equal(retiredOf(controls), null, "it's on the web app, since it's on its Mac");
      assert.match(actionsOf(controls)[0]?.said ?? "", /It's still on its Mac, which has what nobody else takes down: release r1/);
      assert.ok(existsSync(file));

      const forced = await w.a6g("unregister", "fixture", "--force");
      assert.equal(forced.code, 0, forced.out);
      assert.match(forced.out, /left as it is, for you to take down:/);
      assert.match(forced.out, left);
      assert.ok(!existsSync(file));
    } finally {
      await close();
    }
  });
});
