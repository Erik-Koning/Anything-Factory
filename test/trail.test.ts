// The audit trail (lib/tasks/trail.ts, lib/trail.ts, a6g audit): what's done goes in where it's done, in both stores,
// and whatever is done to the trail afterwards is found. Writing it never fails what it records.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeMongo } from "./fake-mongo.ts";
import { a6g, baseTeam, bash, commit, git, holds, machine, makeRepo, tmp, tool, write } from "./helpers.ts";
import { NAME, world } from "./release-world.ts";
import { fileStore, fileTrail, privateDir } from "../lib/tasks/files.ts";
import { storeOver, trailOver } from "../lib/tasks/mongo.ts";
import { pauseControl } from "../lib/tasks/controls.ts";
import { newTask, OPERATOR } from "../lib/tasks/model.ts";
import { openStore, type Store, update } from "../lib/tasks/store.ts";
import {
  actorOf,
  canonical,
  chained,
  checkExport,
  checkTrail,
  closeOf,
  csvHead,
  csvLine,
  digest,
  entryHash,
  everyEntry,
  letGo,
  recorded,
  reportWords,
  type TrailEntry,
  type TrailEvent,
  trailEvent,
  type TrailStore,
  type Written,
} from "../lib/tasks/trail.ts";
import { checkTeamTrail, flushNotes, noteTrail, noteRules, tendTrail, withTrail } from "../lib/trail.ts";

const event = (does: string, at?: string): TrailEvent => trailEvent({ who: "operator", where: "machine:studio", does, ...(at ? { at } : {}) });
const events = (n: number, from = 0): TrailEvent[] =>
  Array.from({ length: n }, (_, i) => event(`thing.${from + i + 1}`, new Date(Date.UTC(2026, 0, 1 + from + i)).toISOString()));
const kinds = async (trail: TrailStore, chain = "shop"): Promise<string[]> => (await checkTrail(chain, trail)).problems.map((p) => `${p.kind} ${p.seq}`);
const all = async (trail: TrailStore): Promise<TrailEntry[]> => {
  const out: TrailEntry[] = [];
  for await (const entry of everyEntry(trail)) out.push(entry);
  return out;
};

test("a value's text and hash don't depend on the order its fields came in", () => {
  assert.equal(canonical({ b: 1, a: [{ d: undefined, c: null }] }), '{"a":[{"c":null}],"b":1}');
  assert.equal(digest({ a: 1, b: { c: 2, d: 3 } }), digest({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(digest({ a: "1" }), digest({ a: 1 }));
});

test("who did it, from how the task graph writes it: ids and roles, never a name", () => {
  assert.deepEqual(["operator", "builder", "merge-queue", "watchdog", "machine:studio", "web:s3", "dispatcher"].map(actorOf), [
    "operator",
    "role:builder",
    "code:merge-queue",
    "code:watchdog",
    "machine:studio",
    "web:s3",
    "code:dispatcher",
  ]);
});

// An entry as it's hashed: without the key a database gives it.
const bare = (entry: TrailEntry): TrailEntry => {
  const { _id, ...rest } = entry as TrailEntry & { _id?: string };
  return rest;
};

// Each store, and how someone with its files or its database would tamper with it.
const STORES = {
  files: () => {
    const run = join(tmp(), "shop");
    mkdirSync(run);
    const file = join(run, "trail.jsonl");
    const lines = (): string[] => readFileSync(file, "utf8").split("\n").filter(Boolean);
    const put = (list: string[]): void => writeFileSync(file, list.map((line) => `${line}\n`).join(""));
    return {
      trail: fileTrail(run, "shop"),
      change: (seq: number, change: (e: TrailEntry) => TrailEntry) =>
        put(lines().map((line) => ((JSON.parse(line) as TrailEntry).seq === seq ? JSON.stringify(change(JSON.parse(line) as TrailEntry)) : line))),
      remove: (...seqs: number[]) => put(lines().filter((line) => !seqs.includes((JSON.parse(line) as TrailEntry).seq))),
      swap: (a: number, b: number) => {
        const list = lines();
        [list[a - 1], list[b - 1]] = [list[b - 1] as string, list[a - 1] as string];
        put(list);
      },
      swapped: ["reordered 2"],
    };
  },
  mongo: () => {
    const client = fakeMongo();
    const docs = client.db("a6g").collection("trail");
    const at = async (seq: number) => (await docs.findOne({ _id: `shop:${seq}` })) as unknown as TrailEntry & { _id: string };
    const change = async (seq: number, how: (e: TrailEntry) => TrailEntry) =>
      void (await docs.replaceOne({ _id: `shop:${seq}` }, { ...how(await at(seq)), _id: `shop:${seq}` }));
    return {
      trail: trailOver(client.db("a6g"), "shop"),
      change,
      remove: async (...seqs: number[]) => {
        for (const seq of seqs) await docs.deleteOne({ _id: `shop:${seq}` });
      },
      // In a database an entry's place is its number, so moving two is changing both.
      swap: async (a: number, b: number) => {
        const [one, two] = [await at(a), await at(b)];
        await change(a, () => ({ ...two, seq: a }));
        await change(b, () => ({ ...one, seq: b }));
      },
      swapped: ["changed 2", "changed 3"],
    };
  },
} as const;

for (const [kind, make] of Object.entries(STORES))
  describe(`a trail in ${kind}`, () => {
    test("is one chain: each entry carries the hash of the one before", async () => {
      const { trail } = make();
      assert.deepEqual((await checkTrail("shop", trail)).problems, []);
      await trail.append(events(3));
      await trail.append(events(2, 3));
      const list = await all(trail);
      assert.deepEqual(
        list.map((e) => e.seq),
        [1, 2, 3, 4, 5]
      );
      for (const [i, e] of list.entries()) assert.equal(e.prev, list[i - 1]?.hash ?? "");
      assert.equal(await trail.has(list[2]?.id ?? ""), true);
      assert.equal(await trail.has("nothing"), false);
      const report = await checkTrail("shop", trail);
      assert.deepEqual([report.entries, report.from, report.to, report.problems], [5, 1, 5, []]);
      assert.match(reportWords(report).join("\n"), /5 entries, 1 to 5.*\n.*none was changed, taken out, moved or cut off/);
    });

    test("an entry changed is found, and one changed with its own hash made again", async () => {
      const { trail, change } = make();
      await trail.append(events(5));
      await change(3, (e) => ({ ...e, who: "person:somebody" }));
      assert.deepEqual(await kinds(trail), ["changed 3"]);
      const [, second] = await all(trail);
      await change(3, (e) => chained("shop", second as TrailEntry, { ...e, who: "person:somebody" }));
      assert.deepEqual(await kinds(trail), ["changed 3"], "the next one was written after another");
    });

    test("one or several taken out are found, whichever", async () => {
      for (const [gone, found] of [
        [[3], ["removed 3"]],
        [
          [2, 3, 5],
          ["removed 2", "removed 5"],
        ],
        [[1], ["removed 1"]],
        [[1, 2], ["removed 1"]],
      ] as const) {
        const { trail, remove } = make();
        await trail.append(events(6));
        await remove(...gone);
        assert.deepEqual(await kinds(trail), found);
      }
    });

    test("two that changed places are found", async () => {
      const { trail, swap, swapped } = make();
      await trail.append(events(4));
      await swap(2, 3);
      assert.deepEqual(await kinds(trail), swapped);
    });

    test("one cut short is found, all of it gone too, and writing on doesn't hide it", async () => {
      const { trail, remove } = make();
      await trail.append(events(6));
      await remove(5, 6);
      assert.deepEqual(await kinds(trail), ["cut 6"]);
      await trail.append(events(1, 6));
      assert.deepEqual(await kinds(trail), ["removed 5"]);
      await remove(1, 2, 3, 4, 7);
      assert.deepEqual(await kinds(trail), ["cut 7"]);
    });

    test("several writers at once make one chain with everything in it", async () => {
      const { trail } = make();
      await Promise.all([0, 1, 2, 3].map((i) => trail.append(events(5, i * 5))));
      const report = await checkTrail("shop", trail);
      assert.deepEqual([report.entries, report.problems], [20, []]);
      assert.equal(new Set((await all(trail)).map((e) => e.does)).size, 20);
    });

    test("what's older than it's kept is let go from the front, and the trail says so and still holds", async () => {
      const { trail, remove } = make();
      await trail.append(events(10));
      const how = { who: "code:watchdog", for: null, where: "machine:studio", detail: "older than 30 days", before: null, commit: null, map: null };
      assert.equal(await letGo(trail, "2026-01-05", how), 4);
      const report = await checkTrail("shop", trail);
      assert.deepEqual([report.from, report.to, report.letGo?.to, report.problems], [5, 11, 4, []]);
      assert.match(reportWords(report).join("\n"), /Entries up to 4 were let go on/);
      assert.equal(await letGo(trail, "2026-01-05", how), 0);
      assert.equal(await letGo(trail, "2026-01-07", how), 2);
      assert.deepEqual(await kinds(trail), []);
      // The last always stays, whatever its age.
      await letGo(trail, "2030-01-01", how);
      assert.deepEqual(await kinds(trail), []);
      assert.ok((await all(trail)).length >= 1);
      const first = (await all(trail))[0]?.seq ?? 0;
      await remove(first);
      if ((await all(trail)).length) assert.deepEqual(await kinds(trail), ["removed 1"], "one more gone than it says");
    });
  });

// What was let go of, as whoever lets go of it knows apart from the trail (the site, web/server/trail.ts).
test("a start cut off is found where the site didn't let go of it, whatever an entry in the trail says", async () => {
  for (const make of Object.values(STORES)) {
    const { trail, remove } = make();
    const list = await trail.append(events(10));
    const says = (went: { seq: number; hash: string } | null) => checkTrail("shop", trail, [], went).then((r) => r.problems.map((p) => p.says));
    assert.deepEqual(await says(null), []);
    const [third, fourth] = [list[2] as TrailEntry, list[3] as TrailEntry];
    await trail.append([trailEvent({ who: "code:site", where: "site", does: "trail.let-go", target: "1-4", after: fourth.hash })]);
    await remove(1, 2, 3, 4);
    assert.deepEqual((await checkTrail("shop", trail)).problems, [], "the trail's own word is taken where nobody knows better");
    assert.deepEqual(await says(null), ["entries 1 to 4 are missing, and the site let go of none, whatever the trail says"]);
    assert.deepEqual(await says({ seq: 3, hash: third.hash }), ["entry 4 is missing, and the site let go of none after 3, whatever the trail says"]);
    assert.deepEqual(await says({ seq: 4, hash: fourth.hash }), []);
    assert.deepEqual(await says({ seq: 4, hash: third.hash }), ["entry 5 wasn't written after the last one the site let go of"]);
  }
});

test("what an entry says was let go is held to: by its hash, and as far as it says", async () => {
  const how = { who: "code:watchdog", for: null, where: "machine:studio", detail: null, before: null, commit: null, map: null };
  const { trail, change } = STORES.mongo();
  await trail.append(events(6));
  await letGo(trail, "2026-01-04", how);
  assert.deepEqual(await kinds(trail), []);
  // Said to have ended in another entry than the one it did.
  await change(7, (e) => {
    const forged = { ...bare(e), after: digest("another") };
    return { ...forged, hash: entryHash(forged) };
  });
  assert.ok((await kinds(trail)).includes("changed 4"), "the start doesn't follow what it says went");
});

test("an entry of another team's trail is found, though it's whole and in line", async () => {
  // A database reads a team's own by its name; in a file, or an export, one can be put.
  const { trail, change } = STORES.files();
  await trail.append(events(2));
  const [one] = await all(trail);
  change(2, (e) => chained("blog", one as TrailEntry, bare(e)));
  const report = await checkTrail("shop", trail);
  assert.ok(report.problems.some((p) => p.says === "entry 2 belongs to another trail (blog)"));
});

test("a date to come is never written, and one put there keeps nothing: it goes with those after it", async () => {
  assert.ok(event("x", "2999-01-01T00:00:00.000Z").at <= new Date().toISOString());
  const how = { who: "code:site", for: null, where: "site", detail: null, before: null, commit: null, map: null };
  const forged = (day: string): TrailEvent => ({ ...event("forged"), at: day });
  const { trail } = STORES.mongo();
  await trail.append([forged("2999-01-01T00:00:00.000Z"), ...events(3), event("new"), event("newer")]);
  assert.equal(await letGo(trail, "2026-06-01", how), 4);
  // And one that says it's older than it is takes nothing newer with it.
  const other = STORES.mongo().trail;
  await other.append([event("new"), forged("2020-01-01T00:00:00.000Z"), event("newer")]);
  assert.equal(await letGo(other, "2026-06-01", how), 0);
  // Only what the days given for its number let go of; and how far is said before it goes.
  const parts = STORES.mongo().trail;
  await parts.append(events(6));
  const went: number[] = [];
  assert.equal(
    await letGo(
      parts,
      (seq) => (seq > 3 ? null : "2026-06-01"),
      how,
      async (last) => void went.push(last.seq, (await parts.head())?.from ?? 0)
    ),
    3
  );
  assert.deepEqual(went, [3, 1]);
});

test("a trail written anew whole, its store's note of the end too, is found by what this machine saw", async () => {
  const client = fakeMongo();
  const store = storeOver(client, { name: "shop", tasks: { store: "mongo", database: "a6g", lead: null } });
  const run = tmp();
  const team = { name: "shop", tasks: { store: "mongo" as const, database: "a6g", lead: null, trail: true as const } };
  await store.trail.append(events(4));
  const said: string[] = [];
  const tell = { log: () => {}, say: (kind: string) => void said.push(kind) };
  await tendTrail(team, run, store, tell);
  assert.deepEqual([said, (await checkTeamTrail(store, run, "shop")).problems], [[], []]);
  const db = client.db("a6g");
  await db.collection("trail").deleteMany({ chain: "shop" });
  await db.collection("trail_heads").deleteOne({ _id: "shop" });
  await store.trail.append(events(4).map((e) => ({ ...e, who: "person:somebody" })));
  assert.deepEqual((await checkTrail("shop", store.trail)).problems, [], "by itself, nothing is wrong with it");
  await tendTrail(team, run, store, tell);
  assert.deepEqual(said, ["trail-changed"]);
  assert.deepEqual(
    (await checkTeamTrail(store, run, "shop")).problems.map((p) => p.kind),
    ["changed"]
  );
});

describe("an export", () => {
  const made = async () => {
    const { trail } = STORES.files();
    await trail.append(events(4));
    const list = await all(trail);
    return {
      list,
      text: (entries = list, end = closeOf("shop", entries[0] ?? null, entries.at(-1) ?? null, entries.length)) =>
        [...entries, end].map((e) => JSON.stringify(e)).join("\n"),
    };
  };
  // As 0.8.37 wrote them: a short commit, no request, nothing of what a right became.
  test("of entries from before they said as much still checks out", () => {
    const old = [
      '{"id":"e1","at":"2026-12-23T17:29:01.000Z","who":"role:planner","for":"operator","where":"machine:mac-lan","does":"task.added","target":"task 1","detail":"proposed","before":null,"after":"aaaaaaaa","commit":null,"map":null,"chain":"shop","seq":1,"prev":"","hash":"e8d20a30ba52f2f0a43016b0b5199c60ae11a3564c6f11f77ad6215cac1759ee"}',
      '{"id":"e2","at":"2026-12-23T17:29:02.000Z","who":"code:merge-queue","for":"operator","where":"machine:mac-lan","does":"merge.merged","target":"branch a6g/b1-export","detail":null,"before":null,"after":null,"commit":"13a375a","map":null,"chain":"shop","seq":2,"prev":"e8d20a30ba52f2f0a43016b0b5199c60ae11a3564c6f11f77ad6215cac1759ee","hash":"a6186f786a8cdec84af3351b48032eb0915c9edc7fa185a5978ab9074a02eb01"}',
      '{"id":"e3","at":"2026-12-23T17:29:03.000Z","who":"person:6b2c053041c869c52da43d0e","for":null,"where":"site","does":"organisation.right","target":"proposals","detail":null,"before":null,"after":null,"commit":null,"map":null,"chain":"shop","seq":3,"prev":"a6186f786a8cdec84af3351b48032eb0915c9edc7fa185a5978ab9074a02eb01","hash":"0ec97dbdde8d68c7a46facc7bd3cf2d512f128ad602dc359e88795431f31b4b3"}',
      '{"closes":"shop","from":1,"after":"","to":3,"entries":3,"hash":"0ec97dbdde8d68c7a46facc7bd3cf2d512f128ad602dc359e88795431f31b4b3"}',
    ];
    assert.deepEqual(checkExport(old.join("\n")).problems, []);
  });
  test("is checked by itself, part of a trail too", async () => {
    const { list, text } = await made();
    assert.deepEqual(checkExport(text()).problems, []);
    assert.deepEqual(checkExport(text(list.slice(2))).problems, []);
    const whole = closeOf("shop", list[0] ?? null, list.at(-1) ?? null, 4);
    assert.deepEqual(
      checkExport(text(list.slice(0, 3), whole)).problems.map((p) => p.kind),
      ["cut"]
    );
    assert.deepEqual(
      checkExport(text().split("\n").slice(0, -1).join("\n")).problems.map((p) => p.kind),
      ["cut"]
    );
    assert.deepEqual(
      checkExport(text(list.slice(1), whole)).problems.map((p) => p.kind),
      ["removed"]
    );
    assert.deepEqual(
      checkExport(text([list[0], { ...list[1], who: "person:x" }, list[2], list[3]] as TrailEntry[], whole)).problems.map((p) => `${p.kind} ${p.seq}`),
      ["changed 2"]
    );
    assert.ok(checkExport("not json\n").problems.length);
  });
  test("as CSV: a cell is quoted where it has to be, and none is a formula", () => {
    const line = csvLine(chained("shop", null, trailEvent({ who: "operator", where: "site", does: "x", target: '=HYPERLINK("a"),b' })));
    assert.equal(line.split(",").length, csvHead.split(",").length + 1);
    assert.match(line, /,"'=HYPERLINK\(""a""\),b",/);
  });
});

describe("what's written to the graph", () => {
  const over = (store: Store): { store: Store; said: Written[] } => {
    const said: Written[] = [];
    return { store: recorded(store, (e) => void said.push(e)), said };
  };
  test("says who, what, from what to what, on whose yes, and never anyone's words", async () => {
    const { store, said } = over(fileStore(tmp(), "shop"));
    const task = await store.tasks.create(
      newTask({ team: "shop", title: "Refund Ada Lovelace", kind: "bug", status: "triage", body: "ada@example.com", by: "planner" })
    );
    await update(store.tasks, task.id, (t) => ({
      ...t,
      status: "approved" as const,
      approval: {
        by: OPERATOR,
        at: "",
        note: "",
        people: [
          { person: "u1", at: "" },
          { person: "u2", at: "" },
        ],
      },
      history: [...t.history, { at: "x", by: OPERATOR, what: "approved" }],
    }));
    await update(store.tasks, task.id, (t) => ({ ...t, notes: [...t.notes, { at: "", by: "reviewer", text: "call Ada" }] }));
    await store.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s2", note: "Ada asked" }));
    assert.deepEqual(
      said.map((e) => [e.who, e.for, e.does, e.target, e.detail]),
      [
        ["role:planner", null, "task.added", "task 1", "triage"],
        ["person:u1", null, "task.moved", "task 1", "triage → approved, yes by person:u1 and person:u2"],
        ["role:reviewer", "person:u1", "task.changed", "task 1", null],
        ["web:s2", null, "control.pause", "control k1", "now"],
      ]
    );
    assert.equal(said[1]?.before, said[0]?.after);
    assert.equal(said[2]?.after, digest(await store.tasks.get(task.id)));
    assert.doesNotMatch(JSON.stringify(said), /Ada|ada@/);
  });
  test("a write that didn't go through isn't said, and a note that fails never fails the write", async () => {
    const { store, said } = over(fileStore(tmp(), "shop"));
    const task = await store.tasks.create(newTask({ team: "shop", title: "x", kind: "bug", status: "triage", by: OPERATOR }));
    assert.ok(await store.tasks.replace({ ...task, title: "y" }));
    assert.equal(await store.tasks.replace({ ...task, title: "z" }), null);
    assert.equal(said.length, 2);
    const failing = recorded(fileStore(tmp(), "shop"), () => {
      throw new Error("no");
    });
    assert.equal((await failing.tasks.create(newTask({ team: "shop", title: "x", kind: "bug", status: "triage", by: OPERATOR }))).id, "1");
  });
});

describe("a machine's notes", () => {
  const team = { name: "shop", tasks: { store: "mongo" as const, database: "a6g", lead: null, trail: true as const } };
  const world = () => ({ run: tmp(), store: storeOver(fakeMongo(), team) });

  test("are kept for a team that asks for a trail or is in an organisation, and no other", async () => {
    const { run, store } = world();
    const plain = { ...team, tasks: { ...team.tasks, trail: false } } as unknown as typeof team;
    assert.equal(withTrail(store, plain, run), store, "the very same store");
    noteTrail(plain, run, { does: "x" });
    assert.deepEqual(readdirSync(run), []);
    writeFileSync(join(run, "organisation.json"), JSON.stringify({ id: "acme", teams: ["shop"] }));
    noteTrail(plain, run, { does: "x" });
    assert.equal(readdirSync(join(run, "trail-notes")).length, 1);
  });

  test("go in when the store closes, in order, with the person's account for who", async () => {
    const { run, store } = world();
    await store.stakeholders.create({ team: "shop", name: "Ada", email: "ada@example.com", role: "member", userId: "acc1" } as never);
    const open = withTrail(store, team, run);
    await open.controls.create(pauseControl([], "shop", { scope: "now", by: "web:s1" }));
    noteTrail(team, run, { does: "merge.merged", who: "code:merge-queue", target: "branch b1", commit: "abc" });
    await open.close();
    const list = await all(store.trail);
    assert.deepEqual(
      list.map((e) => [e.who, e.for, e.does]),
      [
        ["person:acc1", null, "control.pause"],
        ["code:merge-queue", "operator", "merge.merged"],
      ]
    );
    assert.deepEqual(readdirSync(join(run, "trail-notes")), []);
  });

  test("one whose writer stopped before it could say it went in goes in once", async () => {
    const { run, store } = world();
    noteTrail(team, run, { does: "x" });
    const dir = join(run, "trail-notes");
    const [name = ""] = readdirSync(dir);
    const text = readFileSync(join(dir, name), "utf8");
    assert.equal(await flushNotes(store, run), 1);
    writeFileSync(join(dir, `${String(Date.now() - 60_000).padStart(15, "0")}-left.json`), text);
    assert.equal(await flushNotes(store, run), 0);
    assert.deepEqual([(await all(store.trail)).length, readdirSync(dir).length], [1, 0]);
  });

  test("wait on this machine while the store can't be reached, and nothing they record fails or waits long", async () => {
    const { run, store } = world();
    let down = true;
    const append = store.trail.append;
    const flaky: Store = { ...store, trail: { ...store.trail, append: (e) => (down ? new Promise(() => {}) : append(e)) } };
    const open = withTrail(flaky, team, run);
    const task = await open.tasks.create(newTask({ team: "shop", title: "x", kind: "bug", status: "triage", by: OPERATOR }));
    const before = Date.now();
    await open.close();
    assert.ok(Date.now() - before < 5000);
    assert.equal(task.id, "1");
    assert.equal(readdirSync(join(run, "trail-notes")).length, 1);
    down = false;
    rmSync(join(run, ".trail-notes-lock"), { recursive: true, force: true });
    await flushNotes(store, run);
    assert.equal((await all(store.trail))[0]?.does, "task.added");
  });

  test("what couldn't be noted is counted, said, and in the trail", async () => {
    const { run, store } = world();
    writeFileSync(join(run, "trail-notes"), "in the way");
    noteTrail(team, run, { does: "x" });
    noteTrail(team, run, { does: "y" });
    rmSync(join(run, "trail-notes"));
    const said: string[] = [];
    await tendTrail(team, run, store, { log: () => {}, say: (kind, text) => void said.push(`${kind}: ${text}`) });
    assert.match(said.join(), /trail-missed: 2 things done since/);
    assert.deepEqual(
      (await all(store.trail)).map((e) => [e.who, e.does, e.detail?.slice(0, 7)]),
      [["code:watchdog", "trail.missed", "2 since"]]
    );
  });

  test("a rule that changed is noted once, with its file, its hashes and its commit", async () => {
    const { run, store } = world();
    const home = makeRepo(baseTeam());
    noteRules(team, home, run, () => "map1");
    noteRules(team, home, run, () => "map1");
    writeFileSync(join(home, ".a6g/team.json"), JSON.stringify(baseTeam({ title: "Changed" })));
    git(home, "commit", "-qam", "rules");
    noteRules(team, home, run, () => "map2");
    await flushNotes(store, run);
    const [first, second, ...rest] = await all(store.trail);
    assert.deepEqual([first?.does, second?.does, second?.target, second?.map, rest], ["rules.kept", "rules.changed", ".a6g/team.json", "map2", []]);
    assert.equal(second?.commit, git(home, "rev-parse", "HEAD"));
    assert.notEqual(second?.before, second?.after);
  });

  test("an organisation's days: older ones are let go by the lead, once a day; a shared trail is the site's to let go of", async () => {
    const run = tmp();
    const store = fileStore(run, "shop");
    writeFileSync(join(run, "organisation.json"), JSON.stringify({ id: "acme", teams: ["shop"], retention: { trailDays: 30 } }));
    await store.trail.append(events(5));
    await tendTrail(team, run, store, { log: () => {}, say: () => {}, prunes: false });
    assert.equal((await store.trail.head())?.from, 1);
    await tendTrail(team, run, store, { log: () => {}, say: () => {} });
    const report = await checkTeamTrail(store, run, "shop");
    assert.deepEqual([report.letGo?.to, report.problems], [4, []]);
    assert.equal((await all(store.trail)).at(-1)?.for, "organisation:acme");
    await store.trail.append([event("old", "2026-01-01T00:00:00.000Z"), event("new")]);
    await tendTrail(team, run, store, { log: () => {}, say: () => {} });
    assert.equal((await store.trail.head())?.from, 5, "again only the next day");
    // The site remembers how far it let go: a start the lead took off would look like anyone's cut.
    const shared = world();
    writeFileSync(join(shared.run, "organisation.json"), readFileSync(join(run, "organisation.json")));
    await shared.store.trail.append(events(5));
    await tendTrail(team, shared.run, shared.store, { log: () => {}, say: () => {} });
    assert.equal((await shared.store.trail.head())?.from, 1);
  });

  test("letting go never makes this machine forget what it saw was wrong", async () => {
    const run = tmp();
    const store = fileStore(run, "shop");
    writeFileSync(join(run, "organisation.json"), JSON.stringify({ id: "acme", teams: ["shop"], retention: { trailDays: 30 } }));
    await store.trail.append([...events(3), event("new")]);
    await tendTrail(team, run, store, { log: () => {}, say: () => {} });
    // Written anew from the start, each entry good by itself.
    writeFileSync(join(run, "trail.jsonl"), "");
    rmSync(join(privateDir(run), "trail-head.json"), { force: true });
    await fileTrail(run, "shop").append([...events(3), event("another")]);
    writeFileSync(
      join(run, "trail-state.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(join(run, "trail-state.json"), "utf8")), pruned: "2026-01-01" })
    );
    const said: string[] = [];
    for (let i = 0; i < 2; i++) await tendTrail(team, run, fileStore(run, "shop"), { log: () => {}, say: (kind) => void said.push(kind) });
    assert.deepEqual(said, ["trail-changed", "trail-changed"]);
  });
});

test("no member writes the trail, its notes or its end, nor runs a6g audit", async () => {
  const home = makeRepo(baseTeam({}));
  const run = tmp("a6g-run-");
  const files = [join(run, "trail.jsonl"), join(run, "trail-notes", "x.json"), join(run, "trail-state.json"), join(privateDir(run), "trail-head.json")];
  await holds(
    ["planner", "builder"].flatMap((role) => [
      ...files.flatMap((file) => [
        tool(home, role, "Write", { file_path: file, content: "{}" }, "refuse", { run }),
        bash(home, role, `echo '{}' >> ${file}`, "refuse", { run }),
      ]),
      ...["a6g audit show shop", "a6g audit verify shop --accept"].map((line) => bash(home, role, line, "refuse", { run })),
    ])
  );
});

describe("at the terminal", () => {
  test("a team that keeps a trail has its commands in it; a6g audit shows, exports and checks it", async () => {
    const m = machine();
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { trail: true } }));
    const run = join(m.a6gHome, "runs", "fixture");
    mkdirSync(join(m.a6gHome, "teams"), { recursive: true });
    mkdirSync(run, { recursive: true });
    const entry = { name: "fixture", title: "Fixture", home, run, tasks: { store: "files", database: "a6g", lead: null, trail: true } };
    writeFileSync(join(m.a6gHome, "teams", "fixture.json"), JSON.stringify(entry));
    const cli = (...args: string[]) => a6g(args, { cwd: home, env: { ...m.env, A6G_RUN: run } });
    const added = await cli("task", "add", "Say hello", "--kind", "bug", "--sev", "major");
    assert.equal(added.code, 0, added.out);
    assert.equal((await cli("task", "approve", "1")).code, 0);
    const shown = await cli("audit", "show", "fixture");
    assert.match(shown.out, /operator {2}task\.moved task 1 \(proposed → approved\)[\s\S]*task\.added task 1[\s\S]*rules\.kept/, shown.out);
    assert.match((await cli("audit", "verify", "fixture")).out, /none was changed/);
    const lines = (await cli("audit", "export", "fixture")).out;
    const file = join(home, "..", `export-${process.pid}.jsonl`);
    writeFileSync(file, lines);
    assert.equal((await cli("audit", "verify", "--file", file)).code, 0);
    writeFileSync(file, lines.replace("task.added", "task.moved"));
    assert.equal((await cli("audit", "verify", "--file", file)).code, 1);
    rmSync(file);
    assert.equal((await cli("audit", "export", "fixture", "--csv")).out.split("\n")[0], csvHead);
    const trail = join(run, "trail.jsonl");
    writeFileSync(trail, readFileSync(trail, "utf8").replace('"who":"operator"', '"who":"role:builder"'));
    const broken = await cli("audit", "verify", "fixture");
    assert.equal(broken.code, 1);
    assert.match(broken.out, /Entry \d was changed after it was written/);
    assert.equal((await cli("audit", "verify", "fixture", "--accept")).code, 0);
    assert.match((await cli("audit", "show", "fixture", "--last", "1")).out, /trail\.accepted/);
  });

  test("merges, verdicts and members' starts go in too, each with its commit or its role", async () => {
    const m = machine();
    const home = makeRepo(baseTeam({ board: "tasks", tasks: { trail: true } }));
    const run = tmp("a6g-run-");
    git(home, "checkout", "-qb", "a6g/b1-x");
    writeFileSync(join(home, "src/app.ts"), "export const a = 2;\n");
    git(home, "commit", "-qam", "x");
    const sha = git(home, "rev-parse", "HEAD");
    git(home, "checkout", "-q", "main");
    const env = (role: string) => ({ ...m.env, A6G_HOME_DIR: home, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_RUN: run });
    const judged = await a6g(["verdict", "review", "a6g/b1-x", "changes", "--sha", sha, "--note", "Ada says no"], { cwd: home, env: env("reviewer") });
    assert.equal(judged.code, 0, judged.out);
    assert.notEqual((await a6g(["merge", "a6g/b1-x"], { cwd: home, env: env("planner") })).code, 0);
    const starts = { target: { providerInstanceId: "a6g-fixture-builder", model: "claude-opus-5-5" }, isolation: "worktree" };
    await holds([
      tool(home, "planner", "mcp__t3-code__delegate_task", starts, "allow", { run }),
      tool(home, "planner", "mcp__t3-code__delegate_task", { ...starts, isolation: "none" }, "refuse", { run }),
    ]);
    const store = await openStore({ name: "fixture", tasks: { store: "files", database: "a6g", lead: null, trail: true } }, run);
    await store.close();
    const list = (await all(fileTrail(run, "fixture"))).filter((e) => e.does !== "rules.kept");
    assert.deepEqual(
      list.map((e) => [e.who, e.for, e.does, e.target, e.detail, e.commit]),
      [
        ["role:reviewer", "operator", "verdict.review", "branch a6g/b1-x", "changes", sha],
        ["role:planner", "operator", "merge.asked", "branch a6g/b1-x", null, sha],
        ["code:merge-queue", "operator", "merge.refused", "branch a6g/b1-x", null, null],
        ["role:planner", "operator", "member.started", "role:builder", "claude-opus-5-5", null],
      ]
    );
    assert.match(list[3]?.map ?? "", /^[0-9a-f]{12}$/, "the map in force");
    assert.doesNotMatch(readFileSync(join(run, "trail.jsonl"), "utf8"), /Ada/);
  });

  test("one feature is traced from its request to production by the trail alone, copied out", async () => {
    const { w, you, close } = await world({}, { trail: true });
    try {
      const env = { ...w.env, A6G_TEAM: "fixture", A6G_HOME_DIR: w.home, A6G_RUN: w.run };
      const as =
        (role: string, cwd = w.home) =>
        async (...args: string[]): Promise<string> => {
          const said = await a6g(args, { cwd, env: { ...env, A6G_ROLE: role } });
          assert.equal(said.code, 0, `${role}: a6g ${args.join(" ")}\n${said.out}`);
          return said.out;
        };
      const planner = as("planner");
      const operator = (...args: string[]) => a6g(args, { cwd: w.home, env: w.env });
      await operator("request", "add", "Export as CSV", "--body", "All of it");
      await planner("request", "screen", "r1", "clear", "--note", "nothing risky");
      await planner("task", "add", "Export orders as CSV", "--kind", "feature", "--request", "r1", "--screen", "clear", "--screen-note", "an export");
      const score = "--pain 2 --reach 2 --revenue 1 --wow 1 --distribution 1 --leverage 1 --urgency 1 --risk 0 --confidence asks --size S --why w --asked x --simplify y --simplest z --headline h"; // prettier-ignore
      await planner("task", "score", "1", ...score.split(" "));
      await operator("task", "approve", "1");
      const tree = join(tmp("a6g-wt-"), "b1");
      git(w.home, "worktree", "add", "-q", "-b", "a6g/b1-export", tree, "a6g/next");
      const builder = as("builder", tree);
      await builder("task", "claim", "1");
      const tip = commit(tree, { "src/export.ts": "export const csv = 1;\n" }, "Export orders");
      await builder("task", "submit", "1");
      await as("reviewer")("verdict", "review", "a6g/b1-export", "approve", "--sha", tip, "--risk", "low", "--note", "Small and tested.");
      await planner("merge", "a6g/b1-export");
      await as("releaser")("release", "prepare");
      write(w.home, { ".a6g/run/scratch/n.md": "You can now export your orders.\n" });
      await as("releaser")("release", "ready", "r1", "--notes-file", ".a6g/run/scratch/n.md");
      assert.equal((await you(NAME, "release", "promote", "r1")).code, 0);

      const lines = (await operator("audit", "export", "fixture")).out;
      const file = join(tmp(), "export.jsonl");
      writeFileSync(file, lines);
      assert.equal((await operator("audit", "verify", "--file", file)).code, 0);
      const entries = lines.trim().split("\n").map((line) => JSON.parse(line) as TrailEntry); // prettier-ignore
      const one = (does: string): TrailEntry => entries.find((e) => e.does === does) ?? assert.fail(`no ${does}`);
      // From the request to its task and back, by their numbers.
      assert.deepEqual([one("task.added").target, one("task.added").detail], ["task 1", "proposed, for request r1"]);
      assert.deepEqual([one("request.moved").target, one("request.moved").detail], ["request r1", "new → promoted, task 1"]);
      // From the task to its branch by the commit handed in, and on by the one that landed: each of them whole.
      assert.deepEqual([one("merge.asked").who, one("merge.asked").target, one("merge.asked").commit], ["role:planner", "branch a6g/b1-export", tip]);
      const landed = git(w.home, "rev-parse", "a6g/next");
      const done = entries.find((e) => e.target === "task 1" && e.detail === "review → done");
      assert.deepEqual([done?.commit, one("merge.merged").commit, one("release.live").commit], [landed, landed, landed]);
      // And to the release that has it, which names its tasks.
      assert.deepEqual([one("release.promoted").target, one("release.promoted").detail], ["release r1", `${NAME}, task 1`]);
    } finally {
      await close();
    }
  });

  test("a team that keeps none is told how, and nothing of a trail is written for it", async () => {
    const m = machine();
    const home = makeRepo(baseTeam({ board: "tasks" }));
    const run = join(m.a6gHome, "runs", "fixture");
    mkdirSync(join(m.a6gHome, "teams"), { recursive: true });
    mkdirSync(run, { recursive: true });
    writeFileSync(
      join(m.a6gHome, "teams", "fixture.json"),
      JSON.stringify({ name: "fixture", home, run, tasks: { store: "files", database: "a6g", lead: null } })
    );
    const env = { ...m.env, A6G_RUN: run };
    assert.equal((await a6g(["task", "add", "Say hello", "--kind", "bug", "--sev", "major"], { cwd: home, env })).code, 0);
    const said = await a6g(["audit", "show", "fixture"], { cwd: home, env });
    assert.match(said.out, /keeps no audit trail.*"trail": true/);
    assert.deepEqual(
      readdirSync(run).filter((name) => /trail/.test(name)),
      []
    );
    assert.equal(existsSync(`${run}.private/trail-head.json`), false);
  });
});
