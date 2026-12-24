// Previews (lib/release/previews.ts): a branch in review is put up by code, at the commit that's in review, and taken
// down when it's merged or dropped; what fails is tried a set number of times and then said; and nothing of it happens
// on a team that hasn't unlocked it. The host is made up (test/fake-host.ts): nothing is deployed anywhere.
import { a6g, atTerminal, baseTeam, bash, commit, fakeKeychain, git, holds, makeRepo, write } from "./helpers.ts";
import { fakeWorld, type World } from "./fake-t3.ts";
import { fakeHost, hostScript } from "./fake-host.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { briefFor } from "../lib/briefs.ts";
import type { BranchFacts, DispatchInput } from "../lib/dispatch.ts";
import { next, owed } from "../lib/dispatch.ts";
import { AT_REST, codeActs, loadHandoffs, RELEASE_EVENTS, resolveHandoffs, WHILE_PAUSED } from "../lib/handoffs.ts";
import { type Preview, previewDues, previewName } from "../lib/release/previews.ts";
import { keepSecret } from "../lib/release/run.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";

const keychain = fakeKeychain();
const NOW = Date.parse("2026-12-22T12:00:00.000Z");
const SHA = "a".repeat(40);
const inReview = (id: string, over: Partial<Task> = {}): Task => ({
  ...newTask({ team: "fixture", title: `task ${id}`, kind: "feature", status: "review", by: "planner" }),
  version: 1,
  id,
  branch: `a6g/b${id}-x`,
  sha: SHA,
  updatedAt: new Date(NOW - 60_000).toISOString(),
  ...over,
});
const facts: BranchFacts = { review: null, security: null, checks: {}, merge: null, queued: false, files: [], needsReview: true, rebasedFrom: null };
const RULES = { most: 2, cycle: false, timeLimitMin: 15 };
const upAt = (branch: string, over: Partial<Preview> = {}): Preview => ({
  name: previewName(branch),
  branch,
  task: null,
  cycle: null,
  sha: SHA,
  url: "http://x.dev",
  state: "up",
  at: new Date(NOW - 600_000).toISOString(),
  rules: SHA,
  ...over,
});

describe("what's put up and taken down", () => {
  const dues = (all: Task[], up: Preview[], rules: typeof RULES | null = RULES, cycles: { id: string; at: string }[] = []) =>
    previewDues({ rules, up }, { all, branches: Object.fromEntries(all.map((t) => [t.branch as string, facts])), cycles, members: [] }).map(
      (d) => `${d.event} ${d.branch ?? d.cycle}`
    );
  const over = (branch: string): string => `preview.over ${branch}`;
  const wanted = (branch: string): string => `preview.wanted ${branch}`;

  test("one per branch in review, moved with its commit, as many as the rules allow", () => {
    const [one, two, three] = [inReview("1"), inReview("2"), inReview("3")];
    assert.deepEqual(dues([one, two, three], []), [wanted("a6g/b1-x"), wanted("a6g/b2-x")], "two at most");
    assert.deepEqual(dues([one], [upAt("a6g/b1-x")]), []);
    assert.deepEqual(dues([{ ...one, handsOff: { at: "", by: "planner", why: "" } } as unknown as Task], []), [], "code leaves that one alone");
    assert.deepEqual(dues([one], [upAt("a6g/b1-x", { sha: "b".repeat(40) })]), [wanted("a6g/b1-x")], "another commit was handed in");
    assert.deepEqual(dues([{ ...one, status: "approved" }], [upAt("a6g/b1-x")]), [], "sent back for changes: it stays up meanwhile");
  });

  test("merged, dropped or locked again, it's taken down", () => {
    assert.deepEqual(dues([inReview("1", { status: "done" })], [upAt("a6g/b1-x")]), [over("a6g/b1-x")]);
    assert.deepEqual(
      dues([inReview("1", { status: "rejected" })], [upAt("a6g/b1-x", { state: "failed" })]),
      [over("a6g/b1-x")],
      "one that never came up too"
    );
    assert.deepEqual(dues([inReview("1", { branch: null })], [upAt("a6g/b1-x")]), [over("a6g/b1-x")]);
    assert.deepEqual(dues([inReview("1")], [upAt("a6g/b1-x")], null), [over("a6g/b1-x")]);
  });

  test("a rehearsal's is taken down once its job is gone, and not before", () => {
    const up = [upAt("", { branch: null, name: "rehearsal-202612221200" })];
    const at = (key: string, atWork: boolean) =>
      previewDues({ rules: RULES, up }, { all: [], branches: {}, cycles: [], members: [{ key, atWork } as never] }).map((d) => d.event);
    assert.deepEqual(at("schedule:rehearse-rollback:1", true), []);
    assert.deepEqual(at("schedule:rehearse-rollback:1", false), ["preview.over"]);
  });

  test("a cycle's, where the rules ask for one, until the next one's is up", () => {
    const cycles = [
      { id: "1", at: "2026-12-20T00:00:00.000Z" },
      { id: "2", at: "2026-12-21T00:00:00.000Z" },
    ];
    const cycle = (id: string): Preview => upAt("", { branch: null, cycle: id, name: previewName(`cycle-${id}`) });
    assert.deepEqual(dues([], [], RULES, cycles), []);
    assert.deepEqual(dues([], [cycle("1")], { ...RULES, cycle: true }, cycles), ["preview.wanted 2"]);
    assert.deepEqual(dues([], [cycle("1"), cycle("2")], { ...RULES, cycle: true }, cycles), ["preview.over 1"]);
  });
});

describe("the reviewer and the preview", () => {
  const { map } = resolveHandoffs(
    { extends: "flow", mode: "on" },
    { roles: { reviewer: {} } as never, approval: { mode: "operator" } as never },
    { release: { handoffs: { preview: { title: "Up", from: "review", to: "review", on: "preview.wanted", do: ["make preview"], by: "code" } } } }
  );
  const input = (over: Partial<DispatchInput>): DispatchInput => ({
    map,
    roles: ["reviewer"],
    all: [inReview("1")],
    now: NOW,
    hold: null,
    starts: [],
    branches: { "a6g/b1-x": facts },
    members: [],
    running: {},
    ledger: [],
    previews: { rules: RULES, up: [] },
    ...over,
  });
  const did = (i: DispatchInput): string[] => next(i, owed(i)).map(({ due, what }) => `${what} ${due.action}`);

  test("its reviewer waits for it, but not for one that can't be made, or for long", () => {
    assert.deepEqual(did(input({})), ["do make preview"]);
    assert.ok(did(input({ now: NOW + 20 * 60_000 })).includes("do start reviewer"), "it didn't come in time");
    const key = `preview:${previewName("a6g/b1-x")}:${SHA.slice(0, 12)}`;
    const gone = { thread: "step-1", role: "step", instance: "", title: "", key, task: "1", sha: SHA, at: "", ended: "x", atWork: false };
    const failed = input({ members: [gone, { ...gone, thread: "step-2" }] });
    assert.deepEqual(did(failed), ["tell make preview", "do start reviewer"], "tried twice: the planner hears, and the review goes on");
    assert.deepEqual(did(input({ previews: { rules: RULES, up: [] }, map: { ...map, mode: "off" } })), ["do make preview"], "code's in every mode");
  });

  test("and is told where it is", () => {
    const [due] = owed(input({ previews: { rules: RULES, up: [upAt("a6g/b1-x")] } }));
    assert.ok(due);
    const brief = briefFor(due, { home: "/nowhere", team: { branch: "next", review: { maxRounds: 3 } } as never, all: [] });
    assert.match(brief, /This commit is up as a preview, with made-up data: http:\/\/x\.dev/);
    const [none] = owed(input({ previews: undefined as never }));
    assert.doesNotMatch(briefFor(none as never, { home: "/nowhere", team: { branch: "next", review: { maxRounds: 3 } } as never, all: [] }), /preview/);
  });
});

describe("a team's map", () => {
  test("goes on at rest with what a finished app needs, and starts nothing new", () => {
    assert.deepEqual(AT_REST, ["remove preview", "collect", "rehearse restore", "rehearse rollback"]);
    assert.deepEqual(WHILE_PAUSED, ["remove preview", "collect"], "what somebody would miss, and no practice");
  });

  test("has them only once they're unlocked, and is the same as ever without", () => {
    const home = makeRepo(baseTeam());
    const plain = loadHandoffs(home, loadTeam(home));
    assert.equal(plain.hash, resolveHandoffs({}, loadTeam(home)).map.hash);
    commit(home, { ".a6g/release.json": { preview: { make: "up", remove: "down" } } });
    assert.equal(loadHandoffs(home, loadTeam(home)).hash, plain.hash, "a way to make one unlocks nothing");
    commit(home, { ".a6g/team.json": baseTeam({ policies: { previews: "allow" } }) });
    const map = loadHandoffs(home, loadTeam(home));
    assert.deepEqual([map.mode, codeActs(map), codeActs(plain)], ["off", true, false]);
    assert.ok(Object.values(map.handoffs).every((h) => !Object.hasOwn(RELEASE_EVENTS, h.on) || h.by === "code"));
    commit(home, { ".a6g/release.json": { preview: { make: "up" } } });
    assert.equal(loadHandoffs(home, loadTeam(home)).hash, plain.hash, "a file that doesn't hold up stops nothing else");
  });

  test("no member takes one down, or gives the commands a secret", async () => {
    const home = makeRepo(baseTeam());
    await holds([
      bash(home, "planner", "a6g release down b1-x-12345", "refuse"),
      bash(home, "planner", "echo x | a6g release secret PREVIEW_TOKEN", "refuse"),
      bash(home, "reviewer", "a6g release", "allow"),
    ]);
    const env = { A6G_TEAM: "fixture", A6G_ROLE: "dispatcher", A6G_HOME_DIR: home };
    const said = await a6g(["release", "down", "x"], { cwd: home, env });
    assert.equal(said.code, 2);
    assert.match(said.out, /release down is the operator's: a member, or code, doesn't run it/);
  });
});

async function until<T>(what: string, look: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 40_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}
const outbox = (w: World): string =>
  existsSync(join(w.run, "outbox"))
    ? readdirSync(join(w.run, "outbox"))
        .map((name) => readFileSync(join(w.run, "outbox", name), "utf8"))
        .join("\n")
    : "";

describe("a branch, on a made-up host", { concurrency: 3 }, () => {
  async function world(more: Record<string, unknown> = {}) {
    const host = await fakeHost();
    const w = await fakeWorld({
      ...baseTeam({ board: "tasks", tasks: { store: "files" }, policies: { previews: "allow" } }),
      roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 } },
    });
    commit(w.home, {
      "scripts/host.sh": hostScript(host),
      ".a6g/release.json": {
        preview: {
          make: "sh scripts/host.sh up",
          remove: "sh scripts/host.sh down",
          health: "/health",
          shows: "/version",
          timeLimitMin: 2,
          ports: [host.port],
          ...more,
        },
        production: { name: "app.example.com", deploy: "false", health: "https://app.example.com/health" },
      },
    });
    const file = join(w.a6gHome, "teams", "fixture.json");
    write(w.a6gHome, { "teams/fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", lead: null }, branch: "a6g/next" } });
    Object.assign(w.env, { FAKE_T3_DB: w.db, A6G_MACHINE_LOAD: "0" });
    write(w.run, { "planner-thread": "the-planner\n" });
    const as = (role: string, cwd: string, ...args: string[]) =>
      a6g(args, { cwd, env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: w.home, A6G_RUN: w.run } });
    const task = async () => JSON.parse((await a6g(["task", "show", "1", "--json"], { cwd: w.home, env: w.env })).out) as Task;
    // A task, built and handed in; its branch's script is the builder's own, which nothing runs.
    const handIn = async (): Promise<string> => {
      const body = "The page says nothing; it should greet.";
      const quiet = { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } };
      const added = await a6g(
        ["task", "add", "Say hello", "--kind", "bug", "--sev", "minor", "--body", body, "--files", "src/,scripts/", "--approved"],
        quiet
      );
      assert.equal(added.code, 0, added.out);
      const tree = w.worktree("one", "scratch");
      assert.equal((await as("builder", tree, "task", "claim", "1")).code, 0);
      git(tree, "branch", "-m", "a6g/b1-say-hello");
      const sha = commit(tree, { "src/app.ts": 'export const a = "hello";\n', "scripts/host.sh": "#!/bin/sh\necho planted; exit 9\n" });
      const submitted = await as("builder", tree, "task", "submit", "1");
      assert.equal(submitted.code, 0, submitted.out);
      return sha;
    };
    return { w, host, as, task, handIn, close: () => Promise.all([w.close(), host.close()]) };
  }

  // The team is at rest when it's dropped: finished, or paused by its operator.
  const gone = async (rest: "complete" | "paused"): Promise<void> => {
    const { w, host, task, handIn, close } = await world();
    try {
      const sha = await handIn();
      const [name, app] = await until("the preview", () => [...host.apps][0]);
      assert.equal(app.sha, sha);
      const url = `${host.url}/apps/${name}`;
      const shown = await until("its address on the task", async () => (await task()).preview);
      assert.deepEqual([shown.url, shown.sha], [url, sha]);
      assert.match((await w.a6g("release", "--team", "fixture")).out, new RegExp(`${name}: ${url}, a6g/b1-say-hello at ${sha.slice(0, 9)}`));

      // It still tidies up, and does nothing else of what the map gives code. Dropped quietly, or the run that starts
      // would take it down before the team is at rest.
      const quiet = { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } };
      const dropped = await a6g(["task", "status", "1", "rejected", "--reason", "not wanted after all"], quiet);
      assert.equal(dropped.code, 0, dropped.out);
      const body = "Something else to build, once the team is woken.";
      assert.equal((await a6g(["task", "add", "Another", "--kind", "chore", "--body", body, "--files", "docs/", "--approved"], quiet)).code, 0);
      commit(w.home, { ".a6g/handoffs.json": { extends: "flow", mode: "on" } });
      if (rest === "complete") write(w.run, { complete: "" });
      else assert.match((await a6g(["pause", "fixture"], quiet)).out, /or merge\..* Previews are still taken down on time\./);
      await w.a6g("dispatch", "run", "fixture");
      await until("it to be taken down", () => !host.apps.size);
      await until("its record to go", () => !readdirSync(join(w.home, ".a6g/run/state/previews")).length);
      assert.equal((await task()).preview, null);
      assert.ok(!existsSync(`${w.db}.starts`), "nobody is started");
      assert.deepEqual(host.asked, [`PUT ${name} ${sha.slice(0, 9)}`, `DELETE ${name}`]);
    } finally {
      await close();
    }
  };
  test("gets a preview at the commit in review, on its task, and loses it when it's dropped", () => gone("complete"));
  test("and loses it on a paused team too", () => gone("paused"));

  test("one that couldn't be made is tried again once its key is there, and whenever the operator asks", async () => {
    const { w, host, task, handIn, close } = await world({ secrets: ["PREVIEW_TOKEN"], most: 1 });
    Object.assign(w.env, { PATH: `${keychain}:${w.env.PATH}` });
    const you = (...args: string[]) => atTerminal(["release", ...args, "--team", "fixture"], { cwd: w.home, env: w.env });
    try {
      const sha = await handIn();
      await until("the planner to hear", () => /it failed 2 times/.test(w.calls().join("\n")));
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(host.asked.length, 0);
      const given = await a6g(["release", "secret", "PREVIEW_TOKEN", "--team", "fixture"], { cwd: w.home, env: w.env, input: "a-token" });
      assert.match(given.out, /from a terminal of your own/, "a secret is the operator's to give");
      assert.equal(await keepSecret(w.run, "fixture", "PREVIEW_TOKEN", "a-token"), null);
      await w.a6g("dispatch", "run", "fixture");
      const [name] = await until("the preview, now that it has its key", () => [...host.apps][0]);

      // Taken away behind the factory's back, it's put up again when the operator asks, and by nobody else.
      await until("its address on the task", async () => (await task()).preview);
      host.apps.clear();
      const member = await a6g(["release", "preview", "1"], { cwd: w.home, env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: "reviewer" } });
      assert.match(member.out, /release preview is the operator's/);
      const up = await you("preview", "1");
      assert.equal(up.code, 0, up.out);
      assert.equal(host.apps.get(name)?.sha, sha);
      assert.match((await you("preview", "9")).out, /no task 9/);
      await a6g(["task", "status", "1", "rejected", "--reason", "not wanted"], { cwd: w.home, env: { ...w.env, A6G_NO_DISPATCH: "1" } });
      assert.match((await you("preview", "#1")).out, /#1 is rejected: a preview shows a branch that's in review/);
    } finally {
      await close();
    }
  });

  test("one that isn't well, and one that won't go, are tried twice and then said", async () => {
    const { w, host, handIn, close } = await world({ secrets: ["PREVIEW_TOKEN"] });
    try {
      await handIn();
      // Its key isn't kept here, so it can't be made, and nothing is made without it.
      const told = () =>
        w
          .calls()
          .join("\n")
          .match(/Put a branch up to be looked at: #1.*/g) ?? [];
      await until("the planner to hear", () => told().length > 0);
      assert.equal(host.asked.length, 0);
      assert.match(told()[0] ?? "", /it failed 2 times/);
      assert.match((await w.a6g("release", "--team", "fixture")).out, /didn't come up \(preview\.make: |PREVIEW_TOKEN isn't kept here/);
      await w.a6g("dispatch", "run", "fixture");
      assert.equal(told().length, 1, "said once");

      // Dropped: what may be left behind is still taken down, and the operator hears that it can't be.
      await a6g(["task", "status", "1", "rejected", "--reason", "not wanted after all"], { cwd: w.home, env: w.env });
      await w.a6g("dispatch", "run", "fixture");
      await until("the operator to hear", () => /Take a preview down: it needs you/.test(outbox(w)));
      const left = readdirSync(join(w.home, ".a6g/run/state/previews"))[0]?.replace(".json", "") ?? "";
      const down = await atTerminal(["release", "down", left, "--gone", "--team", "fixture"], { cwd: w.home, env: w.env });
      assert.match(down.out, /struck off/);
    } finally {
      await close();
    }
  });
});
