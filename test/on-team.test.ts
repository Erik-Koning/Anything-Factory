// The machines a team runs on, as each says so in the team's store: who has a name there, and who leads.
import { atTerminal, git, ROOT, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeMongo } from "./fake-mongo.ts";
import { type Machine, type Pair, pair, raw } from "./pair.ts";
import { isThisMachine, MACHINE_FILE, machineNames, namesTaken } from "../lib/machine.ts";
import { PACKAGE } from "../lib/paths.ts";
import { subscriptionsControl } from "../lib/tasks/controls.ts";
import type { Lease } from "../lib/tasks/lead.ts";
import { type MongoClientLike, storeOver } from "../lib/tasks/mongo.ts";
import { heardWords, leadUnanswered, nameHolder, type TeamMachine, twinOf, whoLeads } from "../lib/tasks/on-team.ts";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const ID = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;
const on = (n: number, name: string, more: Partial<TeamMachine> = {}): TeamMachine => ({
  ...{ team: "shop", machine: ID(n), name, formerly: [], part: "lead", since: ago(100), seen: ago(0), factory: "0.10.0" },
  ...more,
});

describe("what the records say", () => {
  test("a name is its machine's for thirty days after it was last heard from, one it had too", () => {
    const me = { machine: ID(1), name: "studio" };
    const holder = (...machines: TeamMachine[]) => nameHolder(machines, me, NOW)?.machine ?? null;
    assert.equal(holder(on(1, "studio")), null, "its own record");
    assert.equal(holder(on(2, "studio", { seen: ago(29 * 24) })), ID(2));
    assert.equal(holder(on(2, "studio", { seen: ago(31 * 24) })), null);
    assert.equal(holder(on(2, "attic", { formerly: ["studio"] }), on(3, "studio")), ID(3), "whoever has it now, first");
    assert.equal(holder(on(2, "attic", { formerly: ["studio"] })), ID(2));
  });

  test("who leads is the lease's to say, then team.json's, then the record's: the first there, before one that's quiet", () => {
    const lease = { number: 2, machine: "mini", beat: 1, at: "", since: "", by: "command", from: null } as Lease;
    const both = [on(1, "attic", { formerly: ["studio"], since: ago(50) }), on(2, "mini", { since: ago(60) })];
    const said = (lead: string | null, machines: TeamMachine[], held: Lease | null = null) => {
      const found = whoLeads({ lead }, machines, held, NOW);
      return found && [found.name, found.machine, found.by];
    };
    assert.deepEqual(said("studio", both, lease), ["mini", ID(2), "lease"]);
    assert.deepEqual(said("studio", both, { ...lease, ended: true }), ["attic", ID(1), "team.json"], "by the name it had");
    assert.deepEqual(said("cellar", both), ["cellar", null, "team.json"], "one with an older factory has no record");
    assert.deepEqual(said(null, both), ["mini", ID(2), "record"]);
    assert.deepEqual(said(null, [both[0] as TeamMachine, on(2, "mini", { since: ago(60), seen: ago(30) })]), ["attic", ID(1), "record"]);
    assert.deepEqual(said(null, [on(3, "loft", { part: "worker" })]), null);
    assert.equal(said(null, []), null);
  });

  test("a lead that no machine on record answers to is said, with what to do; one that had the name answers to it", () => {
    const lease = { number: 2, machine: "studio", beat: 1, at: "", since: "", by: "command", from: null } as Lease;
    const said = (lead: string | null, machines: TeamMachine[], held: Lease | null = null) => leadUnanswered("shop", { lead }, machines, held);
    const words = said("studio", [on(2, "mini", { part: "worker" }), on(1, "attic")]) ?? "";
    assert.match(
      words,
      /team\.json names studio as shop's lead \(tasks\.lead\), and no machine on record answers to that name \(attic and mini are on it\)/
    );
    assert.match(words, /If studio is called something else now, .* a6g register on each machine\. .* a6g upgrade shop there\.$/);
    assert.equal(said("studio", [on(1, "attic", { formerly: ["studio"] })]), null, "by the name it had");
    assert.equal(said("mini", [on(2, "mini", { seen: ago(72) })]), null, "a quiet one is there all the same");
    assert.equal(said(null, [on(1, "attic")]), null, "a team that names none");
    assert.equal(said("studio", []), null, "a store without records says nothing");
    // A machine that took over leads by its lease, whatever the file says; one that was let go is no word of that.
    assert.equal(said("studio", [on(2, "mini")], lease), null);
    assert.notEqual(said("studio", [on(2, "mini")], { ...lease, ended: true }), null);
  });

  test("another Mac with this one's id is told by its host, and by a record this one didn't write", () => {
    const mine = { machine: ID(1), host: "studio.local", wrote: ago(0.02) };
    const twin = (record: Partial<TeamMachine>, me = mine) => twinOf([on(1, "studio", { host: "loft.local", ...record })], me, NOW)?.host ?? null;
    assert.equal(twin({}), "loft.local");
    assert.equal(twin({ host: "studio.local" }), null, "its own");
    assert.equal(twin({ seen: mine.wrote }), null, "its own, from before its host was called something else");
    assert.equal(twin({ seen: ago(1) }), null, "one that has stopped: this Mac was set up from it");
    assert.equal(twin({ machine: ID(2) }), null, "another machine");
    const { host: _none, ...older } = on(1, "studio");
    assert.equal(twinOf([older], mine, NOW), null, "a record from before hosts were kept says nothing");
  });

  test("a quiet machine is said to be", () => {
    assert.equal(heardWords(on(1, "a", { seen: ago(1 / 60) }), NOW), "heard from 1 minute ago");
    assert.equal(heardWords(on(1, "a", { seen: ago(5) }), NOW), "heard from 5 hours ago");
    assert.equal(heardWords(on(1, "a", { seen: ago(72) }), NOW), "not heard from for 3 days");
  });
});

test("a name this machine had is another's on the teams where that one has it now, and still its own elsewhere", () => {
  writeFileSync(MACHINE_FILE, JSON.stringify({ name: "attic", formerly: ["studio", "den"] }));
  namesTaken("shop", ["studio", "mini"]);
  assert.deepEqual([isThisMachine("studio", "shop"), isThisMachine("den", "shop"), isThisMachine("attic", "shop")], [false, true, true]);
  assert.deepEqual([isThisMachine("studio", "blog"), isThisMachine("studio")], [true, true]);
  assert.deepEqual(machineNames("shop"), ["attic", "den"]);
  // The other has gone, or is called something else: the name is this one's again.
  namesTaken("shop", ["mini"]);
  assert.equal(isThisMachine("studio", "shop"), true);
});

test("the store keeps a record per team and machine; one that may not be read is none", async () => {
  const client = fakeMongo();
  const at = (team: string, over: MongoClientLike = client) =>
    storeOver(over, { name: team, tasks: { store: "mongo", database: "a6g", lead: null } }).machines;
  await at("shop")?.put(on(1, "studio"));
  await at("shop")?.put(on(1, "attic"));
  await at("blog")?.put(on(1, "attic", { team: "blog" }));
  assert.deepEqual(
    (await at("shop")?.all())?.map((m) => [m.team, m.machine, m.name]),
    [["shop", ID(1), "attic"]]
  );
  await at("shop")?.remove(ID(1));
  assert.deepEqual([(await at("shop")?.all())?.length, (await at("blog")?.all())?.length], [0, 1]);
  const refused = Object.assign(new Error("not authorized"), { code: 13 });
  const shut: MongoClientLike = {
    ...client,
    db: (name) => ({
      collection: (c) =>
        c === "machines" ? { ...client.db(name).collection(c), find: () => ({ toArray: () => Promise.reject(refused) }) } : client.db(name).collection(c),
    }),
  };
  assert.deepEqual(await at("shop", shut)?.all(), []);
});

// Two machines that each run the team, whose team.json names no lead.
describe("a team that names no lead", { timeout: 600_000 }, () => {
  const withPair = (body: (p: Pair) => Promise<void>) => async (): Promise<void> => {
    const p = await pair(raw({ tasks: { store: "mongo" } }));
    try {
      for (const m of [p.studio, p.mini]) {
        const { worker: _worker, standsBy: _standsBy, ...entry } = m.entry();
        write(m.a6gHome, { "teams/fixture.json": { ...entry, tasks: { store: "mongo", database: "a6g", lead: null } } });
        mkdirSync(join(m.a6gHome, "versions"), { recursive: true });
        symlinkSync(ROOT, join(m.a6gHome, "versions", PACKAGE.version));
      }
      await body(p);
    } finally {
      await p.close();
    }
  };
  const watch = async (m: Machine): Promise<void> => {
    const said = await m.a6g("watchdog");
    assert.equal(said.code, 0, said.out);
  };
  const records = async (p: Pair): Promise<string[]> => ((await p.store.machines?.all()) ?? []).map((m) => `${m.name} ${m.part}`).sort();
  const lines = (m: Machine, words: RegExp): number =>
    m
      .log()
      .split("\n")
      .filter((line) => words.test(line)).length;

  test(
    "is led by the first machine on record; another that registers is refused, with how to join as a worker",
    withPair(async (p) => {
      // Registered before there were records: its next run puts it there, and nobody has to do anything.
      await watch(p.studio);
      assert.deepEqual(await records(p), ["studio lead"]);
      const left = await p.mini.a6g("unregister", "fixture");
      assert.equal(left.code, 0, left.out);
      const refused = await p.mini.a6g("register");
      assert.notEqual(refused.code, 0, refused.out);
      assert.match(refused.out, /studio leads fixture already \(heard from \d+ minutes? ago\), and with two leads both would merge/);
      assert.match(refused.out, /name studio as "lead" in tasks, set push .*a6g register on studio, and a6g register --worker here/);
      assert.match(refused.out, /a6g unregister fixture on studio first/);
      assert.match(refused.out, /gone for good: a6g register --force here/);
      assert.equal(existsSync(join(p.mini.a6gHome, "teams/fixture.json")), false);
      assert.deepEqual(await records(p), ["studio lead"]);
      // The one that leads registers again as often as it likes.
      const again = await p.studio.a6g("register");
      assert.equal(again.code, 0, again.out);

      // With the lead named, it joins as a worker, and is off the record once it's unregistered.
      for (const m of [p.studio, p.mini]) {
        write(m.home, { ".a6g/team.json": raw({ tasks: { store: "mongo", lead: "studio" } }) });
        git(m.home, "commit", "-qam", "studio leads");
        const joined = await m.a6g("register", ...(m === p.mini ? ["--worker"] : []));
        assert.equal(joined.code, 0, joined.out);
      }
      assert.deepEqual(await records(p), ["mini worker", "studio lead"]);
      assert.equal((await p.mini.a6g("unregister", "fixture")).code, 0);
      assert.deepEqual(await records(p), ["studio lead"]);
      assert.equal((await p.studio.a6g("unregister", "fixture")).code, 0);
      assert.deepEqual(await records(p), []);
    })
  );

  test(
    "one whose lead is gone for good is led from another with --force, which says so",
    withPair(async (p) => {
      // Each with its own subscriptions: one account of studio's is mini's too, by another name.
      const login = (m: Machine, name: string, id: string) => ({ name, login: id, email: null, configDir: join(m.root, "logins", name) });
      write(p.studio.a6gHome, { "subscriptions.json": [login(p.studio, "work", "account-1"), login(p.studio, "spare", "account-2")] });
      write(p.mini.a6gHome, { "subscriptions.json": [login(p.mini, "office", "account-1"), login(p.mini, "spare", "account-9")] });
      await p.store.controls.create(subscriptionsControl("fixture", "cli", { role: null, use: ["spare"] }));
      await watch(p.studio);
      await p.studio.a6g("subscriptions", "use", "fixture", "work");
      await watch(p.studio);
      await p.store.machines?.remove(JSON.parse(readFileSync(join(p.studio.a6gHome, "machine.json"), "utf8")).id);
      await p.store.machines?.put({ ...on(1, "studio"), team: "fixture", seen: new Date(Date.now() - 3 * 86_400_000).toISOString() });
      await p.mini.a6g("unregister", "fixture");
      assert.match((await p.mini.a6g("register")).out, /studio leads fixture already \(not heard from for 3 days\)/);
      const forced = await p.mini.a6g("register", "--force");
      assert.equal(forced.code, 0, forced.out);
      assert.match(forced.out, /studio is taken off fixture's list of machines/);
      assert.deepEqual(await records(p), ["mini lead"]);
      // It has the lead now, as after a take-over: on the subscriptions studio last had it on, not on what was asked before.
      assert.match(forced.out, /Its members run on office here, as on studio\./);
      const started = await p.mini.a6g("start", "fixture");
      assert.equal(started.code, 0, started.out);
      await watch(p.mini);
      assert.deepEqual(JSON.parse(readFileSync(join(p.mini.a6gHome, "subscriptions/use.json"), "utf8")), { fixture: { "*": ["office"] } });
    })
  );

  test(
    "two that lead it already both go on, and the second is told, once a day; it doesn't start again until that's settled",
    withPair(async (p) => {
      await watch(p.studio);
      await watch(p.mini);
      assert.deepEqual(await records(p), ["mini lead", "studio lead"]);
      const told = /studio leads fixture already \(heard from .*\), and with two leads both would merge/;
      assert.equal(lines(p.mini, told), 1, p.mini.log());
      await watch(p.studio);
      await watch(p.mini);
      assert.deepEqual([lines(p.studio, /with two leads/), lines(p.mini, told)], [0, 1]);
      assert.equal(existsSync(join(p.mini.run, "paused")), false, "it isn't stopped");
      const start = await p.mini.a6g("start", "fixture");
      assert.notEqual(start.code, 0);
      assert.match(start.out, told);
      const first = await p.studio.a6g("start", "fixture");
      assert.equal(first.code, 0, first.out);
      // Whichever holds the lease leads, whoever was there first.
      const at = new Date().toISOString();
      await p.store.lead?.swap({ number: 1, machine: "mini", beat: 1, at, since: at, by: "start", from: null }, null);
      write(p.studio.run, { ".stamp-on-team": "" });
      await watch(p.studio);
      assert.equal(lines(p.studio, /mini leads fixture already/), 0, "said already today");
      assert.match((await p.studio.a6g("start", "fixture")).out, /mini leads fixture already/);
    })
  );

  test(
    "a second machine with the name of one that's on it is refused at register, at start and at a rename",
    withPair(async (p) => {
      write(p.mini.a6gHome, { "machine.json": { name: "studio" } });
      await watch(p.studio);
      const why = /another machine of fixture is called studio \(heard from .*so two can't share one/;
      const start = await p.mini.a6g("start", "fixture");
      assert.notEqual(start.code, 0);
      assert.match(start.out, why);
      assert.match(start.out, /a6g connect mongo --machine <name>/);
      const refused = await p.mini.a6g("register");
      assert.notEqual(refused.code, 0);
      assert.match(refused.out, why);
      await watch(p.mini);
      assert.equal(lines(p.mini, why), 1, "and one that runs already hears of it");

      const rename = (m: Machine, name: string) => atTerminal(["connect", "mongo", "--machine", name], { cwd: m.home, env: m.env });
      const taken = await rename(p.mini, "studio");
      assert.notEqual(taken.code, 0, taken.out);
      assert.match(taken.out, why);
      const renamed = await rename(p.mini, "attic");
      assert.equal(renamed.code, 0, renamed.out);
      // What's called studio on this team is the other from now on, though this machine was called that too.
      await watch(p.mini);
      const file = JSON.parse(readFileSync(join(p.mini.a6gHome, "machine.json"), "utf8")) as { name: string; formerly: string[]; taken: unknown };
      assert.deepEqual([file.name, file.formerly, file.taken], ["attic", ["studio"], { fixture: ["studio"] }]);
    })
  );

  test(
    "two Macs with one id don't take turns with its record: the second says so, and starts nothing by hand",
    withPair(async (p) => {
      const all = async (): Promise<TeamMachine[]> => (await p.store.machines?.all()) ?? [];
      await watch(p.studio);
      const [own] = await all();
      assert.equal(own?.host, hostname());
      // What a Mac set up from a copy of this one's ~/.a6g writes.
      const copy = { ...(own as TeamMachine), host: "loft.local", seen: new Date().toISOString() };
      await p.store.machines?.put(copy);
      await watch(p.studio);
      const why = /another Mac runs fixture as this one does \(its host is loft\.local, heard from 0 minutes ago\)/;
      assert.equal(lines(p.studio, why), 1, p.studio.log());
      assert.match(p.studio.log(), /a6g watchdog remove/);
      assert.deepEqual(await all(), [copy], "the record stays whose it is");
      const start = await p.studio.a6g("start", "fixture");
      assert.notEqual(start.code, 0);
      assert.match(start.out, why);
      // The copy has stopped: the record is this one's again.
      await p.store.machines?.put({ ...copy, seen: new Date(Date.now() - 20 * 60_000).toISOString() });
      await watch(p.studio);
      assert.equal((await all())[0]?.host, hostname());
    })
  );

  test(
    "one that's gone for good is taken off the team's list at another's terminal; one that still runs, or leads, isn't",
    withPair(async (p) => {
      await watch(p.studio);
      await watch(p.mini);
      const off = (from: Machine, name: string) => from.a6g("unregister", "fixture", "--machine", name);
      const no = async (from: Machine, name: string, why: RegExp) => {
        const said = await off(from, name);
        assert.notEqual(said.code, 0);
        assert.match(said.out, why);
      };
      await no(p.studio, "mini", /mini was heard from 0 minutes ago.*On it: a6g unregister fixture/);
      await no(p.studio, "attic", /no machine of fixture is called attic \((mini, studio|studio, mini)\)/);
      await no(p.studio, "studio", /studio is this machine/);
      const long = new Date(Date.now() - 3 * 86_400_000).toISOString();
      for (const machine of (await p.store.machines?.all()) ?? []) await p.store.machines?.put({ ...machine, seen: long });
      await no(p.mini, "studio", /studio leads fixture/);
      const gone = await off(p.studio, "mini");
      assert.equal(gone.code, 0, gone.out);
      assert.deepEqual(await records(p), ["studio lead"]);
    })
  );

  test(
    "a database user that may not write the records stops nothing, and it's said once",
    withPair(async (p) => {
      const refuse = (request: { collection: string; op: string }): void => {
        if (request.collection === "machines" && request.op === "updateOne") throw Object.assign(new Error("not authorized on a6g"), { code: 13 });
      };
      p.db.gate = refuse;
      await watch(p.studio);
      await watch(p.studio);
      assert.equal(lines(p.studio, /may not write which machines run the team/), 1, p.studio.log());
      assert.deepEqual(await records(p), []);
      assert.match(p.studio.log(), /planner started|starting|started/);
    })
  );
});

test("a lead renamed by a factory that kept no former names is said by a6g status and a6g doctor on every machine, until it's settled", async () => {
  const p = await pair(raw({ tasks: { store: "mongo", lead: "studio" } }));
  try {
    const named = (lead: string): void => {
      for (const m of [p.studio, p.mini]) {
        const { standsBy: _standsBy, ...entry } = m.entry();
        write(m.a6gHome, { "teams/fixture.json": { ...entry, tasks: { store: "mongo", database: "a6g", lead } } });
      }
    };
    const said = async (): Promise<boolean[]> => {
      const out: boolean[] = [];
      for (const m of [p.studio, p.mini]) assert.equal((await m.a6g("watchdog")).code, 0);
      for (const m of [p.studio, p.mini])
        for (const command of ["status", "doctor"])
          out.push(/names studio as fixture's lead .*no machine on record answers/.test((await m.a6g(command)).out));
      return out;
    };
    named("studio");
    assert.deepEqual(await said(), [false, false, false, false]);
    write(p.studio.a6gHome, { "machine.json": { name: "attic" } });
    const all = (await p.store.machines?.all()) ?? [];
    for (const m of all) await p.store.machines?.remove(m.machine);
    assert.deepEqual(await said(), [true, true, true, true]);
    named("attic");
    assert.deepEqual(await said(), [false, false, false, false]);
  } finally {
    await p.close();
  }
});
