// A team in one file, and back (lib/backup.ts, lib/commands/backup.ts): what's in it and what never is, what a damaged
// one does, where a restore refuses, and the schedule.
import { a6g, baseTeam, bash, fakeKeychain, git, guardAll, makeRepo, ROOT, tmp, tool, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { fakeWorld, type World } from "./fake-t3.ts";
import { sharedMongo } from "./shared-mongo.ts";
import { backupName, backupsIn, contentsOf, differences, NOT_IN_IT, putFiles, putGraph, putTrail, unpack } from "../lib/backup.ts";
import { type BackupRecord, mindBackups } from "../lib/commands/backup.ts";
import { normalize, type RawTeam } from "../lib/config.ts";
import { trusting } from "../lib/control-trust.ts";
import { applyControls } from "../lib/holds.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { pauseControl } from "../lib/tasks/controls.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import type { Store } from "../lib/tasks/store.ts";
import { checkTrail, trailEvent } from "../lib/tasks/trail.ts";

const keychain = fakeKeychain();
write(keychain, { "a6g-mongo": Buffer.from("mongodb://db.example.net/").toString("base64url") });
// A key of a real one's shape, made here so that none is written in the repository.
const LIVE = `sk_${"live"}_${"4eC39HqLyjWDarjtT1zdp7dc"}`;

const team = (overrides: RawTeam = {}): RawTeam => baseTeam({ board: "tasks", ...overrides });
async function fill(store: Store): Promise<void> {
  const one = await store.tasks.create(newTask({ team: "fixture", title: "Export", kind: "feature", status: "approved", by: "planner" }));
  await store.tasks.replace({ ...one, body: `Use the key\n${LIVE}\nfor now` } as Task);
  await store.tasks.create(newTask({ team: "fixture", title: "Import", kind: "feature", status: "proposed", by: "planner" }));
  await store.stakeholders.create({
    team: "fixture",
    name: "Dana Ruiz",
    email: "dana@example.com",
    role: "customer",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "",
  } as never);
  await store.controls.create(pauseControl([], "fixture", { scope: "now", journeys: [], by: "cli", note: "", until: null }));
  await store.usage.publish([{ team: "fixture", day: "2026-12-20", machine: "studio", at: "", models: {}, tasks: {} } as never]);
}
async function world(raw = team()): Promise<World & { entry(changes?: Partial<RegistryEntry>): RegistryEntry; dir: string }> {
  const w = await fakeWorld(raw);
  w.env.PATH = `${keychain}:${w.env.PATH}`;
  const file = join(w.a6gHome, "teams", "fixture.json");
  const entry = (changes: Partial<RegistryEntry> = {}): RegistryEntry => {
    const now = { ...(JSON.parse(readFileSync(file, "utf8")) as RegistryEntry), ...changes };
    writeFileSync(file, JSON.stringify(now));
    return now;
  };
  entry({ tasks: normalize(raw, "/x").team.tasks });
  write(w.home, {
    ".a6g/brief.md": "# The brief\n",
    ".a6g/adapters/gate.sh": "#!/bin/sh\nexit 0\n",
    ".a6g/.env": `STRIPE=${LIVE}\n`,
    ".a6g/run/state/reviews/a6g_b1-x.json": { verdict: "approve", sha: "abc" },
    ".a6g/run/state/checks/leaky.json": { note: LIVE },
    ".a6g/run/state/merges/a6g_b1-x.gate.log": "a gate's whole output\n",
    ".a6g/run/state/walks/w1.png": "a picture",
  });
  write(w.run, {
    "planner-thread": "a-thread\n",
    "controls-applied": ["k1"],
    paused: "2026-12-20T00:00:00.000Z",
    "release-secrets.json": { k: "v" },
    "release-yes.json": { release: "r1" },
    "lease.json": {},
  });
  return { ...w, entry, dir: join(w.a6gHome, "backups", "fixture") };
}
const only = (dir: string): string => join(dir, backupsIn(dir, "fixture").at(-1) ?? "none");

describe("a backup", () => {
  test("has the team's work, records and settings, no key by any road, and is its owner's alone", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    const said = await w.a6g("backup", "fixture");
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /2 tasks, 1 stakeholder, 1 control\. Read back and checked/);
    assert.match(said.out, /left out: tasks 1: a live Stripe key/);
    assert.match(said.out, /left out: \.env: a file that holds secrets/);
    assert.match(said.out, /left out: checks\/leaky\.json: a live Stripe key in it/);
    assert.match(said.out, /on the same disk as the team/);
    assert.match(said.out, /not in it: 1 commit of the team's branch that no remote has\. The code is git's to keep/);
    assert.match((await w.a6g("status", "fixture")).out, /1 of its commits was on no remote then, so in no backup/);
    // Once a remote has them, nothing is said.
    const bare = join(w.root, "remote.git");
    git(w.root, "init", "-q", "--bare", bare);
    git(w.home, "remote", "add", "origin", bare);
    git(w.home, "push", "-q", "origin", "HEAD:refs/heads/a6g/next");
    git(w.home, "fetch", "-q", "origin");
    const first = only(w.dir);
    assert.doesNotMatch((await w.a6g("backup", "fixture", "--to", w.dir)).out, /no remote/);
    const file = first;
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(w.dir).mode & 0o777, 0o700);
    const raw = gunzipSync(readFileSync(file)).toString("utf8");
    assert.ok(!raw.includes(LIVE), "the key is nowhere in it");
    const { header, contents } = unpack(readFileSync(file));
    assert.deepEqual([header.team, header.store, header.counts.tasks], ["fixture", "files", 2]);
    assert.match((contents.graph.tasks[0] as Task).body, /^Use the key\n\(a line that held a live credential was left out\)\nfor now$/);
    assert.deepEqual(Object.keys(contents.files.state), ["reviews/a6g_b1-x.json"], "records, not a gate's output or a picture");
    assert.deepEqual(
      Object.keys(contents.files.run).sort(),
      ["controls-applied", "paused", "release-yes.json"],
      "nothing of this machine's own: no thread, lease or secrets' names"
    );
    assert.ok(contents.files.team["team.json"] && contents.files.team["brief.md"] && !contents.files.team[".env"]);
    assert.match((await w.a6g("status", "fixture")).out, /backed up within the hour \(/);
    await w.close();
  });

  test("keeps as many as it's told, of this team only, and none goes before the new one is checked", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    const old = ["2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "2026-12-03T00:00:00Z"].map((at) => backupName("fixture", at));
    mkdirSync(w.dir, { recursive: true });
    for (const name of [...old, backupName("fixture-two", "2026-12-01T00:00:00Z"), "notes.txt"]) writeFileSync(join(w.dir, name), "old");
    assert.equal((await w.a6g("backup", "fixture", "--keep", "2")).code, 0);
    const left = readdirSync(w.dir).sort();
    assert.equal(left.length, 4, left.join(" "));
    assert.ok(left.includes(old[2] ?? "") && left.includes("notes.txt") && left.some((name) => name.startsWith("fixture-two-")), left.join(" "));
    // One that can't be made takes nothing with it.
    chmodSync(w.dir, 0o500);
    const failed = await w.a6g("backup", "fixture", "--keep", "1");
    chmodSync(w.dir, 0o700);
    assert.equal(failed.code, 1);
    assert.match(failed.out, /fixture wasn't backed up: EACCES/);
    assert.deepEqual(readdirSync(w.dir).sort(), left);
    assert.match((await w.a6g("status", "fixture")).out, /backed up within the hour .*; the last try failed: EACCES/);
    await w.close();
  });

  test("a folder that isn't there isn't made, and one in the checkout is refused", async () => {
    const w = await world();
    const away = await w.a6g("backup", "fixture", "--to", join(w.root, "a-disk"));
    assert.equal(away.code, 1);
    assert.match(away.out, /isn't there: connect its disk, or make the folder first/);
    assert.equal(existsSync(join(w.root, "a-disk")), false);
    const inside = await w.a6g("backup", "fixture", "--to", join(w.home, "src"));
    assert.match(inside.out, /in the team's checkout, which its members read/);
    await w.close();
  });

  test("one that was changed, cut short or isn't one is said to be", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    await w.a6g("backup", "fixture");
    const bytes = readFileSync(only(w.dir));
    const text = gunzipSync(bytes).toString("utf8");
    const cases: [string, Buffer | string, RegExp][] = [
      ["changed", gzipSync(text.replace("Import", "Impost")), /its checksum doesn't match what's in it/],
      ["short", bytes.subarray(0, bytes.length - 40), /can't be opened .*cut short/],
      ["text", "not one", /can't be opened/],
      ["other", gzipSync('{"format":"else"}\n{}'), /it isn't an a6g backup/],
      ["later", gzipSync(text.replace('"version":1,', '"version":2,')), /a later factory .* wrote it/],
    ];
    for (const [name, content, words] of cases) {
      const file = join(w.root, `${name}.a6g-backup`);
      writeFileSync(file, content);
      for (const how of [["--rehearse"], ["--into", w.home]]) {
        const said = await w.a6g("restore", file, ...how);
        assert.notEqual(said.code, 0, name);
        assert.match(said.out, words);
      }
    }
    await w.close();
  });
});

describe("a restore", () => {
  test("into an empty place: every document, file and number as it was, and the team goes on from there", async () => {
    const w = await world();
    const before = fileStore(w.run, "fixture");
    await fill(before);
    await w.a6g("backup", "fixture");
    const file = only(w.dir);
    // Another machine: its own homes, and a clone of the repository.
    const there = await fakeWorld(team(), { register: false });
    const clone = join(there.root, "clone");
    git(there.root, "clone", "-q", "-b", "a6g/next", w.home, clone);
    git(clone, "config", "user.email", "test@example.com");
    const said = await a6g(["restore", file, "--into", clone], { cwd: there.root, env: there.env });
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /fixture is back as it was .*2 tasks, 1 stakeholder, 1 control/);
    assert.match(said.out, /It was paused, and still is until a6g resume fixture/);
    const run = join(there.a6gHome, "runs", "fixture");
    const after = fileStore(run, "fixture");
    assert.deepEqual((await after.tasks.all()).map((t) => [t.id, t.title, t.status]), [["1", "Export", "approved"], ["2", "Import", "proposed"]]); // prettier-ignore
    assert.equal((await after.stakeholders.all())[0]?.email, "dana@example.com");
    assert.deepEqual(await after.usage.since("0000"), await before.usage.since("0000"));
    assert.equal((await after.tasks.create(newTask({ team: "fixture", title: "x", kind: "feature", status: "proposed", by: "planner" }))).id, "3");
    assert.equal(JSON.parse(readFileSync(join(clone, ".a6g/run/state/reviews/a6g_b1-x.json"), "utf8")).sha, "abc");
    assert.equal(readFileSync(join(clone, ".a6g/brief.md"), "utf8"), "# The brief\n", "what git doesn't have yet comes too");
    assert.equal(statSync(join(clone, ".a6g/adapters/gate.sh")).mode & 0o100, 0o100);
    assert.equal(existsSync(join(run, "restoring.json")), false);
    // Again: nothing is written over.
    const again = await a6g(["restore", file, "--into", clone], { cwd: there.root, env: there.env });
    assert.notEqual(again.code, 0);
    assert.match(again.out, /something of fixture is here already .* a restore writes over nothing/);
    await w.close();
    await there.close();
  });

  test("never over a live team, nor into another's checkout", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    await w.a6g("backup", "fixture");
    const file = only(w.dir);
    const live = await w.a6g("restore", file, "--into", w.home);
    assert.notEqual(live.code, 0);
    assert.match(live.out, /a team named fixture is registered here .* never writes over one/);
    const there = await fakeWorld(team({ name: "other" }), { register: false });
    const wrong = await a6g(["restore", file, "--into", there.home], { cwd: there.root, env: there.env });
    assert.match(wrong.out, /is the team other's, and the backup is fixture's/);
    assert.equal(existsSync(join(there.a6gHome, "runs", "fixture", "tasks")), false);
    await w.close();
    await there.close();
  });

  test("one stopped half way goes on from where it was", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    await w.a6g("backup", "fixture");
    const { header, contents } = unpack(readFileSync(only(w.dir)));
    const there = await fakeWorld(team(), { register: false });
    const run = join(there.a6gHome, "runs", "fixture");
    const [first, second] = contents.graph.tasks;
    const { id, version: _v, ...fields } = first!;
    await fileStore(run, "fixture").tasks.createAs(id, fields as never);
    const restore = () => a6g(["restore", only(w.dir), "--into", there.home], { cwd: there.root, env: there.env });
    assert.match((await restore()).out, /something of fixture is here already/, "not without its own mark");
    write(run, { "restoring.json": { sha256: header.sha256 } });
    const said = await restore();
    assert.equal(said.code, 0, said.out);
    assert.equal((await fileStore(run, "fixture").tasks.get(second!.id))?.title, "Import");
    await w.close();
    await there.close();
  });

  test("a rehearsal puts it back somewhere else, holds each against the backup, times it and leaves nothing", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    await w.a6g("backup", "fixture");
    const temporary = tmp("a6g-rehearsals-");
    w.env.TMPDIR = temporary;
    const said = await w.a6g("restore", only(w.dir), "--rehearse");
    assert.equal(said.code, 0, said.out);
    assert.match(
      said.out,
      /restored into a temporary place in \d+\.\d s: 2 tasks, 1 stakeholder, 1 control, \d+ files, each held against the backup and the same/
    );
    assert.deepEqual(readdirSync(temporary).filter((name) => name.startsWith("a6g-rehearsal")), []); // prettier-ignore
    assert.match((await w.a6g("status", "fixture")).out, /a restore was rehearsed within the hour/);
    // What it holds it against: a document or a file that came back otherwise is named.
    const { contents } = unpack(readFileSync(only(w.dir)));
    const run = tmp("a6g-run-");
    const store = fileStore(run, "fixture");
    await putGraph(contents, store);
    putFiles(contents.files.run, run);
    assert.deepEqual(await differences(contents, store, { run }), []);
    await store.tasks.replace({ ...((await store.tasks.get("2")) as Task), title: "Else" });
    writeFileSync(join(run, "paused"), "another time");
    assert.deepEqual(await differences(contents, store, { run }), ["tasks 2", "paused"]);
    await assert.rejects(putGraph(contents, store), /the files store already has this team's tasks \(2\)/);
    assert.throws(() => putFiles({ "../../out.txt": "x" }, run), /doesn't belong in/);
    await w.close();
  });

  test("a team in MongoDB: from its database, into an empty one, and never into one that has it", async () => {
    const raw = team({ tasks: { store: "mongo" } });
    const [db, empty] = [await sharedMongo(), await sharedMongo()];
    const w = await world(raw);
    Object.assign(w.env, db.env("studio"));
    const store = storeOver(db.client, { name: "fixture", tasks: normalize(raw, "/x").team.tasks });
    await fill(store);
    const made = await w.a6g("backup", "fixture");
    assert.equal(made.code, 0, made.out);
    const there = await fakeWorld(raw, { register: false });
    const restore = (from: NodeJS.ProcessEnv) =>
      a6g(["restore", only(w.dir), "--into", there.home], { cwd: there.root, env: { ...there.env, PATH: `${keychain}:${there.env.PATH}`, ...from } });
    const live = await restore(db.env("mini"));
    assert.notEqual(live.code, 0);
    assert.match(live.out, /the database \(a6g\) has fixture's tasks already.*Nothing was written over/);
    assert.equal(db.seen.filter((r) => r.machine === "mini" && /insert|replace|update/i.test(r.op)).length, 0);
    const said = await restore(empty.env("mini"));
    assert.equal(said.code, 0, said.out);
    const back = storeOver(empty.client, { name: "fixture", tasks: normalize(raw, "/x").team.tasks });
    assert.deepEqual((await back.tasks.all()).map((t) => t.title), ["Export", "Import"]); // prettier-ignore
    assert.equal((await back.tasks.create(newTask({ team: "fixture", title: "x", kind: "feature", status: "proposed", by: "planner" }))).id, "3");
    for (const one of [w, there, db, empty]) await one.close();
  });
});

// A place for it on another machine: its own homes, and a clone of the repository.
async function elsewhere(w: World, raw = team()): Promise<World & { clone: string; run: string; restore(file: string): ReturnType<World["a6g"]> }> {
  const there = await fakeWorld(raw, { register: false });
  const clone = join(there.root, "clone");
  git(there.root, "clone", "-q", "-b", "a6g/next", w.home, clone);
  const env = { ...there.env, PATH: `${keychain}:${there.env.PATH}` };
  return {
    ...there,
    clone,
    run: join(there.a6gHome, "runs", "fixture"),
    restore: (file) => a6g(["restore", file, "--into", clone], { cwd: there.root, env }),
  };
}

test("the guide says what no backup has, as the file and the commands do", () => {
  const guide = readFileSync(join(ROOT, "docs/administrators.md"), "utf8").replace(/\s+/g, " ");
  const [code, keys, ...rest] = NOT_IN_IT;
  assert.deepEqual(
    [code, keys].map((one) => one.split(" (")[0]),
    ["the code", "keys"]
  );
  assert.match(guide, /The code isn't in it\.[^]*No key is in it\./);
  for (const one of rest) assert.ok(guide.includes(one), one);
});

describe("what a backup says it has, and what it can't have", () => {
  const trailed = team({ tasks: { store: "files", trail: true } });

  test("the audit trail goes as it is and comes back as it was, and then says it was restored", async () => {
    const w = await world(trailed);
    const there = await elsewhere(w, trailed);
    try {
      for (const title of ["One", "Two"]) await a6g(["task", "add", title, "--kind", "bug", "--sev", "major"], { cwd: w.home, env: w.env });
      const store = fileStore(w.run, "fixture");
      // Its first entries were let go, so it doesn't begin at 1.
      const before = await store.trail.read(1, 99);
      assert.ok(before.length >= 2, `${before.length} entries`);
      await store.trail.append([
        trailEvent({ who: "code:watchdog", where: "machine:studio", does: "trail.let-go", target: "1-1", after: before[0]!.hash }),
      ]);
      await store.trail.drop(1);
      const as = await store.trail.read(1, 99);
      const made = await w.a6g("backup", "fixture");
      assert.match(made.out, new RegExp(`2 tasks, and its audit trail \\(${as.length} entries\\)\\. Read back and checked`));
      const { header, contents } = unpack(readFileSync(only(w.dir)));
      assert.deepEqual(contents.trail?.entries, as);
      for (const words of [made.out, header.without.join("; ")]) for (const what of NOT_IN_IT) assert.ok(words.includes(what), `${what}: ${words}`);

      assert.match(
        (await w.a6g("restore", only(w.dir), "--rehearse")).out,
        /its audit trail \(\d+ entries\), \d+ files, each held against the backup and the same/
      );
      const said = await there.restore(only(w.dir));
      assert.equal(said.code, 0, said.out);
      for (const what of NOT_IN_IT) assert.ok(said.out.includes(what), what);
      const back = fileStore(there.run, "fixture");
      const now = await back.trail.read(1, 99);
      assert.deepEqual(now.slice(0, -1), as, "entry for entry, and nothing about each document put back");
      const last = now.at(-1);
      assert.deepEqual([last?.does, last?.who, last?.seq, last?.after], ["backup.restored", "operator", as.at(-1)!.seq + 1, header.sha256]);
      assert.match(last?.detail ?? "", /^from the backup made on .* with its trail up to entry \d+$/);
      assert.deepEqual((await checkTrail("fixture", back.trail)).problems, []);
      write(there.a6gHome, { "teams/fixture.json": { ...w.entry(), home: there.clone, run: there.run } });
      const verified = await a6g(["audit", "verify", "fixture"], { cwd: there.root, env: there.env });
      assert.equal(verified.code, 0, verified.out);
    } finally {
      await w.close();
      await there.close();
    }
  });

  test("a trail that looks as if it held a key is left out whole, and both say so", async () => {
    const w = await world(trailed);
    const there = await elsewhere(w, trailed);
    try {
      const store = fileStore(w.run, "fixture");
      await store.trail.append([trailEvent({ who: "operator", where: "machine:studio", does: "x", detail: `with ${LIVE}` })]);
      const made = await w.a6g("backup", "fixture");
      assert.match(made.out, /left out: the whole audit trail \(1 entries\): a live Stripe key in it/);
      assert.ok(
        !gunzipSync(readFileSync(only(w.dir)))
          .toString("utf8")
          .includes(LIVE)
      );
      const said = await there.restore(only(w.dir));
      assert.match(said.out, /left out when it was made: the whole audit trail/);
      const [first, ...more] = await fileStore(there.run, "fixture").trail.read(1, 99);
      assert.deepEqual([first?.does, first?.detail?.endsWith("without its trail"), more.length], ["backup.restored", true, 0]);
    } finally {
      await w.close();
      await there.close();
    }
  });

  test("in MongoDB it goes back only where there's none, and goes on where it stopped", async () => {
    const db = await sharedMongo();
    try {
      const from = fileStore(tmp("a6g-run-"), "fixture");
      await from.trail.append(["a", "b", "c"].map((does) => trailEvent({ who: "operator", where: "site", does })));
      const contents = await contentsOf(makeRepo(team()), tmp("a6g-run-"), from);
      const to = storeOver(db.client, { name: "fixture", tasks: normalize(team({ tasks: { store: "mongo" } }), "/x").team.tasks });
      // An earlier try put the first there, and stopped.
      const entries = contents.trail!.entries;
      await db.client
        .db("a6g")
        .collection("trail")
        .insertOne({ _id: "fixture:1", ...entries[0] });
      assert.equal(await putTrail(contents, to), "there", "it isn't taken for its own unasked");
      assert.equal(await putTrail(contents, to, { resume: true }), "put");
      assert.deepEqual(await to.trail.read(1, 99), entries);
      assert.deepEqual(await differences(contents, to, {}), []);
      const [next] = await to.trail.append([trailEvent({ who: "operator", where: "site", does: "d" })]);
      assert.deepEqual([next?.seq, next?.prev], [4, entries[2]!.hash]);
      assert.deepEqual((await checkTrail("fixture", to.trail)).problems, []);
      assert.equal(await putTrail(contents, to, { resume: true }), "there", "one that went on is another by now");
    } finally {
      await db.close();
    }
  });

  test("bytes that aren't text come back as they were, and so does what holds the merges; a link is never written through", async () => {
    const w = await world();
    const there = await elsewhere(w);
    try {
      const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]);
      mkdirSync(join(w.home, ".a6g/pictures"));
      writeFileSync(join(w.home, ".a6g/pictures/logo.png"), picture);
      write(w.home, { ".a6g/run/state/drain": "the build is broken\n", ".a6g/run/state/ux/home.json": { verdict: "pass" } });
      await w.a6g("backup", "fixture");
      const outside = join(there.root, "outside");
      mkdirSync(outside);
      for (const [link, to] of [
        ["pictures", outside],
        ["run", outside],
        ["brief.md", join(outside, "not-there-yet.md")],
      ] as const) {
        rmSync(join(there.clone, ".a6g", link), { recursive: true, force: true });
        symlinkSync(to, join(there.clone, ".a6g", link));
        const refused = await there.restore(only(w.dir));
        assert.notEqual(refused.code, 0, link);
        assert.match(refused.out, new RegExp(`\\.a6g/${link} is a link, so .* would be written wherever it leads: take the link out first`));
        rmSync(join(there.clone, ".a6g", link));
      }
      assert.deepEqual(
        [readdirSync(outside), existsSync(there.run) ? readdirSync(there.run) : []],
        [[], []],
        "and nothing was written before it was refused"
      );
      const said = await there.restore(only(w.dir));
      assert.equal(said.code, 0, said.out);
      assert.deepEqual(readFileSync(join(there.clone, ".a6g/pictures/logo.png")), picture);
      assert.equal(readFileSync(join(there.clone, ".a6g/run/state/drain"), "utf8"), "the build is broken\n");
      assert.equal(JSON.parse(readFileSync(join(there.clone, ".a6g/run/state/ux/home.json"), "utf8")).verdict, "pass");
      assert.throws(() => putFiles({ "adapters/.env": "KEY=1" }, there.clone), /it holds a file that doesn't belong in .*: adapters\/\.env/);
    } finally {
      await w.close();
      await there.close();
    }
  });

  test("an ask made while it's being read is still to be acted on after a restore, and never swallows the next", async () => {
    const store = fileStore(tmp("a6g-run-"), "fixture");
    const [run, back] = [tmp("a6g-run-"), tmp("a6g-run-")];
    const pause = () => pauseControl([], "fixture", { scope: "now", journeys: [], by: "cli", note: "", until: null });
    // It's made and acted on between any two of the reads.
    const during = {
      ...store,
      tasks: {
        ...store.tasks,
        all: async () => {
          await store.controls.create(pause());
          applyControls(run, await store.controls.all());
          return store.tasks.all();
        },
      },
    };
    const contents = await contentsOf(makeRepo(team()), run, during);
    assert.equal(contents.graph.controls.length, 1);
    const restored = fileStore(back, "fixture");
    await putGraph(contents, restored);
    putFiles(contents.files.run, back);
    assert.equal((await restored.controls.create(pause())).id, "k2");
    assert.equal(applyControls(back, await restored.controls.all()).log.length > 0, true);
    assert.ok(existsSync(join(back, "paused")));
  });

  test("the asks a machine refused come back refused, their numbers taken, and the private folder is its owner's alone", async () => {
    const raw = team({ tasks: { store: "mongo" } });
    const [db, empty] = [await sharedMongo(), await sharedMongo()];
    const w = await world(raw);
    const there = await elsewhere(w, raw);
    try {
      Object.assign(w.env, db.env("studio"));
      const tasks = normalize(raw, "/x").team.tasks;
      const store = storeOver(db.client, { name: "fixture", tasks });
      await store.controls.create(pauseControl([], "fixture", { scope: "now", journeys: [], by: "web:s1", note: "", until: null }));
      // The approvals it took and those given there, and when it last looked, come too: without them the first look after
      // a restore would take whatever approvals it finds.
      const looked = { at: "2026-11-01T00:00:00.000Z" };
      write(w.run, {
        "controls-refused.json": { k1: "it isn't signed" },
        "controls-trusted.jsonl": "\n",
        "controls-looked.json": looked,
        "approvals-trusted.jsonl": "aaa\n",
        "approvals-made.jsonl": "bbb\n",
      });
      rmSync(join(w.run, "controls-applied"));
      await w.a6g("backup", "fixture");
      assert.deepEqual(unpack(readFileSync(only(w.dir))).contents.graph.controls.map((c) => c.id), ["k1"]); // prettier-ignore
      Object.assign(there.env, empty.env("mini"));
      mkdirSync(`${there.run}.private`, { recursive: true, mode: 0o755 });
      const said = await a6g(["restore", only(w.dir), "--into", there.clone], {
        cwd: there.root,
        env: { ...there.env, PATH: `${keychain}:${there.env.PATH}` },
      });
      assert.equal(said.code, 0, said.out);
      assert.match(said.out, /It took only signed asks where it ran, and this machine takes any: a6g connect app --signed/);
      assert.equal(statSync(`${there.run}.private`).mode & 0o777, 0o700);
      const text = (file: string): string => readFileSync(join(there.run, file), "utf8");
      assert.deepEqual([text("approvals-trusted.jsonl"), text("approvals-made.jsonl")], ["aaa\n", "bbb\n"]);
      assert.deepEqual(JSON.parse(text("controls-looked.json")), looked);
      const back = trusting(storeOver(empty.client, { name: "fixture", tasks }), there.run, "fixture");
      assert.deepEqual([(await back.controls.all()).length, (await back.sifted!()).refused.map((r) => r.why)], [0, ["it isn't signed"]]);
    } finally {
      for (const one of [w, there, db, empty]) await one.close();
    }
  });
});

describe("on a schedule", () => {
  test("team.json says how often, how many and where; an unfit answer is refused", () => {
    const of = (backup: unknown) => normalize({ ...team(), backup } as RawTeam, "/work/shop");
    assert.equal(of(undefined).team.backup, null);
    assert.deepEqual(of({}).team.backup, { everyMin: 1440, keep: 14, to: null });
    assert.deepEqual(of({ every: "12h", keep: 3, to: "~/Backups" }).team.backup, { everyMin: 720, keep: 3, to: "~/Backups" });
    assert.match(of({ every: "5m" }).problems.join(), /backup\.every: at least 1h/);
    assert.match(of({ keep: 0 }).problems.join(), /backup\.keep: a whole number, at least 1/);
    assert.match(of({ to: "backups" }).problems.join(), /backup\.to: a folder by its whole path/);
    assert.match(of({ to: "/work/shop/backups" }).problems.join(), /backup\.to: a folder outside the team's checkout/);
  });

  test("due, it's started once; failed or dead, the operator hears; a machine that doesn't lead makes none", async () => {
    const run = tmp("a6g-run-");
    const home = makeRepo(team());
    const entry = {
      name: "fixture",
      run,
      home,
      tasks: { store: "files", database: "a6g", lead: null },
      backup: { everyMin: 1440, keep: 3, to: null },
    } as unknown as RegistryEntry;
    const at = Date.parse("2026-12-22T12:00:00.000Z");
    const ago = (min: number): string => new Date(at - min * 60_000).toISOString();
    const look = async (record: BackupRecord | null, changes: Partial<RegistryEntry> = {}) => {
      write(run, { "backup.json": record });
      const [started, alerts]: [string[], string[]] = [[], []];
      await mindBackups({ ...entry, ...changes }, { log: () => {}, alert: async (_, text) => void alerts.push(text), once: () => true, start: (e) => void started.push(e.name), now: at }); // prettier-ignore
      return [started.length, alerts.join()] as const;
    };
    const good = (min: number) => ({ at: ago(min), file: "/x", sha256: "" });
    assert.deepEqual(await look(null), [1, ""]);
    assert.deepEqual(await look({ startedAt: ago(100), endedAt: ago(99), error: null, good: good(99) }), [0, ""]);
    assert.deepEqual(await look({ startedAt: ago(1441), endedAt: ago(1441), error: null, good: good(1441) }), [1, ""]);
    assert.deepEqual(await look({ startedAt: ago(10), endedAt: null, error: null, good: good(1500) }), [0, ""], "one is running");
    const failed = await look({ startedAt: ago(30), endedAt: ago(30), error: "the disk is full", good: good(1500) });
    assert.equal(failed[0], 0, "not again within the hour");
    assert.match(failed[1], /fixture wasn't backed up: the disk is full\. The last good one is from 2026-12-21 11:00 UTC/);
    const dead = await look({ startedAt: ago(70), endedAt: null, error: null, good: null });
    assert.equal(dead[0], 1);
    assert.match(dead[1], /it stopped before it was done\. There's none yet/);
    assert.deepEqual(await look(null, { worker: true }), [0, ""]);
    const { backup: _none, ...unset } = entry;
    write(run, { "backup.json": null });
    await mindBackups(unset as RegistryEntry, { log: () => {}, alert: async () => assert.fail(), once: () => true, start: () => assert.fail(), now: at });
  });

  test("the watchdog's own run makes one, of a paused team too, and one that dies at once is heard of", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    w.entry({ backup: { everyMin: 60, keep: 2, to: null } });
    const ran = await w.a6g("watchdog", "run", "fixture");
    assert.equal(ran.code, 0, ran.out);
    for (let i = 0; i < 100 && !backupsIn(w.dir, "fixture").length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(unpack(readFileSync(only(w.dir))).header.counts.tasks, 2);
    // Started, and nothing came of it: noted before it started, so it isn't started again each run.
    const run = tmp("a6g-run-");
    const entry = w.entry({ run });
    const quiet = { log: () => {}, alert: async () => {}, once: () => true };
    let started = 0;
    await mindBackups(entry, { ...quiet, start: () => void started++ });
    await mindBackups(entry, { ...quiet, start: () => void started++ });
    assert.equal(started, 1);
    await w.close();
  });

  test("a team nobody changed isn't written again, so the older ones stay", async () => {
    const w = await world();
    await fill(fileStore(w.run, "fixture"));
    assert.equal((await w.a6g("backup", "fixture")).code, 0);
    const same = await w.a6g("backup", "fixture", "--scheduled");
    assert.match(same.out, /nothing has changed since/);
    assert.equal(backupsIn(w.dir, "fixture").length, 1);
    await fileStore(w.run, "fixture").tasks.create(newTask({ team: "fixture", title: "x", kind: "feature", status: "proposed", by: "planner" }));
    await w.a6g("backup", "fixture", "--scheduled");
    assert.equal(backupsIn(w.dir, "fixture").length, 2);
    await w.close();
  });
});

test("no agent makes one, restores one or reads one", async () => {
  const home = makeRepo(team());
  const run = tmp("a6g-run-");
  const file = join(process.env.A6G_HOME ?? "", "backups", "fixture", "fixture-2026-12-22T000000Z.a6g-backup");
  assert.deepEqual(
    await guardAll([
      bash(home, "planner", "a6g backup fixture --to /tmp", "refuse", { run }),
      bash(home, "planner", "a6g restore x.a6g-backup --into .", "refuse", { run }),
      bash(home, "builder", `gunzip -c ${file}`, "refuse", { run }),
      bash(home, "builder", "cp ~/.a6g/backups/fixture/* .", "refuse", { run }),
      tool(home, "builder", "Read", { file_path: file }, "refuse", { run }),
    ]),
    []
  );
});
