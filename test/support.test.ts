// The support bundle (lib/support.ts) and the machine-readable status (lib/health.ts): nothing of whose factory it is
// gets into the one, and the other names what's wrong.
import { baseTeam, bash, git, guardAll, makeRepo, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeWorld, type World } from "./fake-t3.ts";
import { normalize } from "../lib/config.ts";
import { factoryWords, OwnWords, stringsIn } from "../lib/own-words.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";

const LIVE = `sk_${"live"}_${"4eC39HqLyjWDarjtT1zdp7dc"}`;
// Each kind of thing that mustn't be in one, by a word that's nowhere else.
const PLANTED = {
  team: "zebrafinch",
  title: "Quokkaworks",
  person: "Oleander",
  email: "oleander@numbat.example",
  task: "marmalade",
  body: "tungsten",
  secret: LIVE,
  folder: "pangolins",
  repository: "wombatine",
  owner: "echidnalabs",
  branch: "axolotl",
  host: "bandicoot",
  variable: "KOOKABURRA",
  value: "cassowary",
  role: "numbatkeeper",
  machine: "platypus",
};

async function world(): Promise<World & { entry(changes?: Partial<RegistryEntry>): RegistryEntry }> {
  const raw = baseTeam({
    name: PLANTED.team,
    title: PLANTED.title,
    owner: PLANTED.email,
    branch: `a6g/${PLANTED.branch}`,
    board: "tasks",
    vars: { [PLANTED.variable]: PLANTED.value },
    backup: { every: "1d", to: `~/${PLANTED.folder}` },
    watchdog: { tickEvery: "20m" },
  } as never);
  const w = await fakeWorld(raw);
  const file = join(w.a6gHome, "teams", `${PLANTED.team}.json`);
  const entry = (changes: Partial<RegistryEntry> = {}): RegistryEntry => {
    const now = { ...(JSON.parse(readFileSync(file, "utf8")) as RegistryEntry), ...changes };
    writeFileSync(file, JSON.stringify(now));
    return now;
  };
  const { tasks, backup } = normalize(raw, "/x").team;
  entry({ tasks, backup: backup as NonNullable<typeof backup> });
  return { ...w, entry };
}

describe("a support bundle", () => {
  test("has what's wrong, the versions, settings and the factory's own words, and none of what was planted", async () => {
    const w = await world();
    git(w.home, "remote", "add", "origin", `git@github.com:${PLANTED.owner}/${PLANTED.repository}.git`);
    const store = fileStore(w.run, PLANTED.team);
    const task = await store.tasks.create(
      newTask({ team: PLANTED.team, title: `Fix the ${PLANTED.task}`, kind: "bug", status: "building", by: "planner" })
    );
    await store.tasks.replace({ ...task, body: `${PLANTED.body} for ${PLANTED.person}` } as Task);
    await store.stakeholders.create({
      team: PLANTED.team,
      name: PLANTED.person,
      email: PLANTED.email,
      role: "customer",
      createdAt: "",
      updatedAt: "",
    } as never);
    const at = "2026-12-22T10:00:00.000Z";
    const path = `/Users/${PLANTED.person}/${PLANTED.folder}/x`;
    write(w.run, {
      "planner-thread": `mcp:${PLANTED.value}\n`,
      "watchdog.log": [
        `${at} started planner thread mcp:${PLANTED.value} (none recorded)`,
        `${at} planner idle (quiet 3 min); members none`,
        `${at} planner idle (quiet 3 min); members none`,
        `${at} couldn't settle who leads the team (connect ECONNREFUSED ${PLANTED.host}:27017), so nothing of the lead's work is done here`,
        `${at} notified about ${PLANTED.task}`,
        `${at} couldn't send ${PLANTED.person} by email: ${PLANTED.secret}`,
        `${at} ${PLANTED.person} said the ${PLANTED.task} at ${path} is broken`,
        `${at} ${PLANTED.secret}`,
        `    at ${path}:12:3`,
      ].join("\n"),
      "backup.json": { startedAt: at, endedAt: at, error: `ENOSPC: no space left on device, open '${path}'`, good: null },
    });
    write(w.home, {
      ".a6g/run/state/drain": `the ${PLANTED.task} broke ${PLANTED.branch}`,
      ".a6g/handoffs.json": { extends: "classic", checks: { [PLANTED.role]: { run: `scripts/${PLANTED.value}.sh`, says: PLANTED.body } } },
    });
    write(w.a6gHome, {
      "watchdog.log": `${at} watching ${PLANTED.team} failed: ENOENT: no such file or directory, open '${path}'\n${at} T3 Code hasn't answered for 12 min; restarting its service\n`,
      "doctor.json": { at, version: "0.8.37", fails: [`${PLANTED.team}: ${path} isn't there`, `${PLANTED.person} did it`], warns: [] },
    });
    // A folder of somebody's own beside the releases.
    for (const name of ["0.8.36", PLANTED.value, `0.8.35-${PLANTED.value}`])
      write(w.a6gHome, { [`versions/${name}/package.json`]: { version: "0.8.36" } });
    const out = join(w.root, "bundle.json");
    const said = await w.a6g("support", "--out", out);
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /It was sent to nobody/);
    assert.equal(statSync(out).mode & 0o777, 0o600);
    const text = readFileSync(out, "utf8");
    for (const [kind, word] of Object.entries(PLANTED)) assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `${kind} is in it: ${text.split("\n").find((line) => line.toLowerCase().includes(word.toLowerCase()))}`); // prettier-ignore
    for (const own of [w.root, w.home, "/Users/", process.env.USER ?? "nobody-here"]) assert.ok(!text.includes(own), `${own} is in it`);

    const bundle = JSON.parse(text);
    assert.deepEqual(bundle.factory.installed.map((one: { version: string }) => one.version), ["0.8.36"]); // prettier-ignore
    const [mine] = bundle.teams;
    assert.equal(mine.team, "team 1");
    assert.deepEqual(mine.watchdog.said, [
      `${at} started planner thread … (none recorded)`,
      `${at} planner idle (quiet 3 min); members none (2 times)`,
      `${at} couldn't settle who leads the team (… (ECONNREFUSED)), so nothing of the lead's work is done here`,
      `${at} notified about …`,
      `${at} couldn't send … by …: …`,
    ]);
    assert.equal(mine.watchdog.leftOut, 3);
    assert.deepEqual(bundle.watchdog.said, [`${at} watching … failed: … (ENOENT)`, `${at} T3 Code hasn't answered for 12 min; restarting its service`]);
    assert.deepEqual(mine.graph, {
      store: "files",
      form: 1,
      counts: { tasks: 1, requests: 0, stakeholders: 1, cycles: 0, controls: 0, decisions: 0 },
      status: { building: 1 },
      kind: { bug: 1 },
    });
    assert.deepEqual(
      [mine.settings.name, mine.settings.board, mine.settings.backup, mine.settings.watchdog],
      ["(set)", "tasks", { every: "1d", to: "(set)" }, { tickEvery: "20m" }]
    );
    assert.deepEqual(mine.settings.vars, { "(name 1)": "(set)" });
    assert.equal(mine.handoffs.extends, "classic");
    const wrong = bundle.wrong.map((one: { team: string | null; what: string }) => `${one.team ?? "machine"}: ${one.what}`);
    for (const one of ["machine: doctor", "team 1: backup", "team 1: merges-held"]) assert.ok(wrong.includes(one), wrong.join(", "));
    assert.equal(mine.backup.error, "… (ENOSPC)");
    assert.match((await w.a6g("support", "--out", out)).out, /bundle\.json is there already/);
    // Left to itself it goes with the factory's own files.
    await w.a6g("support");
    assert.equal(readdirSync(join(w.a6gHome, "support")).length, 1);
    await w.close();
  });

  test("a sentence is known by the factory's own words alone, whatever is in its gaps", () => {
    const words = new OwnWords(
      stringsIn(
        "const re = /[\"`'/]/; log(`couldn't read ${what}: ${why.split('`')[0]}`); // it's `not` one\nsay(\"the whole of it, as it is\"); x(`${a} ${b}`);"
      )
    );
    assert.equal(words.say("couldn't read Dana's list: EACCES at /Users/dana"), "couldn't read …: … (EACCES)");
    assert.equal(words.say("the whole of it, as it is"), "the whole of it, as it is");
    assert.equal(words.say("Dana Ruiz"), null, "a sentence that's all gaps isn't one");
    assert.equal(words.say("couldn't read Dana's list"), null);
    // The factory's own, from its source: enough of what it logs is known.
    const own = factoryWords();
    assert.equal(own.say("T3 Code hasn't answered for 40 min; restarting its service"), "T3 Code hasn't answered for 40 min; restarting its service");
    assert.equal(own.say("sent Dana by slack"), null, "too few words of its own to be sure of");
  });
});

test("a name in capitals, a bare number and half an address aren't shown; a code, a count and a version are, where one belongs", () => {
  const words = factoryWords();
  for (const private_ of ["EGRETWING", "ESTHER", "441729", "17", "192.168.71", "10.0.12", "$name"]) {
    assert.equal(words.say(`notified about ${private_}`), "notified about …", private_);
    assert.equal(words.gap(private_), "…");
  }
  const known = new OwnWords(
    stringsIn(
      "x(`it went wrong ${n} times (lease ${l})`, `that goes on with Anything Factory ${v}`, `it couldn't be written: ${e}`, `${n} tasks are still open`);"
    )
  );
  for (const line of [
    "it went wrong 12 times (lease 4)",
    "that goes on with Anything Factory 0.8.37",
    "it couldn't be written: ENOSPC",
    "it couldn't be written: EADDRINUSE",
    "3 tasks are still open",
  ])
    assert.equal(known.say(line), line);
  assert.equal(known.say("that goes on with Anything Factory 192.168.71"), "that goes on with Anything Factory …");
  assert.equal(known.say("it couldn't be written: EGRETWING"), "it couldn't be written: …");
});

describe("a6g status --json", () => {
  test("says what's wrong by name, and its exit says whether anything is", async () => {
    const w = await world();
    write(w.run, { "planner-thread": "t\n" });
    w.entry({ backup: { everyMin: 60, keep: 1, to: null } });
    const look = async () => {
      const said = await w.a6g("status", "--json");
      const health = JSON.parse(said.out);
      return { code: said.code, health, wrong: health.wrong.map((one: { what: string }) => one.what) as string[] };
    };
    write(w.home, { ".a6g/run/state/drain": "the build is broken\n" });
    write(w.run, {
      "backup.json": {
        startedAt: "2026-12-01T00:00:00.000Z",
        endedAt: "2026-12-01T00:00:00.000Z",
        error: null,
        good: { at: "2026-12-01T00:00:00.000Z", file: "x", sha256: "" },
      },
    });
    const bad = await look();
    assert.equal(bad.code, 1);
    assert.ok(bad.wrong.includes("merges-held") && bad.wrong.includes("backup"), bad.wrong.join());
    assert.deepEqual(bad.health.teams.map((t: { name: string; state: string; part: string }) => [t.name, t.state, t.part]), [[PLANTED.team, "active", "lead"]]); // prettier-ignore
    // The watchdog isn't installed in this machine of the test's: with nothing to look after the teams, it's down.
    assert.equal(bad.health.status, "down");
    assert.ok(bad.wrong.includes("watchdog"));
    write(w.a6gHome, { ".t3-down-since": "2026-12-22T00:00:00.000Z" });
    assert.ok((await look()).wrong.includes("t3-down"));
    // Paused, its merges and planner are nobody's worry; its store is.
    rmSync(join(w.run, "planner-thread"));
    write(w.run, { paused: "x", "data.json": { version: 9, oldest: 9, steps: [] } });
    const paused = (await look()).wrong;
    assert.ok(!paused.includes("planner") && !paused.includes("merges-held") && paused.includes("store"), paused.join());
    await w.close();
  });

  test("says so of a team that looks at work and isn't: backups that never worked, merges that never left, a planner that stopped or waits", async () => {
    const w = await world();
    try {
      write(w.run, { "planner-thread": "mcp:p\n" });
      const said = async (): Promise<string> => {
        const { wrong } = JSON.parse((await w.a6g("status", "--json")).out) as { wrong: { team: string | null; what: string; says: string }[] };
        return wrong.flatMap((one) => (one.team ? `${one.what}: ${one.says}` : [])).join("\n");
      };
      const now = new Date().toISOString();
      const old = new Date(Date.now() - 5 * 86_400_000).toISOString();
      w.show({ status: "idle", updatedAt: now, pendingRequestCount: 0 });
      assert.equal(await said(), "backup: team.json asks for backups, and none was made yet");
      assert.match((await w.a6g("status", PLANTED.team)).out, /not backed up yet, though team\.json asks for it/);
      const backup = async (record: Record<string, unknown>): Promise<string> => {
        write(w.run, { "backup.json": { startedAt: now, endedAt: now, error: null, good: null, ...record } });
        return said();
      };
      const good = (at: string) => ({ at, file: "x", sha256: "" });
      assert.equal(await backup({ endedAt: null }), "", "the first is being made");
      assert.equal(await backup({ startedAt: old, endedAt: null }), "backup: its backup stopped before it was done, and there's no good one");
      assert.equal(await backup({ startedAt: old, endedAt: null, good: good(old) }), "backup: its backup stopped before it was done");
      assert.equal(await backup({ good: good(old) }), "backup: its backup is overdue");
      assert.equal(await backup({ good: good(now) }), "");

      write(w.run, { "unpushed.json": [{ ids: ["1"], branch: "a6g/b1-x", sha: "abc", tip: "abc" }] });
      assert.match(await said(), /^merges-waiting: 1 of its merges hasn't reached the remote, or its tasks are still open: a6g merge --push/);
      rmSync(join(w.run, "unpushed.json"));

      for (const [status, words] of [
        ["failed", "failed"],
        ["cancelled", "was cancelled"],
        ["interrupted", "was interrupted"],
      ]) {
        w.show({ status, updatedAt: old, pendingRequestCount: 0 });
        assert.equal(await said(), `planner: its planner's last turn ${words}`);
      }
      w.show({ status: "waiting", updatedAt: old, pendingRequestCount: 3 });
      assert.equal(await said(), "planner: its planner waits for an answer in T3 Code");
      w.show({ status: "waiting", updatedAt: now, pendingRequestCount: 3 });
      assert.equal(await said(), "", "it only just asked");

      write(w.run, { "upgrade.json": { from: "0.8.36", to: "0.8.37", at: old, doneAt: null, backup: null } });
      assert.equal(await said(), `upgrade: its upgrade to 0.8.37 never finished: a6g upgrade ${PLANTED.team} 0.8.37 goes on`);
    } finally {
      await w.close();
    }
  });

  test("with nothing wrong it's ok, and exits 0", async () => {
    const { machine } = await import("./helpers.ts");
    const { a6g } = await import("./helpers.ts");
    const m = machine();
    const said = await a6g(["status", "--json"], { env: m.env, cwd: m.root });
    const health = JSON.parse(said.out);
    assert.deepEqual([said.code, health.status, health.wrong, health.teams], [0, "ok", [], []]);
    assert.equal(existsSync(join(m.a6gHome, "teams")), false, "and it made nothing");
  });
});

test("no agent makes one", async () => {
  const home = makeRepo();
  assert.deepEqual(
    await guardAll([bash(home, "planner", "a6g support --out /tmp/x.json", "refuse"), bash(home, "planner", "a6g status --json", "allow")]),
    []
  );
});
