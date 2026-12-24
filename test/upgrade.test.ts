// Upgrades that can be undone (lib/data.ts, lib/upgrade.ts): the form a team's data is in, the steps to a later one,
// and going back, between releases made here from this checkout.
import { baseTeam, bash, guardAll, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeMongo } from "./fake-mongo.ts";
import { fakeWorld, type World } from "./fake-t3.ts";
import { sharedMongo } from "./shared-mongo.ts";
import { type DataStep, FACTORY_DATA, moveForward, readable, startIn } from "../lib/data.ts";
import { STEPS } from "../lib/data-steps.ts";
import { unpack } from "../lib/backup.ts";
import { normalize, type RawTeam } from "../lib/config.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask } from "../lib/tasks/model.ts";
import { type MongoClientLike, storeOver } from "../lib/tasks/mongo.ts";
import { openStore, update, type Store } from "../lib/tasks/store.ts";

const read = (path: string): string => readFileSync(path, "utf8");
const exec = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): Promise<{ code: number | null; out: string }> =>
  new Promise((done) => {
    let out = "";
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (out += String(chunk)));
    child.on("close", (code) => done({ code, out }));
  });
// The steps of the releases made here: each notes itself on every task, and stops once where STOP names a file.
const step = (to: number, oldest: number): string => `{ to: ${to}, what: "every task has mark${to}", oldest: ${oldest}, run: async (store) => {
  let n = 0;
  for (const task of await store.tasks.all()) {
    if ((task as any).mark${to}) continue;
    await update(store.tasks, task.id, (t) => ({ ...t, mark${to}: ((t as any).mark${to} ?? 0) + 1 }) as any);
    n++;
    const stop = process.env.STOP;
    if (stop && !existsSync(stop)) { writeFileSync(stop, ""); throw new Error("the power went"); }
  }
  return n;
} }`;
function release(w: World, version: string, { data = 1, steps = [] as string[], without = [] as string[] } = {}): string {
  const dir = join(w.a6gHome, "versions", version);
  for (const part of ["bin", "lib", "plugin", "schema", "templates", "CONSTITUTION.md"]) cpSync(join(ROOT, part), join(dir, part), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  write(dir, { "package.json": { ...pkg, version, a6g: { ...pkg.a6g, data } } });
  write(dir, {
    "lib/data-steps.ts": `import { existsSync, writeFileSync } from "node:fs";\nimport type { DataStep } from "./data.ts";\nimport { update } from "./tasks/store.ts";\nexport const STEPS: readonly DataStep[] = [${steps.join(",\n")}];\nvoid [existsSync, writeFileSync, update];\n`,
  });
  if (without.length) {
    const file = join(dir, "schema/team.schema.json");
    const schema = JSON.parse(readFileSync(file, "utf8"));
    for (const key of without) delete schema.properties[key];
    writeFileSync(file, JSON.stringify(schema));
  }
  return dir;
}
const at = (w: World, version: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  exec(process.execPath, [join(w.a6gHome, "versions", version, "bin/a6g.ts"), ...args], { cwd: w.root, env: { ...w.env, ...env } });
const raw = (overrides: RawTeam = {}): RawTeam => baseTeam({ board: "tasks", factory: "1.0.0", ...overrides });
async function world(overrides: RawTeam = {}): Promise<World & { pin(): string; version(): string; form(): number | null }> {
  const w = await fakeWorld(raw(overrides));
  const file = join(w.a6gHome, "teams/fixture.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(read(file)), version: "1.0.0", tasks: normalize(raw(), "/x").team.tasks }));
  release(w, "1.0.0", { without: ["backup"] });
  for (const title of ["One", "Two"])
    await fileStore(w.run, "fixture").tasks.create(newTask({ team: "fixture", title, kind: "feature", status: "approved", by: "planner" }));
  return {
    ...w,
    pin: () => JSON.parse(read(join(w.home, ".a6g/team.json"))).factory,
    version: () => JSON.parse(read(file)).version,
    form: () => (existsSync(join(w.run, "data.json")) ? JSON.parse(read(join(w.run, "data.json"))).version : null),
  };
}
const marks = async (store: Store, name: string): Promise<unknown[]> =>
  (await store.tasks.all()).map((t) => (t as unknown as Record<string, unknown>)[name]);

test("this release's steps lead to the form it writes, and each leaves the release before working", () => {
  assert.deepEqual(STEPS.map((s) => s.to), Array.from({ length: FACTORY_DATA - 1 }, (_, i) => i + 2)); // prettier-ignore
  for (const s of STEPS) assert.ok(s.oldest < s.to, `the step to ${s.to} shuts out the release before it`);
});

describe("an upgrade that moves the data", () => {
  test("backs it up first, moves it, and goes back to the release before with the work done since", async () => {
    const w = await world();
    release(w, "1.1.0", { data: 2, steps: [step(2, 1)] });
    symlinkSync(join(w.a6gHome, "versions/1.1.0"), join(w.a6gHome, "current"));
    const up = await at(w, "1.1.0", ["upgrade", "fixture"]);
    assert.equal(up.code, 0, up.out);
    assert.match(up.out, /there's a backup of it first: .*fixture-.*\.a6g-backup/);
    assert.match(up.out, /its data is in form 2: every task has mark2 \(2 changed\)/);
    assert.deepEqual([w.pin(), w.version(), w.form()], ["1.1.0", "1.1.0", 2]);
    assert.deepEqual(await marks(fileStore(w.run, "fixture"), "mark2"), [1, 1]);
    assert.equal(readdirSync(join(w.a6gHome, "backups/fixture")).length, 1);
    // Again: nothing to move, and what it came from is still what it was.
    const again = await at(w, "1.1.0", ["upgrade", "fixture"]);
    assert.doesNotMatch(again.out, /its data/);
    await fileStore(w.run, "fixture").tasks.create(newTask({ team: "fixture", title: "Three", kind: "feature", status: "approved", by: "planner" }));
    // The machine can't go before its teams.
    const early = await at(w, "1.1.0", ["versions", "use", "1.0.0"]);
    assert.notEqual(early.code, 0);
    assert.match(early.out, /fixture runs a later release than 1\.0\.0, .*a6g upgrade fixture --back/);

    const back = await at(w, "1.1.0", ["upgrade", "fixture", "--back"]);
    assert.equal(back.code, 0, back.out);
    assert.match(back.out, /fixture is back on 1\.0\.0, with the work it did on 1\.1\.0\. Its data from before the upgrade is in .* still runs 1\.1\.0/);
    assert.deepEqual([w.pin(), w.version(), w.form()], ["1.0.0", "1.0.0", 2]);
    assert.match(read(join(w.t3Home, "userdata/settings.json")), /versions\/1\.0\.0\/plugin/);
    const said = await exec(process.execPath, [join(w.a6gHome, "versions/1.0.0/bin/a6g.ts"), "task", "list"], { cwd: w.home, env: w.env });
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /Three/);
    assert.match((await at(w, "1.1.0", ["upgrade", "fixture", "--back"])).out, /fixture is back on 1\.0\.0 already/);
    const use = await at(w, "1.1.0", ["versions", "use", "1.0.0"]);
    assert.equal(use.code, 0, use.out);
    assert.equal(realpathSync(join(w.a6gHome, "current")), realpathSync(join(w.a6gHome, "versions/1.0.0")));
    // And forward once more: the data is there already.
    const forward = await at(w, "1.1.0", ["upgrade", "fixture"]);
    assert.equal(forward.code, 0, forward.out);
    assert.doesNotMatch(forward.out, /its data/);
    assert.equal(w.version(), "1.1.0");
    await w.close();
  });

  test("stopped half way, the team still runs where it was, and running it again finishes it", async () => {
    const w = await world();
    release(w, "1.1.0", { data: 2, steps: [step(2, 1)] });
    const stop = { STOP: join(w.root, "stopped") };
    const cut = await at(w, "1.1.0", ["upgrade", "fixture"], stop);
    assert.equal(cut.code, 1);
    assert.match(cut.out, /the power went/);
    assert.deepEqual([w.pin(), w.version(), w.form()], ["1.0.0", "1.0.0", null], "a step isn't noted before it's done");
    const again = await at(w, "1.1.0", ["upgrade", "fixture"], stop);
    assert.equal(again.code, 0, again.out);
    assert.deepEqual(await marks(fileStore(w.run, "fixture"), "mark2"), [1, 1], "none twice");
    assert.equal((await at(w, "1.1.0", ["upgrade", "fixture", "--back"])).code, 0);
    await w.close();
  });

  test("with no backup, nothing is moved", async () => {
    const w = await world();
    release(w, "1.1.0", { data: 2, steps: [step(2, 1)] });
    mkdirSync(join(w.a6gHome, "backups/fixture"), { recursive: true });
    chmodSync(join(w.a6gHome, "backups/fixture"), 0o500);
    const up = await at(w, "1.1.0", ["upgrade", "fixture"]);
    chmodSync(join(w.a6gHome, "backups/fixture"), 0o700);
    assert.equal(up.code, 1);
    assert.match(up.out, /EACCES/);
    assert.deepEqual([w.pin(), w.version(), w.form()], ["1.0.0", "1.0.0", null]);
    assert.deepEqual(await marks(fileStore(w.run, "fixture"), "mark2"), [undefined, undefined]);
    await w.close();
  });

  test("run again after it was cut, --back names the backup from before any of it, which no later one pushes out", async () => {
    const w = await world({ backup: { every: "1d", keep: 1 } });
    try {
      release(w, "1.1.0", { data: 2, steps: [step(2, 1)] });
      const stop = { STOP: join(w.root, "stopped") };
      assert.equal((await at(w, "1.1.0", ["upgrade", "fixture"], stop)).code, 1);
      const [first] = readdirSync(join(w.a6gHome, "backups/fixture"));
      await new Promise((done) => setTimeout(done, 1100));
      assert.equal((await at(w, "1.1.0", ["upgrade", "fixture"], stop)).code, 0);
      const back = await at(w, "1.1.0", ["upgrade", "fixture", "--back", "--force"]);
      assert.equal(back.code, 0, back.out);
      assert.ok(back.out.includes(`Its data from before the upgrade is in`) && back.out.includes(first ?? "none"), back.out);
      const { contents } = unpack(readFileSync(join(w.a6gHome, "backups/fixture", first ?? "")));
      assert.deepEqual(
        contents.graph.tasks.map((t) => (t as unknown as Record<string, unknown>)["mark2"]),
        [undefined, undefined],
        "none of it had moved"
      );
    } finally {
      await w.close();
    }
  });

  test("each move is in the team's audit trail, by the operator; what a step rewrote is the factory's doing", async () => {
    const w = await world({ tasks: { store: "files", trail: true } });
    try {
      const file = join(w.a6gHome, "teams/fixture.json");
      const entry = JSON.parse(read(file));
      writeFileSync(file, JSON.stringify({ ...entry, tasks: { ...entry.tasks, trail: true } }));
      release(w, "1.1.0", { data: 2, steps: [step(2, 1)] });
      symlinkSync(join(w.a6gHome, "versions/1.1.0"), join(w.a6gHome, "current"));
      for (const args of [
        ["upgrade", "fixture"],
        ["upgrade", "fixture", "--back"],
        ["versions", "use", "1.0.0"],
      ]) {
        const said = await at(w, "1.1.0", args);
        assert.equal(said.code, 0, said.out);
      }
      const store = await openStore({ name: "fixture", tasks: { ...entry.tasks, trail: true } }, w.run);
      await store.close();
      const trail = (await store.trail.read(1, 999)).map((e) => `${e.does} by ${e.who}${e.does.startsWith("factory") ? `: ${e.detail}` : ""}`);
      assert.deepEqual(
        trail.filter((line) => line.startsWith("factory")),
        ["factory.upgraded by operator: 1.0.0 → 1.1.0", "factory.went-back by operator: 1.1.0 → 1.0.0", "factory.current by operator: 1.1.0 → 1.0.0"]
      );
      assert.deepEqual([...new Set(trail.filter((line) => line.startsWith("task.changed")))], ["task.changed by code:upgrade"]);
    } finally {
      await w.close();
    }
  });

  test("two releases on, the first can't read it: going back that far is refused, and so is its every command", async () => {
    const w = await world();
    release(w, "1.2.0", { data: 3, steps: [step(3, 2), step(2, 1)] });
    const up = await at(w, "1.2.0", ["upgrade", "fixture"]);
    assert.equal(up.code, 0, up.out);
    assert.equal(w.form(), 3);
    for (const how of [["--back"], ["1.0.0"]]) {
      const back = await at(w, "1.2.0", ["upgrade", "fixture", ...how]);
      assert.notEqual(back.code, 0);
      assert.match(
        back.out,
        /fixture stays on 1\.2\.0: this team's data is in form 3 since .*, when factory 1\.2\.0 moved it there, and 1\.0\.0 reads form 1/
      );
    }
    assert.deepEqual([w.pin(), w.version()], ["1.2.0", "1.2.0"]);
    const old = await exec(process.execPath, [join(ROOT, "bin/a6g.ts"), "task", "list"], { cwd: w.home, env: w.env });
    assert.notEqual(old.code, 0);
    assert.match(old.out, /this one reads form 1: it needs a factory of form 2 or later/);
    await w.close();
  });

  test("a setting neither release knows does nothing on either, and holds nobody back", async () => {
    const w = await world({ review: { required: ["builder"], securty: true } } as never);
    release(w, "1.1.0");
    assert.equal((await at(w, "1.1.0", ["upgrade", "fixture"])).code, 0);
    const back = await at(w, "1.1.0", ["upgrade", "fixture", "--back"]);
    assert.equal(back.code, 0, back.out);
    assert.equal(w.version(), "1.0.0");
    await w.close();
  });

  test("a setting the release before doesn't know is named, and lost only when the operator says so", async () => {
    const w = await world({ backup: { every: "1d" } });
    release(w, "1.1.0");
    assert.equal((await at(w, "1.1.0", ["upgrade", "fixture"])).code, 0);
    assert.equal(existsSync(join(w.a6gHome, "backups")), false, "the data's form didn't change, so none was needed");
    const back = await at(w, "1.1.0", ["upgrade", "fixture", "--back"]);
    assert.notEqual(back.code, 0);
    assert.match(back.out, /1\.0\.0 doesn't know backup in \.a6g\/team\.json, and would run the team without it/);
    const named = await at(w, "1.1.0", ["upgrade", "fixture", "1.0.0"]);
    assert.notEqual(named.code, 0, "nor by its name");
    assert.match(named.out, /1\.0\.0 doesn't know backup in \.a6g\/team\.json/);
    assert.equal(w.version(), "1.1.0");
    assert.equal((await at(w, "1.1.0", ["upgrade", "fixture", "--back", "--force"])).code, 0);
    assert.equal(w.version(), "1.0.0");
    await w.close();
  });

  test("with nothing to go back to, it says so", async () => {
    const w = await world();
    release(w, "1.1.0");
    assert.match((await at(w, "1.1.0", ["upgrade", "fixture", "--back"])).out, /fixture has no upgrade to go back from/);
    await at(w, "1.1.0", ["upgrade", "fixture"]);
    rmSync(join(w.a6gHome, "versions/1.0.0"), { recursive: true });
    assert.match((await at(w, "1.1.0", ["upgrade", "fixture", "--back"])).out, /1\.0\.0 isn't installed any more/);
    await w.close();
  });
});

describe("the form of the data", () => {
  const marking = (to: number, oldest: number): DataStep => ({
    to,
    oldest,
    what: `mark${to}`,
    run: async (store) => {
      for (const t of await store.tasks.all()) await update(store.tasks, t.id, (x) => ({ ...x, [`mark${to}`]: true }));
      return 1;
    },
  });
  const by = { factory: "1.0.0", machine: "studio" };

  test("in MongoDB: one mark per team, and two machines never both move it", async () => {
    const db = await sharedMongo();
    const of = (name: string) => storeOver(db.client, { name, tasks: normalize(raw({ tasks: { store: "mongo" } }), "/x").team.tasks });
    const [store, other] = [of("fixture"), of("other")];
    await store.tasks.create(newTask({ team: "fixture", title: "One", kind: "feature", status: "approved", by: "planner" }));
    const mark = await moveForward(store, [marking(2, 1), marking(3, 1)], { form: 3, by });
    assert.deepEqual([mark.version, mark.oldest, mark.steps.map((s) => s.to)], [3, 1, [2, 3]]);
    assert.equal(await other.data.read(), null);
    // Another machine moved it while this one's step ran.
    const late: DataStep = { ...marking(4, 1), run: async () => (assert.ok(await store.data.write({ ...mark, version: 4 }, mark)), 0) };
    await assert.rejects(moveForward(store, [late], { form: 4, by }), /another machine is moving this team's data/);
    await db.close();
  });

  test("a database user that may not read the mark reads the team as before; any other failure is said", async () => {
    const failing = (code: number): Store => {
      const client = fakeMongo();
      const db = client.db("a6g");
      const refused = { findOne: async () => Promise.reject(Object.assign(new Error("refused"), { code })) };
      const limited = {
        ...client,
        db: () => ({ ...db, collection: (of: string) => (of === "data" ? { ...db.collection(of), ...refused } : db.collection(of)) }),
      };
      return storeOver(limited as unknown as MongoClientLike, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } });
    };
    assert.equal(await failing(13).data.read(), null);
    await assert.rejects(failing(91).data.read(), /refused/);
  });
  test("a new team starts in this factory's, and one with work in it isn't said to", async () => {
    const [fresh, full] = [fileStore(tmp("a6g-run-"), "fixture"), fileStore(tmp("a6g-run-"), "fixture")];
    await startIn(fresh, [marking(2, 1), marking(3, 2)], 3);
    const mark = await fresh.data.read();
    assert.deepEqual([mark?.version, mark?.oldest], [3, 2]);
    assert.throws(() => readable(mark!, 1, "1.0.0"), /1\.0\.0 reads form 1/);
    readable(mark!, 2, "1.1.0");
    await full.tasks.create(newTask({ team: "fixture", title: "One", kind: "feature", status: "approved", by: "planner" }));
    await startIn(full, [marking(2, 1)], 2);
    assert.equal(await full.data.read(), null);
    await startIn(fresh, [], 1);
    await assert.rejects(moveForward(full, [marking(3, 1)], { form: 3, by }), /no step takes the data from form 1 to 2/);
  });
});

test("no agent takes a team or the machine back", async () => {
  const home = makeRepo(raw());
  assert.deepEqual(
    await guardAll([
      bash(home, "planner", "a6g upgrade fixture --back", "refuse"),
      bash(home, "planner", "a6g versions use 1.0.0", "refuse"),
      bash(home, "planner", "a6g versions", "allow"),
    ]),
    []
  );
});
