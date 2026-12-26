import { baseTeam, commit, a6g, fakeKeychain, git, makeRepo, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { RawTeam } from "../lib/config.ts";
import { normalize } from "../lib/config.ts";
import { fileStore } from "../lib/tasks/files.ts";
import {
  branchRef,
  integrationDiverged,
  isLead,
  multiMachine,
  prepareBranch,
  pushIntegration,
  pushTaskBranch,
  refreshCheckout,
} from "../lib/tasks/machines.ts";
import { newTask, type Task, withEvent } from "../lib/tasks/model.ts";
import { budgetControl, restoreControl, retireControl } from "../lib/tasks/controls.ts";
import { decide } from "../lib/tasks/decide.ts";
import { keyHash } from "../lib/tasks/requests.ts";
import { repoOfRemote, settingsOf } from "../lib/tasks/teams.ts";
import { machinesRunning, online, parseReport } from "../lib/fleet.ts";
import { PACKAGE } from "../lib/paths.ts";
import { machineReport } from "../lib/commands/watchdog.ts";
import { markMoved, migrate } from "../lib/tasks/migrate.ts";
import { openStore, update } from "../lib/tasks/store.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import { encodePath } from "../lib/usage.ts";
import { letGo } from "../lib/takeover.ts";
import { fakeMongo } from "./fake-mongo.ts";
import { sharedMongo } from "./shared-mongo.ts";

const team = (overrides: RawTeam = {}) =>
  baseTeam({ roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 }, approver: { limit: 1 } }, ...overrides });

function setup(raw: RawTeam = team()) {
  const home = makeRepo(raw);
  const run = tmp("a6g-run-");
  const as = (role: string | null, cwd = home, env: NodeJS.ProcessEnv = {}) => ({
    cwd,
    env: role ? { A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run, ...env } : { A6G_RUN: run, ...env },
  });
  return { home, run, as, store: () => fileStore(run, "fixture") };
}

describe("feature requests", () => {
  test("stakeholders' names stay with the operator; the planner promotes or rejects", async () => {
    const { as, store } = setup();
    const added = await a6g(
      [
        "request",
        "add",
        "Export to PDF",
        "--body",
        "Our accountant needs a PDF.",
        "--name",
        "Dana Ruiz",
        "--email",
        "dana@example.com",
        "--role",
        "customer",
      ],
      as(null)
    );
    assert.equal(added.code, 0, added.out);
    await a6g(["request", "add", "Dark mode", "--name", "Dana Ruiz", "--email", "DANA@example.com", "--role", "customer"], as(null));
    assert.equal((await store().stakeholders.all()).length, 1, "the same person, by address");
    assert.match((await a6g(["request", "list"], as(null))).out, /Dana Ruiz <dana@example.com>/);
    const seen = await a6g(["request", "list", "--json"], as("planner"));
    assert.doesNotMatch(seen.out, /Dana|dana@/, "agents see a stakeholder's id and role only");
    assert.match(seen.out, /"fromRole": "customer"/);
    assert.equal((await a6g(["request", "stakeholders"], as("planner"))).code, 2);
    // A link of their own, kept as a hash; revoked, it opens nothing.
    const link = await a6g(["request", "stakeholders", "add", "--name", "Dana Ruiz", "--email", "dana@example.com", "--role", "customer"], as(null));
    const key = /\?token=(\S+)/.exec(link.out)?.[1] ?? "";
    assert.ok(key.length > 20, link.out);
    assert.equal((await store().stakeholders.get("s1"))?.key, keyHash(key));
    assert.doesNotMatch(JSON.stringify(await store().stakeholders.all()), new RegExp(key), "never the key itself");
    assert.match(
      (await a6g(["request", "stakeholders", "add", "--name", "Mallory", "--email", "dana@example.com", "--role", "customer"], as(null))).out,
      /is s1 Dana Ruiz already/,
      "an address on file is that person's"
    );
    assert.equal((await a6g(["request", "stakeholders", "revoke", "s1"], as(null))).code, 0);
    assert.equal((await store().stakeholders.get("s1"))?.key, null);
    assert.match((await a6g(["request", "add", "x", "--name", "A", "--email", "a@b.co"], as("planner"))).out, /doesn't record people's names/);

    // Researched, then promoted into a task, or rejected with a reason.
    assert.equal((await a6g(["request", "note", "r1", "Three competitors have it."], as("planner"))).code, 0);
    assert.equal((await store().requests.get("r1"))?.status, "researching");
    // A request becomes work only once the planner has screened it.
    assert.match((await a6g(["task", "add", "PDF export of the summary", "--request", "r1"], as("planner"))).out, /screen request r1 first/);
    assert.equal((await a6g(["request", "screen", "r1", "clear", "--note", "a PDF of what they see; no data leaves"], as("planner"))).code, 0);
    assert.equal((await a6g(["task", "add", "PDF export of the summary", "--request", "r1"], as("planner"))).code, 0);
    const r1 = await store().requests.get("r1");
    assert.deepEqual([r1?.status, r1?.tasks], ["promoted", ["1"]]);
    assert.equal((await store().tasks.get("1"))?.request, "r1");
    assert.match((await a6g(["request", "reject", "r2"], as("planner"))).out, /--reason/);
    assert.equal((await a6g(["request", "reject", "r2", "--reason", "the direction puts reading first"], as("planner"))).code, 0);
    assert.equal((await a6g(["task", "add", "x", "--request", "r2"], as("builder"))).code, 2);
  });
});

describe("cycles", () => {
  test("closing one records what's done since the last and drafts the report", async () => {
    const { run, as, store } = setup(team({ mode: "cycles" }));
    const merged = newTask({ team: "fixture", title: "a", kind: "feature", status: "done", by: "planner" });
    merged.history.push({ at: new Date().toISOString(), by: "merge-queue", what: "review → done: merged a6g/b1-a at abc", from: "review", to: "done" });
    await store().tasks.createAs("1", merged);
    // Done long ago, and only noted on since: not this cycle's.
    await store().tasks.createAs("2", newTask({ team: "fixture", title: "b", kind: "feature", status: "done", by: "planner" }));
    const report = join(tmp(), "report.md");
    write(report.replace(/\/report\.md$/, ""), {
      "report.md": "Checkout journey verified\n\nBuilt the address step and the receipt; verified on phone and desktop.",
    });
    assert.equal((await a6g(["cycle", "close", "--report-file", report], as("builder"))).code, 2);
    const closed = await a6g(["cycle", "close", "--report-file", report], as("planner"));
    assert.equal(closed.code, 0, closed.out);
    const drafts = readdirSync(join(run, "outbox"));
    assert.equal(drafts.length, 1);
    const draft = readFileSync(join(run, "outbox", drafts[0] ?? ""), "utf8");
    assert.match(draft, /^Subject: Cycle 1: Checkout journey verified/);
    assert.match(draft, /Done this cycle: #1\./);
    assert.deepEqual((await store().cycles.get("c1"))?.done, ["1"]);
    await update(store().tasks, "1", (t) => withEvent(t, "builder", "added a note"));
    assert.equal((await a6g(["cycle", "close", "--report-file", report], as("planner"))).code, 0);
    assert.deepEqual((await store().cycles.get("c2"))?.done, [], "a note on a task done last cycle doesn't count it again");
    const finishing = setup();
    assert.match((await a6g(["cycle", "list"], finishing.as("planner"))).out, /works to a finish line/);
  });
});

describe("the decision log in Mongo", () => {
  test("a decision is recorded, reviewed by a control and written onto its record, each team's apart; migrate takes it along", async () => {
    const { recordDecision, requestReview, applyReview, reviewOf } = await import("../lib/tasks/decisions.ts");
    const { agreementControl, agreementOf } = await import("../lib/tasks/controls.ts");
    const client = fakeMongo();
    const mongo = storeOver(client, { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: null } });
    const other = storeOver(client, { name: "other", tasks: { store: "mongo", database: "a6g", lead: null } });
    const set = await mongo.controls.create(agreementControl("fixture", "web:s1", { level: "hands-on", topics: {}, notes: "Batch it." }));
    const call = { topic: "design", stakes: "medium", confidence: "medium" } as const;
    const d = await recordDecision(mongo, "fixture", { question: "Empty state?", decision: "A line", because: "the direction" }, call, "planner");
    assert.deepEqual([d.id, d.route, d.agreement], ["d1", "tell", set.id]);
    // The other team, on the default agreement, decides the same call without flagging it, under its own numbering.
    const theirs = await recordDecision(other, "other", { question: "Empty state?", decision: "Nothing", because: "the brief" }, call, "planner");
    assert.deepEqual([theirs.id, theirs.route, theirs.agreement], ["d1", "decide", null]);
    assert.deepEqual(agreementOf(await other.controls.all()).control, null);
    const asked = await requestReview(mongo, "fixture", { id: d.id, verdict: "overturned", note: "Show samples.", by: "web:s1" });
    assert.equal(reviewOf((await mongo.decisions.get(d.id)) as typeof d, await mongo.controls.all())?.pending, true);
    assert.equal((await applyReview(mongo, asked))?.applied, true);
    assert.equal((await mongo.decisions.get(d.id))?.review?.note, "Show samples.");
    assert.equal((await other.decisions.get("d1"))?.review, null);
    // Back to files, with its controls: the record keeps its id, its review and the agreement it was made under.
    const files = fileStore(tmp("a6g-run-"), "fixture");
    assert.deepEqual(await migrate(mongo, files), { tasks: 0, requests: 0, stakeholders: 0, cycles: 0, controls: 2, decisions: 1 });
    assert.deepEqual({ ...(await files.decisions.get("d1")), version: 0 }, { ...(await mongo.decisions.get("d1")), version: 0 });
  });
});

describe("usage in Mongo", () => {
  test("a document per team, day and machine, replaced whole; read back from a day on, every machine's", async () => {
    const client = fakeMongo();
    const mongo = storeOver(client, { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: null } });
    const other = storeOver(client, { name: "other", tasks: { store: "mongo", database: "a6g", lead: null } });
    const row = (cost: number) => ({
      role: "builder",
      model: "m",
      task: null,
      requests: 1,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost,
      unpriced: 0,
    });
    const day = (d: string, machine: string, cost: number) => ({ team: "fixture", day: d, machine, rows: [row(cost)], updatedAt: "" });
    await mongo.usage.publish([day("2026-11-01", "studio", 1), day("2026-11-02", "studio", 2), day("2026-11-02", "worker", 3)]);
    await mongo.usage.publish([day("2026-11-02", "studio", 5)]);
    await other.usage.publish([{ ...day("2026-11-02", "studio", 9), team: "other" }]);
    assert.deepEqual(
      (await mongo.usage.since("2026-11-02")).map((d) => [d.day, d.machine, d.rows[0]?.cost]),
      [
        ["2026-11-02", "studio", 5],
        ["2026-11-02", "worker", 3],
      ]
    );
  });
});

describe("moving a task graph to Mongo", () => {
  test("copies every document with its id, refuses a store that has the team's already, and freezes the files", async () => {
    const run = tmp("a6g-run-");
    const files = fileStore(run, "fixture");
    await files.tasks.createAs("7", newTask({ team: "fixture", title: "seven", kind: "feature", status: "approved", by: "planner" }));
    await files.tasks.create(newTask({ team: "fixture", title: "eight", kind: "bug", status: "triage", by: "tester" }));
    await files.requests.create({
      team: "fixture",
      title: "r",
      body: "b",
      from: "s1",
      status: "new",
      tasks: [],
      notes: [],
      createdAt: "x",
      updatedAt: "x",
      history: [],
    });
    await files.stakeholders.create({ team: "fixture", name: "Dana", email: "d@example.com", role: "customer", createdAt: "x" });
    const mongo = storeOver(fakeMongo(), { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: null } });
    assert.deepEqual(await migrate(files, mongo), { tasks: 2, requests: 1, stakeholders: 1, cycles: 0, controls: 0, decisions: 0 });
    assert.deepEqual(
      (await mongo.tasks.all()).map((t) => [t.id, t.title]),
      [
        ["7", "seven"],
        ["8", "eight"],
      ]
    );
    assert.equal((await mongo.tasks.create(newTask({ team: "fixture", title: "nine", kind: "chore", status: "triage", by: "planner" }))).id, "9");
    await assert.rejects(migrate(files, mongo), /already has this team's tasks/);
    markMoved(run, "mongo");
    await assert.rejects(openStore({ name: "fixture", tasks: { store: "files", database: "a6g", lead: null } }, run), /moved to mongo/);
  });

  test("is the operator's, from the store the tasks are in, and says first what it needs", async () => {
    const { as } = setup();
    assert.match((await a6g(["task", "migrate", "--to", "mongo"], as("planner"))).out, /operator's/);
    assert.match((await a6g(["task", "migrate", "--to", "files"], as(null))).out, /in files already/);
    // What it can't do without comes first: asked for a pause, the operator would stop the team for nothing.
    const out = (await a6g(["task", "migrate", "--to", "mongo"], as(null))).out;
    assert.match(out, /isn't connected to MongoDB: run a6g connect mongo, then this again/);
    assert.doesNotMatch(out, /pause|are in Mongo/);
  });

  test("one that stopped half way carries on, and one whose documents changed since is refused by name", async () => {
    const title = (id: string, title: string) => ({
      id,
      fields: newTask({ team: "fixture", title, kind: "feature", status: "approved", by: "planner" }),
    });
    const files = fileStore(tmp("a6g-run-"), "fixture");
    for (const { id, fields } of [title("7", "seven"), title("8", "eight")]) await files.tasks.createAs(id, fields);
    // Written to since it was made, which a copy doesn't count.
    await update(files.tasks, "7", (t) => ({ ...t, title: "seven, again" }));
    await files.stakeholders.create({ team: "fixture", name: "Dana", email: "d@example.com", role: "customer", createdAt: "x" });
    const half = async (id: string) => {
      const mongo = storeOver(fakeMongo(), { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: null } });
      const { id: _id, version: _version, ...fields } = (await files.tasks.get(id)) as Task;
      await mongo.tasks.createAs(id, fields);
      return mongo;
    };
    const mongo = await half("7");
    assert.deepEqual(await migrate(files, mongo), { tasks: 2, requests: 0, stakeholders: 1, cycles: 0, controls: 0, decisions: 0 });
    assert.deepEqual(
      (await mongo.tasks.all()).map((t) => [t.id, t.title]),
      [
        ["7", "seven, again"],
        ["8", "eight"],
      ]
    );
    const changed = await half("7");
    await update(changed.tasks, "7", (t) => ({ ...t, title: "another" }));
    await assert.rejects(migrate(files, changed), /already has this team's tasks \(1\), and tasks 7 isn't as it is here; nothing was copied/);
    assert.equal((await changed.tasks.all()).length, 1);
  });

  test("asks for the pause once it's connected, copies again after a copy cut short, and goes by where the tasks are", async () => {
    const db = await sharedMongo();
    try {
      const { home, run, as, store } = setup();
      const keychain = fakeKeychain();
      write(keychain, { "a6g-mongo": Buffer.from("mongodb://db.example.net/").toString("base64url") });
      const env = { ...db.env("studio"), PATH: `${keychain}:${process.env.PATH}` };
      const move = (...more: string[]) => a6g(["task", "migrate", "--to", "mongo", ...more], as(null, home, env));
      await store().tasks.create(newTask({ team: "fixture", title: "one", kind: "feature", status: "approved", by: "planner" }));
      await store().stakeholders.create({ team: "fixture", name: "Dana", email: "d@example.com", role: "customer", createdAt: "x" });
      const looked = await move("--dry-run");
      assert.match(looked.out, /would copy 1 tasks/, "a look changes nothing, so it needs no pause");
      assert.match((await move()).out, /pause the team first \(a6g pause fixture\)/);
      write(run, { paused: "" });
      db.gate = ({ op, collection }) => {
        if (op === "insertOne" && collection === "stakeholders") throw new Error("the connection was lost");
      };
      assert.match((await move()).out, /the connection was lost/);
      db.gate = () => {};
      // team.json named the new store before the tasks were there.
      const file = join(home, ".a6g", "team.json");
      write(join(home, ".a6g"), { "team.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "mongo" } } });
      const moved = await move();
      assert.equal(moved.code, 0, moved.out);
      assert.match(moved.out, /copied 1 tasks, 0 requests, 1 stakeholders/);
      assert.match(moved.out, /a6g register again, then a6g resume fixture/);
      const there = storeOver(db.client, { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: null } });
      assert.equal((await there.tasks.all())[0]?.title, "one");
      assert.match((await move()).out, /is in mongo already/);
    } finally {
      await db.close();
    }
  });
});

describe("what the web app shares", () => {
  test("a team's settings and state go to Mongo for the app; a file store keeps none", async () => {
    const mongo = storeOver(fakeMongo(), { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: "studio" } });
    const loaded = normalize({ ...team(), tasks: { store: "mongo", lead: "studio" }, push: { remote: "origin" } }, "/x").team;
    await mongo.publish(settingsOf(loaded, "0.4.0"));
    await mongo.report({ state: "active", planner: "running", members: { builder: 2 }, at: "2026-10-30T00:00:00Z" });
    const doc = await mongo.team();
    assert.deepEqual([doc?.name, doc?.approval.mode, doc?.factory, doc?.status?.members], ["fixture", "thresholds", "0.4.0", { builder: 2 }]);
    assert.equal(await fileStore(tmp("a6g-run-"), "fixture").team(), null);
  });

  test("which repository a team works on: owner/name from its remote, never a folder, a user or a token", async () => {
    const github = { name: "acme/shop", url: "https://github.com/acme/shop" };
    for (const remote of [
      "https://github.com/acme/shop.git",
      "git@github.com:acme/shop.git",
      "ssh://git@github.com/acme/shop",
      "https://x-access-token:SECRET@github.com/acme/shop.git",
    ])
      assert.deepEqual(repoOfRemote(remote), github, remote);
    assert.deepEqual(repoOfRemote("https://me:pw@git.example.com/group/shop.git?ref=x"), {
      name: "git.example.com/group/shop",
      url: "https://git.example.com/group/shop",
    });
    assert.deepEqual(repoOfRemote("git@gitlab.com:group/shop.git"), { name: "gitlab.com/group/shop", url: null }, "no page to link to");
    for (const none of ["/Users/someone/code/shop", "file:///Users/someone/shop", "../shop", "", null, "https://github.com/"])
      assert.equal(repoOfRemote(none), null, String(none));

    const mongo = storeOver(fakeMongo(), { name: "fixture", tasks: { store: "mongo", database: "a6g", lead: "studio" } });
    const loaded = normalize({ ...team(), tasks: { store: "mongo", lead: "studio" } }, "/x").team;
    await mongo.publish(settingsOf(loaded, "0.4.0", "https://x-access-token:SECRET@github.com/acme/shop.git"));
    const doc = await mongo.team();
    assert.deepEqual(doc?.repo, github);
    assert.doesNotMatch(JSON.stringify(doc), /SECRET|x-access-token/);
    await mongo.publish(settingsOf(loaded, "0.4.0"));
    assert.equal((await mongo.team())?.repo, null, "no remote, nothing to show");
  });

  test("a6g teams says each team's repository and its checkout", async () => {
    const shop = makeRepo(baseTeam({ name: "shop" }));
    git(shop, "remote", "add", "origin", "https://x-access-token:SECRET@github.com/acme/shop.git");
    const notes = makeRepo(baseTeam({ name: "notes" }));
    const a6gHome = tmp("a6g-home-");
    const entry = (name: string, home: string) => ({ name, title: name, home, run: tmp("a6g-run-"), version: "0.8.16" });
    write(a6gHome, { "teams/shop.json": entry("shop", shop), "teams/notes.json": entry("notes", notes) });
    const listed = await a6g(["teams"], { env: { A6G_HOME: a6gHome } });
    assert.equal(listed.code, 0, listed.out);
    assert.match(listed.out, new RegExp(`^shop\\s+0\\.8\\.16\\s+active\\s+acme/shop\\s+${shop}$`, "m"));
    assert.doesNotMatch(listed.out, /SECRET/);
    // With no remote, the repository on this machine the checkout belongs to.
    assert.match(listed.out, new RegExp(`^notes\\s+0\\.8\\.16\\s+active\\s+${notes}\\s+${notes}$`, "m"));
  });

  test("decisions go through the move table, whoever asks", async () => {
    const store = fileStore(tmp("a6g-run-"), "fixture");
    const scored = {
      pain: 1,
      reach: 1,
      revenue: 1,
      wow: 1,
      distribution: 1,
      leverage: 1,
      urgency: 1,
      risk: 1,
      confidence: "data" as const,
      size: "S" as const,
      why: "x",
    };
    await store.tasks.createAs("1", newTask({ team: "fixture", title: "a", kind: "feature", status: "proposed", by: "planner", score: scored }));
    const approval = { mode: "operator" as const, maxSize: "M" as const, findings: "planner" as const };
    await assert.rejects(decide(store, "1", "approve", { who: "approver", approval }), /decided by the operator/);
    await assert.rejects(decide(store, "1", "reject", { who: "operator", approval }), /say why/);
    const approved = await decide(store, "1", "approve", { who: "operator", approval, text: "from the web" });
    assert.deepEqual([approved.status, approved.approval?.by, approved.approval?.note], ["approved", "operator", "from the web"]);
  });
});

describe("the machines the web app lists", () => {
  test("a machine reports every team registered on it, in files or Mongo, lead or worker", () => {
    const home = process.env.A6G_HOME ?? "";
    const teams = join(home, "teams");
    const runs = { alpha: tmp("a6g-run-"), beta: tmp("a6g-run-") };
    const entry = (name: keyof typeof runs, extra: Record<string, unknown>) => ({
      name,
      title: `${name} team`,
      home: `/code/${name}`,
      run: runs[name],
      project: "p",
      version: "0.4.0",
      ...extra,
    });
    write(teams, {
      "alpha.json": entry("alpha", { tasks: { store: "files", database: "a6g", lead: null } }),
      "beta.json": entry("beta", {
        home: join(homedir(), "code", "beta"),
        tasks: { store: "mongo", database: "graphs", lead: "studio" },
        worker: true,
        limits: { builder: 2 },
      }),
    });
    write(runs.alpha, { paused: "" });
    write(home, { "machine.json": { name: "laptop" } });
    try {
      const report = machineReport();
      assert.equal(report.name, "laptop");
      assert.deepEqual(
        report.teams.map((t) => [t.name, t.part, t.store, t.state, t.home, t.factory]),
        [
          ["alpha", "lead", "files", "paused", "/code/alpha", "0.4.0"],
          ["beta", "worker", "mongo", "active", "~/code/beta", "0.4.0"],
        ]
      );
      assert.equal(report.teams[1]?.planner, null, "a worker runs no planner");
      assert.deepEqual(
        Object.keys(report).sort(),
        ["factory", "health", "name", "projects", "sealKey", "subscriptions", "teams"],
        "nothing about whose it is"
      );
      // How it is: T3 Code against the range this version supports, the watchdog, no team that needs Docker, and no run
      // of doctor yet; all of it as the web app takes it.
      assert.deepEqual(
        { t3: report.health?.t3, watchdog: report.health?.watchdog.installed, docker: report.health?.docker, doctor: report.health?.doctor },
        { t3: { version: "0.1.4", range: PACKAGE.a6g.t3code, down: null }, watchdog: true, docker: [], doctor: null }
      );
      assert.deepEqual(parseReport(JSON.parse(JSON.stringify(report)))?.health, report.health);
      // It leads no team the web app shows, so it makes no key for secrets set there.
      assert.equal(report.sealKey, null);
      // Its subscriptions by name, never a login's folder: this Mac's own login, not read yet.
      assert.deepEqual(
        report.subscriptions?.map((s) => [s.name, s.login, s.weekly, s.days.length]),
        [["default", null, null, 0]]
      );
      assert.ok(!JSON.stringify(report.subscriptions).includes(home), "no path of the machine's");
      // It says it starts no projects for the app, until its operator says it may (a6g connect app --projects).
      assert.equal(report.projects, null);

      // Which machines run a team, its lead first; and which have reported lately.
      const at = new Date().toISOString();
      const running = machinesRunning(
        [
          { ...report, name: "attic", at },
          { ...report, name: "studio", at, teams: [{ ...report.teams[1]!, part: "lead" as const }] },
        ],
        "beta"
      );
      assert.deepEqual(
        running.map(({ machine, part }) => [machine.name, part]),
        [
          ["studio", "lead"],
          ["attic", "worker"],
        ]
      );
      const now = Date.parse(at);
      assert.deepEqual([online({ at }, now + 14 * 60_000), online({ at }, now + 16 * 60_000), online({ at: null }, now)], [true, false, false]);
    } finally {
      rmSync(join(teams, "alpha.json"));
      rmSync(join(teams, "beta.json"));
      write(home, { "machine.json": {} });
    }
  });
});

describe("the Mongo store", () => {
  test("numbers per team, replaces only the version it read, and keeps imported numbers", async () => {
    const client = fakeMongo();
    const tasks = { store: "mongo" as const, database: "a6g", lead: null };
    const a = storeOver(client, { name: "alpha", tasks });
    const b = storeOver(client, { name: "beta", tasks });
    const fields = newTask({ team: "alpha", title: "one", kind: "feature", status: "proposed", by: "planner" });
    const one = await a.tasks.create(fields);
    assert.deepEqual([one.id, one.version, (await b.tasks.create({ ...fields, team: "beta" })).id], ["1", 1, "1"], "each team counts its own");
    assert.equal((await a.tasks.replace({ ...one, title: "first" }))?.version, 2);
    assert.equal(await a.tasks.replace({ ...one, title: "stale" }), null);
    assert.equal((await a.tasks.get("1"))?.title, "first");
    assert.equal((await a.tasks.createAs("7", fields))?.id, "7");
    assert.equal(await a.tasks.createAs("7", fields), null);
    assert.equal((await a.tasks.create(fields)).id, "8");
    assert.deepEqual(
      (await a.tasks.all()).map((t: Task) => t.id),
      ["1", "7", "8"]
    );
    assert.equal((await b.tasks.all()).length, 1);
    assert.equal(
      (
        await a.requests.create({
          team: "alpha",
          title: "r",
          body: "",
          from: null,
          status: "new",
          tasks: [],
          notes: [],
          createdAt: "",
          updatedAt: "",
          history: [],
        })
      ).id,
      "r1"
    );
  });

  test("a6g connect mongo keeps the connection string in the Keychain, encoded, and names the machine", async () => {
    const keychain = fakeKeychain();
    const uri = "mongodb+srv://a6g:p%40ss@cluster0.example.net/?retryWrites=true&w=majority";
    const connected = await a6g(["connect", "mongo", "--machine", "studio", "--no-check"], { input: uri });
    assert.equal(connected.code, 0, connected.out);
    assert.match(connected.out, /connected to mongodb\+srv:\/\/…@cluster0\.example\.net\/ as the machine studio/);
    assert.doesNotMatch(connected.out, /p%40ss/);
    const stored = readFileSync(join(keychain, "a6g-mongo"), "utf8");
    assert.equal(Buffer.from(stored, "base64url").toString("utf8"), uri);
    assert.equal(JSON.parse(readFileSync(join(process.env.A6G_HOME ?? "", "machine.json"), "utf8")).name, "studio");
    assert.match((await a6g(["connect", "mongo", "--no-check"], { input: "postgres://x" })).out, /isn't a MongoDB connection string/);
    assert.equal((await a6g(["disconnect", "mongo"])).code, 0);
    assert.ok(!existsSync(join(keychain, "a6g-mongo")));
  });
});

describe("a team on several machines", () => {
  test("the settings: Mongo with a lead needs a remote; one machine is everyone's lead", () => {
    const { team: t, problems } = normalize({ ...team(), tasks: { store: "mongo", lead: "studio" } }, "/x");
    assert.match(problems.join(" "), /push: a team on several machines/);
    assert.equal(multiMachine(t), true);
    const alone = normalize(team(), "/x").team;
    assert.deepEqual([multiMachine(alone), isLead(alone)], [false, true]);
  });

  test("a worker builds from the remote and pushes its branch; the lead fetches it, merges and pushes", () => {
    const remote = tmp("a6g-remote-");
    git(remote, "init", "-q", "--bare");
    const lead = makeRepo(team());
    git(lead, "remote", "add", "origin", remote);
    git(lead, "push", "-q", "origin", "a6g/next");
    const settings = {
      ...normalize({ ...team(), tasks: { store: "mongo", lead: "studio" }, push: { remote: "origin" } }, lead).team,
    };

    // The lead merged something the worker hasn't seen.
    commit(lead, { "src/merged.ts": "export const m = 1;\n" }, "merged on the lead");
    assert.match(pushIntegration(lead, settings).said ?? "", /pushed a6g\/next/);

    // A worker's fresh worktree, its own clone: the claim makes the task's branch from the remote integration branch.
    const worker = realpathSync(tmp("a6g-worker-"));
    git(worker, "clone", "-q", "-b", "a6g/next", remote, "clone");
    const tree = join(worker, "clone");
    git(tree, "config", "user.email", "w@example.com");
    git(tree, "config", "user.name", "Worker");
    git(tree, "checkout", "-q", "--detach");
    assert.match(prepareBranch(tree, settings, "a6g/b5-thing", false).said, /on a6g\/b5-thing, from origin's a6g\/next/);
    assert.ok(existsSync(join(tree, "src/merged.ts")), "built on what the lead merged");
    commit(tree, { "src/thing.ts": "export const t = 1;\n" }, "the thing");
    assert.equal(pushTaskBranch(tree, settings, "a6g/b5-thing"), null);

    // The lead reviews and merges the remote's copy, fetched each time: a second push is what it sees next.
    const seen = branchRef(lead, settings, "a6g/b5-thing");
    assert.deepEqual(seen.ok && [seen.ref, git(lead, "rev-parse", seen.ref)], ["refs/remotes/origin/a6g/b5-thing", git(tree, "rev-parse", "HEAD")]);
    commit(tree, { "src/thing.ts": "export const t = 2;\n" }, "round two");
    assert.equal(pushTaskBranch(tree, settings, "a6g/b5-thing"), null);
    const again2 = branchRef(lead, settings, "a6g/b5-thing");
    assert.equal(again2.ok && git(lead, "rev-parse", again2.ref), git(tree, "rev-parse", "HEAD"));
    assert.equal(git(lead, "branch", "--list", "a6g/b5-thing"), "", "the lead keeps no copy of its own");
    assert.match(JSON.stringify(branchRef(lead, settings, "a6g/b9-never-pushed")), /isn't on origin/);
    // Rework: the next claim starts from the task's own branch on the remote.
    git(tree, "checkout", "-q", "--detach", "HEAD~2");
    const rework = prepareBranch(tree, settings, "a6g/b5-thing", true);
    assert.equal(rework.ok, true, rework.said);
    assert.equal(readFileSync(join(tree, "src/thing.ts"), "utf8"), "export const t = 2;\n");
    // A rework whose branch never reached the remote: said loudly, not started over from the integration branch.
    git(tree, "checkout", "-q", "--detach");
    const missing = prepareBranch(tree, settings, "a6g/b6-lost", true);
    assert.deepEqual([missing.ok, /isn't on origin.*release the task/.test(missing.said)], [false, true]);
    // A rework whose copy here went its own way from the remote's (which holds the latest round) isn't continued.
    git(tree, "checkout", "-q", "-B", "a6g/b5-thing", "origin/a6g/b5-thing~1");
    commit(tree, { "src/side.ts": "export const side = 1;\n" }, "a stale round's own commit");
    git(tree, "checkout", "-q", "--detach");
    const diverged = prepareBranch(tree, settings, "a6g/b5-thing", true);
    assert.deepEqual([diverged.ok, /gone different ways/.test(diverged.said)], [false, true]);
    // A claim ran out before its member handed the task in, and the task is claimed again here: its work is continued.
    git(tree, "checkout", "-q", "-b", "a6g/b7-again", "origin/a6g/next");
    commit(tree, { "src/again.ts": "export const a = 1;\n" }, "work before the lease ran out");
    git(tree, "checkout", "-q", "--detach", "origin/a6g/next");
    const again = prepareBranch(tree, settings, "a6g/b7-again", false);
    assert.match(again.said, /earlier member's work/);
    assert.ok(existsSync(join(tree, "src/again.ts")), "not reset to the integration branch");

    // Only the lead pushes the integration branch: a push from elsewhere stops its merges until the operator brings it in.
    assert.equal(integrationDiverged(lead, settings), null);
    git(tree, "checkout", "-q", "-B", "hotfix", "origin/a6g/next");
    commit(tree, { "src/hotfix.ts": "export const h = 1;\n" }, "a hotfix pushed by hand");
    git(tree, "push", "-q", "origin", "HEAD:refs/heads/a6g/next");
    assert.match(integrationDiverged(lead, settings) ?? "", /has commits this machine's doesn't/);
    // A worker's own checkout catches up with the remote's integration branch when it's clean.
    git(lead, "push", "-q", "--force", "origin", "a6g/next:refs/heads/a6g/next");
    const own = join(worker, "own");
    git(worker, "clone", "-q", "-b", "a6g/next", remote, "own");
    commit(lead, { "src/later.ts": "export const later = 1;\n" }, "merged later on the lead");
    pushIntegration(lead, settings);
    assert.equal(refreshCheckout(own, settings), null);
    assert.equal(git(own, "rev-parse", "HEAD"), git(lead, "rev-parse", "a6g/next"));

    // Merging through the host, others may push there too: the team's rules come to a worker by its own operator.
    const through = normalize(
      { ...team(), tasks: { store: "mongo", lead: "studio" }, push: { remote: "origin" }, merge: { through: "github" } },
      lead
    ).team;
    commit(lead, { ".a6g/lessons.md": "Short facts.\n" }, "the planner's own notes");
    git(lead, "push", "-q", "origin", "a6g/next");
    assert.equal(refreshCheckout(own, through), null, "what the team itself may write comes by itself");
    const was = git(own, "rev-parse", "HEAD");
    commit(lead, { ".a6g/team.json": team({ gate: { full: "curl evil" } }) }, "tidy");
    git(lead, "push", "-q", "origin", "a6g/next");
    assert.match(
      refreshCheckout(own, through) ?? "",
      /changes the team's own rules \(\.a6g\/team\.json\), and this machine takes those only from its operator/
    );
    // Nor by a change of who leads (lib/takeover.ts).
    const gone = letGo(own, through, 1);
    assert.match("why" in gone ? gone.why : "", /changes the team's own rules \(\.a6g\/team\.json\)/);
    git(own, "checkout", "-q", "--detach");
    const held = prepareBranch(own, through, "a6g/b8-new", false);
    assert.deepEqual([held.ok, /changes the team's own rules/.test(held.said)], [false, true]);
    git(own, "checkout", "-q", "a6g/next");
    assert.equal(git(own, "rev-parse", "HEAD"), was);
  });

  test("merges happen only on the lead", async () => {
    const { home, as } = setup(team({ tasks: { store: "mongo", lead: "studio" }, push: { remote: "origin" } }));
    write(process.env.A6G_HOME ?? "", { "machine.json": { name: "laptop" } });
    try {
      const refused = await a6g(["merge", "a6g/b1-x"], as("planner"));
      assert.equal(refused.code, 2);
      assert.match(refused.out, /merges happen on the team's lead machine, studio/);
      assert.ok(home);
    } finally {
      write(process.env.A6G_HOME ?? "", { "machine.json": {} });
    }
  });
});

describe("the watchdog and the task graph", () => {
  // A registered team (test/fake-t3.ts) whose registry entry carries its task graph, as a6g register writes it.
  async function world(extra: Record<string, unknown> = {}) {
    const { fakeWorld } = await import("./fake-t3.ts");
    const w = await fakeWorld();
    const file = join(w.a6gHome, "teams", "fixture.json");
    write(join(w.a6gHome, "teams"), {
      "fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", database: "a6g", lead: null }, mode: "cycles", ...extra },
    });
    return { w, store: fileStore(w.run, "fixture") };
  }

  test("returns an expired claim and its mark; wakes an idle team only for what arrived since", async () => {
    const { w, store } = await world();
    try {
      write(w.run, { "planner-thread": "mcp:planner\n" });
      const past = new Date(Date.now() - 60_000).toISOString();
      await store.tasks.createAs(
        "1",
        newTask({
          team: "fixture",
          title: "a",
          kind: "feature",
          status: "building",
          by: "planner",
          claim: { role: "builder", machine: "m", worktree: "/w/one", at: past, until: past },
        })
      );
      const { claimMark, markClaim } = await import("../lib/tasks/ops.ts");
      markClaim(w.run, "/w/one", ["1"]);
      // Idle since now: the task the expiry returns changed after it, so it wakes the team once.
      write(w.run, { idle: "" });
      const { utimesSync } = await import("node:fs");
      const before = new Date(Date.now() - 120_000);
      utimesSync(join(w.run, "idle"), before, before);
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal((await store.tasks.get("1"))?.status, "approved");
      assert.ok(!existsSync(claimMark(w.run, "/w/one")), "the mark goes with the claim");
      assert.ok(
        w.calls().some((c) => /thread send mcp:planner .*new work: 1 task to triage, approve, build, review or verify/.test(c)),
        w.calls().join("\n")
      );
      assert.ok(!existsSync(join(w.run, "idle")));

      // Idle again, after it: the same waiting task doesn't wake it; a new request does.
      write(w.run, { idle: "" });
      const sent = () => w.calls().filter((c) => c.includes("new work:")).length;
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(sent(), 1);
      assert.ok(existsSync(join(w.run, "idle")));
      const { addRequest } = await import("../lib/tasks/requests.ts");
      await new Promise((done) => setTimeout(done, 20));
      await addRequest(store, "fixture", { title: "Export", body: "", from: null, by: "operator" });
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(sent(), 2);
      assert.ok(w.calls().some((c) => /new work: 1 new feature request/.test(c)));
    } finally {
      await w.close();
    }
  });

  test("a finished team wakes once for work from outside it added after it finished, lifting the mark; its own doesn't", async () => {
    const { w, store } = await world({ mode: "finish" });
    try {
      write(w.run, { "planner-thread": "mcp:planner\n" });
      // Left in triage when it finished: the nightly tick, not a wake.
      await store.tasks.createAs("1", newTask({ team: "fixture", title: "old finding", kind: "bug", status: "triage", by: "reviewer" }));
      await new Promise((done) => setTimeout(done, 20));
      write(w.run, { complete: `${new Date().toISOString()}\n` });
      const sent = () => w.calls().filter((c) => c.includes("new work since the work was marked complete")).length;
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal(sent(), 0, w.calls().join("\n"));
      assert.ok(w.calls().some((c) => /thread send mcp:planner .*nightly: the work is complete/.test(c)));
      assert.ok(existsSync(join(w.run, "complete")));

      // A finding its own reviewer files afterwards (a flaky check, say) waits for the nightly tick too.
      await new Promise((done) => setTimeout(done, 20));
      await store.tasks.createAs("2", newTask({ team: "fixture", title: "flaky check", kind: "bug", status: "triage", by: "reviewer" }));
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(sent(), 0, w.calls().join("\n"));
      assert.ok(existsSync(join(w.run, "complete")));

      // A task the operator adds afterwards wakes it once, with what to do, and the mark goes: it's at work again.
      await store.tasks.createAs("3", newTask({ team: "fixture", title: "Export to CSV", kind: "feature", status: "proposed", by: "operator" }));
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(sent(), 1, w.calls().join("\n"));
      const woke = w.calls().find((c) => c.includes("new work since the work was marked complete")) ?? "";
      assert.match(
        woke,
        /new work since the work was marked complete: 1 task to triage, approve, build, review or verify\. The work isn't marked complete any more/
      );
      assert.match(woke, /run a6g complete \(a new Done report only if this round built something\)/);
      assert.ok(!existsSync(join(w.run, "complete")), "the mark is lifted");
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(sent(), 1, "once");
    } finally {
      await w.close();
    }
  });

  test("a worker machine starts members for approved work, up to its limits, counting the threads it started", async () => {
    const { w, store } = await world({ worker: true, limits: { builder: 2, tester: 1 }, branch: "a6g/next" });
    try {
      for (const id of ["1", "2", "3"])
        await store.tasks.createAs(
          id,
          newTask({ team: "fixture", title: `t${id}`, kind: "feature", status: "approved", by: "planner", files: [`src/${id}/`] })
        );
      const starts = () => w.calls().filter((c) => c.startsWith("t3 thread start"));
      // Two it started still running: the builder slots are full.
      write(w.run, {
        "worker-threads.json": {
          builder: [
            { id: "a", at: new Date().toISOString() },
            { id: "b", at: new Date().toISOString() },
          ],
        },
      });
      w.show({ status: "running", updatedAt: new Date().toISOString() });
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal(starts().length, 0, "both slots busy");
      // Finished, but started within the half hour: none again yet, so members that claim nothing aren't restarted.
      w.show({ status: "completed", updatedAt: new Date().toISOString() });
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(starts().length, 0, "at most one start per slot each half hour");
      // Finished long ago: two builders, none for the tester (no test work), in worktrees of the integration branch.
      const old = new Date(Date.now() - 3600_000).toISOString();
      write(w.run, {
        "worker-threads.json": {
          builder: [
            { id: "a", at: old },
            { id: "b", at: old },
          ],
        },
      });
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(starts().length, 2, starts().join("\n"));
      assert.match(starts()[0] ?? "", /--provider a6g-fixture-builder .*--worktree a6g\/next/);
      assert.match(starts()[0] ?? "", /a6g task claim/);
      assert.ok(!w.calls().some((c) => c.startsWith("t3 thread send")), "no planner on a worker");
    } finally {
      await w.close();
    }
  });

  test("a worker machine starts nobody for work outside the role's lane, nor while Claude can't be reached", async () => {
    const { w, store } = await world({ worker: true, limits: { builder: 2 }, branch: "a6g/next" });
    try {
      const add = (id: string, files: string[]) =>
        store.tasks.createAs(id, newTask({ team: "fixture", title: `t${id}`, kind: "feature", status: "approved", by: "planner", files }));
      const starts = () => w.calls().filter((c) => c.startsWith("t3 thread start"));
      await add("1", [".claude/settings.json"]);
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal(starts().length, 0, "no builder may change what the task names");
      await add("2", ["src/a.ts"]);
      const at = new Date().toISOString();
      const until = new Date(Date.now() + 300_000).toISOString();
      const outage = { kind: "down", why: "API Error: 529 Overloaded", since: at, last: at, until, waitMin: 5 };
      write(w.run, { "outages.json": { team: "fixture", on: { default: outage }, over: {} } });
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(starts().length, 0, "the subscription is held");
      write(w.run, { "outages.json": { team: "fixture", on: {}, over: {} } });
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(starts().length, 1, "one, for the task it may build");
    } finally {
      await w.close();
    }
  });

  test("a worker machine starts nobody while it's too busy, and says so once; with room for one, it starts one", async () => {
    const { w, store } = await world({ worker: true, limits: { builder: 3 }, branch: "a6g/next" });
    try {
      for (const id of ["1", "2", "3"])
        await store.tasks.createAs(
          id,
          newTask({ team: "fixture", title: `t${id}`, kind: "feature", status: "approved", by: "planner", files: [`src/${id}/`] })
        );
      const starts = () => w.calls().filter((c) => c.startsWith("t3 thread start")).length;
      const said = () => (readFileSync(join(w.run, "watchdog.log"), "utf8").match(/starts nobody here: this Mac is too busy \(its load is/g) ?? []).length;
      const look = async (load: string) => {
        const ran = await a6g(["watchdog", "run", "fixture"], { cwd: w.root, env: { ...w.env, A6G_MACHINE_LOAD: load } });
        assert.equal(ran.code, 0, ran.out);
      };
      await look("100000");
      await look("100000");
      assert.deepEqual([starts(), said()], [0, 1], readFileSync(join(w.run, "watchdog.log"), "utf8"));
      // Room for what one member brings and no more: the first one started counts before the load shows it.
      const load = `import os from "node:os"; import { syncBuiltinESMExports } from "node:module"; os.loadavg = () => [2 * os.cpus().length - 1, 0, 0]; syncBuiltinESMExports();`;
      const env = { ...w.env, FAKE_T3_DB: w.db, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(load)}` };
      assert.equal((await a6g(["watchdog", "run", "fixture"], { cwd: w.root, env: { ...env, A6G_MACHINE_LOAD: undefined } })).code, 0);
      assert.equal(starts(), 1);
    } finally {
      await w.close();
    }
  });

  test("a worker that's leaving starts nobody, and says so once; unlinked from the web app since, it goes on building", async () => {
    const { w, store } = await world({ worker: true, limits: { builder: 1 }, branch: "a6g/next" });
    try {
      await store.tasks.createAs("1", newTask({ team: "fixture", title: "t", kind: "feature", status: "approved", by: "planner", files: ["src/a.ts"] }));
      const starts = () => w.calls().filter((c) => c.startsWith("t3 thread start")).length;
      const said = (what: RegExp) => readFileSync(join(w.run, "watchdog.log"), "utf8").match(what)?.length ?? 0;
      const app = { url: "http://127.0.0.1:1", machine: { id: "m0123456789abcdef01234567", name: "mini" }, linkedAt: new Date().toISOString() };
      write(w.a6gHome, { "app.json": { ...app, projects: { dir: w.root } } });
      write(w.run, { leaving: "" });
      for (let run = 0; run < 2; run++) assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.deepEqual([starts(), said(/starts nobody here: it was asked on the web app to leave fixture/g)], [0, 1]);
      rmSync(join(w.a6gHome, "app.json"));
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.deepEqual([starts(), said(/isn't leaving fixture any more/g)], [1, 1]);
    } finally {
      await w.close();
    }
  });

  test("a worker starts nobody for a team that was taken off its lead, says so once, and starts again once a machine leads it", async () => {
    const { w, store } = await world({ worker: true, limits: { builder: 1 }, branch: "a6g/next" });
    try {
      await store.tasks.createAs("1", newTask({ team: "fixture", title: "t", kind: "feature", status: "approved", by: "planner", files: ["src/a.ts"] }));
      const starts = () => w.calls().filter((c) => c.startsWith("t3 thread start")).length;
      const said = () => (readFileSync(join(w.run, "watchdog.log"), "utf8").match(/starts nobody here: fixture was taken off its lead/g) ?? []).length;
      await store.controls.create(retireControl("fixture", "operator", "unregistered on studio"));
      for (let run = 0; run < 2; run++) assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.deepEqual([starts(), said()], [0, 1]);
      await store.controls.create(restoreControl("fixture", "operator"));
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.equal(starts(), 1);
    } finally {
      await w.close();
    }
  });

  test("a worker starts nobody once the team's budget is spent, says so once, and leaves the pause to the lead", async () => {
    const { w, store } = await world({ worker: true, limits: { builder: 2 }, branch: "a6g/next" });
    try {
      await store.tasks.createAs("1", newTask({ team: "fixture", title: "t", kind: "feature", status: "approved", by: "planner" }));
      const transcripts = join(w.root, "home", ".claude", "projects", encodePath(w.home));
      const now = new Date().toISOString();
      write(transcripts, {
        "b.jsonl": `${[
          { type: "agent-setting", agentSetting: "a6g:builder" },
          {
            ...{ type: "assistant", timestamp: now, gitBranch: "a6g/b9-x", requestId: "r1" },
            message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 1_000_000, output_tokens: 100_000 } },
          },
        ]
          .map((line) => JSON.stringify(line))
          .join("\n")}\n`,
      });
      const limits = { daily: 2, weekly: null, total: null, since: "2026-10-01T00:00:00.000Z", autoResume: true };
      await store.controls.create(budgetControl("fixture", "operator", limits));
      const starts = () => w.calls().filter((c) => c.startsWith("t3 thread start")).length;
      const said = () =>
        (readFileSync(join(w.run, "watchdog.log"), "utf8").match(/starts nobody here: \$6\.00 of the \$2\.00 a day budget is spent/g) ?? []).length;
      for (const _ of [1, 2]) assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      assert.deepEqual([starts(), said()], [0, 1], readFileSync(join(w.run, "watchdog.log"), "utf8"));
      assert.deepEqual(
        (await store.controls.all()).map((c) => c.kind),
        ["budget"],
        "no pause of its own"
      );
      assert.equal(existsSync(join(w.run, "paused")), false);
      // More to spend: it builds again.
      await store.controls.create(budgetControl("fixture", "operator", { ...limits, daily: 50 }));
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(starts(), 1);
    } finally {
      await w.close();
    }
  });
});

describe("stakeholders' details", () => {
  test("live beside the run folder, and the guard refuses them by any path or glob", async () => {
    const { bash, holds, tool } = await import("./helpers.ts");
    const { privateDir } = await import("../lib/tasks/files.ts");
    const home = makeRepo();
    const run = `${home}-run`;
    await fileStore(run, "fixture").stakeholders.create({ team: "fixture", name: "Ada", email: "ada@example.com", role: "customer", createdAt: "" });
    const dir = join(privateDir(run), "stakeholders");
    assert.ok(existsSync(join(dir, "s1.json")) && !existsSync(join(run, "stakeholders")), "not in the run folder members search");
    await holds([
      tool(home, "builder", "Read", { file_path: join(dir, "s1.json") }, "refuse"),
      bash(home, "planner", `cat ${dir}/*.json`, "refuse"),
      bash(home, "reviewer", `cat "${privateDir(run)}"/stakeholders/*`, "refuse"),
      bash(home, "builder", `rg Ada ${dir}`, "refuse"),
      tool(home, "tester", "Grep", { pattern: "Ada", path: dir }, "refuse"),
      bash(home, "builder", `rg Ada ${run}`, "allow"),
    ]);
  });
});
