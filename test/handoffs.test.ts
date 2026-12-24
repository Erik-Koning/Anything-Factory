// A team's map of its hand-offs (lib/handoffs.ts): the default, what a team's file may change, who takes a piece of
// work, the diagram, and the command.
import { a6g, baseTeam, holds, makeRepo, ROOT, tmp, tool, write } from "./helpers.ts";
import { validator } from "./jsonschema.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import {
  ACTIONS,
  checksFor,
  codeActs,
  quietTicks,
  DECIDERS,
  EVENTS,
  RELEASE_EVENTS,
  everyMinutes,
  type Handoff,
  handoffsDiagram,
  loadHandoffs,
  MODES,
  packLayers,
  packNames,
  resolveHandoffs,
  routeOf,
  STAGES,
  TICKS,
} from "../lib/handoffs.ts";

const roles = { planner: {}, builder: {}, tester: { write: ["^e2e/"] }, reviewer: {}, approver: {}, innovator: {} };
const problemsOf = (file: unknown): string => resolveHandoffs(file, null).problems.join("\n");
const json = (path: string): Record<string, unknown> => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as Record<string, unknown>;

describe("the packs", () => {
  const packs = Object.fromEntries(packNames().map((name) => [name, resolveHandoffs({ extends: name }, null)]));
  const { map } = resolveHandoffs({}, null);

  test("classic is the default, off, and has something for every event", () => {
    assert.deepEqual(packs["classic"]?.problems, []);
    assert.equal(map.pack.name, "classic");
    assert.equal(map.mode, "off");
    assert.equal(map.ticks, "all");
    assert.deepEqual(map.changed, []);
    assert.deepEqual(new Set(Object.values(map.handoffs).map((h) => h.on)), new Set(Object.keys(EVENTS)));
    // Today: everything routine is the planner's, and code has only what the factory has always done by itself.
    const code = Object.values(map.handoffs).filter((h) => h.by === "code");
    assert.ok(
      code.every((h) => EVENTS[h.on]?.by.length === 1),
      "code only where the factory always did it"
    );
    assert.equal(codeActs(map), false);
  });

  test("every pack holds up, and none gives code a judgment", () => {
    for (const [name, { map: pack, problems }] of Object.entries(packs)) {
      assert.deepEqual(problems, [], name);
      const code = Object.values(pack.handoffs).filter((h) => h.by === "code");
      assert.ok(
        code.every((h) => !h.do.includes("decide") && EVENTS[h.on]?.by.includes("code")),
        name
      );
    }
    assert.equal(packs["flow"]?.map.mode, "shadow", "a pack that moves work to code starts in shadow");
    assert.equal(packs["regulated"]?.map.handoffs["merge"]?.by, "planner");
    assert.deepEqual(Object.keys(packs["regulated"]?.map.checks ?? {}), ["second-approval"]);
    assert.equal(packs["fast"]?.map.handoffs["merge"]?.unless, undefined);
  });

  test("a pinned pack that has changed is refused until it's looked at", () => {
    assert.deepEqual(resolveHandoffs({ extends: "flow", pin: packLayers("flow").hash }, null).problems, []);
    assert.match(problemsOf({ extends: "flow", pin: "000000000000" }), /pin: the flow pack has changed/);
    assert.match(problemsOf({ extends: "quick" }), /extends: "classic"/);
  });

  test("the schema takes them, and lists what the loader does", () => {
    const schema = json("schema/handoffs.schema.json") as {
      properties: { mode: { enum: string[] }; ticks: { enum: string[] }; extends: { enum: string[] } };
      $defs: { handoff: { properties: Record<string, never> } };
    };
    const takes = validator(schema);
    for (const name of packNames()) assert.deepEqual(takes(json(`templates/packs/${name}.json`)), [], name);
    const of = schema.$defs.handoff.properties as unknown as Record<string, { enum: string[]; items: { pattern: string } }>;
    assert.deepEqual(schema.properties.mode.enum, [...MODES]);
    assert.deepEqual(schema.properties.ticks.enum, [...TICKS]);
    assert.deepEqual([...schema.properties.extends.enum].sort(), packNames().sort());
    assert.deepEqual(of["from"]?.enum, [...STAGES]);
    assert.deepEqual(of["to"]?.enum, [...STAGES]);
    assert.deepEqual(of["on"]?.enum, Object.keys({ ...EVENTS, ...RELEASE_EVENTS }));
    assert.deepEqual(of["by"]?.enum, [...DECIDERS]);
    const action = new RegExp(of["do"]?.items.pattern ?? "", "u");
    for (const name of [...Object.keys(ACTIONS), "start claimant", "start reviewer", "run licences", "ask operator"]) assert.match(name, action);
    assert.doesNotMatch("rm -rf", action);
  });
});

describe("a team's own file", () => {
  test("changes one thing and keeps the rest", () => {
    const { map, problems } = resolveHandoffs({ handoffs: { merge: { by: "planner" }, start: { wakeAfterMin: 15 } } }, null);
    assert.deepEqual(problems, []);
    assert.equal(map.handoffs["merge"]?.by, "planner");
    assert.equal(map.handoffs["merge"]?.on, "verdicts.passed");
    assert.equal(map.handoffs["start"]?.wakeAfterMin, 15);
    assert.deepEqual(map.changed, ["merge", "start"]);
  });

  test("says which layer set what, takes a value away with null, and puts the organisation's between the pack and the team's", () => {
    const organisation = { extends: "flow", handoffs: { merge: { unless: { risk: ["high", "medium"] } }, review: { wakeAfterMin: 20 } } };
    const { map, problems } = resolveHandoffs({ mode: "on", handoffs: { review: { wakeAfterMin: null } } }, null, { organisation });
    assert.deepEqual(problems, []);
    assert.equal(map.pack.name, "flow");
    assert.deepEqual(map.handoffs["merge"]?.unless, { risk: ["high", "medium"] });
    assert.equal(map.handoffs["review"]?.wakeAfterMin, undefined);
    assert.equal(map.from["handoffs.merge.unless"], "organisation");
    assert.equal(map.from["handoffs.merge.by"], "flow");
    assert.equal(map.from["mode"], "team");
    assert.deepEqual(map.changed, ["review"]);
    assert.notEqual(map.hash, resolveHandoffs({ mode: "on" }, null, { organisation }).map.hash, "a change is a new map");
  });

  const audit = {
    title: "Look at changed pages",
    from: "done",
    to: "done",
    on: "merge.landed",
    do: ["start ux-specialist"],
    by: "code",
    when: { ui: true },
  };
  test("adds a hand-off of its own, where the team has the role for it", () => {
    const file = { handoffs: { "look-at-pages": audit } };
    const { map, problems } = resolveHandoffs(file, null);
    assert.deepEqual(problems, []);
    assert.deepEqual(
      routeOf(map, "merge.landed", { ui: true, risk: "low" }).map(({ id, by }) => `${id} ${by}`),
      ["landed planner", "look-at-pages code"]
    );
    assert.deepEqual(
      routeOf(map, "merge.landed", { ui: false, risk: "low" }).map(({ id }) => id),
      ["landed"]
    );
    const home = makeRepo(baseTeam({ roles }), { ".a6g/handoffs.json": file });
    assert.throws(() => loadHandoffs(home, loadTeam(home)), /look-at-pages\.do: this team has no ux-specialist/);
  });

  test("can't give code a judgment, an action out of place, or what the factory does by itself to anyone else", () => {
    const refused: [unknown, RegExp][] = [
      [{ handoffs: { approve: { by: "code" } } }, /approve\.by: when work is proposed, it takes judgment, so it can't be code's/],
      [{ handoffs: { question: { by: "planner" } } }, /question\.by: .*someone else \("operator"\)/],
      [{ handoffs: { refused: { by: "code" } } }, /refused\.by: .*judgment/],
      [{ handoffs: { review: { do: ["queue merge"] } } }, /review\.do: "queue merge" doesn't follow when a task is handed in/],
      [{ handoffs: { merge: { by: "code", do: ["decide"] } } }, /merge\.do: code doesn't judge/],
      [{ handoffs: { leases: { by: "planner" } } }, /leases\.by: .*the factory acts by itself/],
      [{ handoffs: { review: { do: ["start builder"] } } }, /review\.do: a builder takes its work from the graph/],
      [{ handoffs: { review: { do: ["run nothing"] } } }, /review\.do: there's no step "nothing"/],
      [{ handoffs: { merge: { do: ["rm -rf"] } } }, /merge\.do: "rm -rf" isn't an action/],
      [{ handoffs: { review: { unless: { risk: ["high"] } } } }, /review\.unless\.risk: not known when a task is handed in/],
      [{ handoffs: { merge: { unless: { risk: ["huge"] } } } }, /merge\.unless\.risk: "huge", where it takes "low", "medium", "high"/],
      [{ handoffs: { merge: { unless: {} } } }, /merge\.unless: at least one of/],
      [{ handoffs: { merge: { on: "toString" } } }, /merge\.on: /],
      [{ handoffs: { merge: { onn: 1 } } }, /merge\.onn: not a setting/],
      [{ handoffs: { merge: null } }, /merge: an object \(to keep a hand-off from code, \{"by": "planner"\}\)/],
      [
        { handoffs: { "once-more": { ...audit, on: "verdicts.passed", do: ["queue merge"], when: undefined } } },
        /once-more: "merge" already does "queue merge" then/,
      ],
      [{ handoffs: { "Bad Name": audit } }, /Bad Name: a name in lower case/],
      [{ checks: { licences: { title: "Licences", before: "merging", do: ["queue merge"] } } }, /licences\.do: "queue merge" gives no verdict/],
      [
        { checks: { licences: { title: "Licences", before: "merging", do: ["run scan"] } }, steps: { scan: { run: "x", gives: "note" } } },
        /"scan" gives note/,
      ],
      [
        { checks: { cost: { title: "Cost", before: "approved", do: ["run scan"] } }, steps: { scan: { run: "x", gives: "check" } } },
        /a proposal has none/,
      ],
      [{ checks: { cost: { title: "Cost", before: "approved", when: { risk: ["high"] }, do: ["ask operator"] } } }, /cost\.when\.risk: not known/],
      // Nobody but the operator can be asked, so a check that names someone else would wait for good.
      [{ checks: { cost: { title: "Cost", before: "approved", do: ["ask person:sam"] } } }, /cost\.do: "ask person:sam" gives no verdict/],
      [{ schedules: { nightly: { title: "Nightly", every: "5m", do: ["notify"], by: "code" } } }, /nightly\.every: 15m at the least/],
      [{ schedules: { nightly: { title: "Nightly", every: "sometimes", do: ["notify"], by: "code" } } }, /nightly\.every: like/],
      [{ schedules: { nightly: { title: "Nightly", every: "day", do: ["decide"], by: "code" } } }, /nightly\.do: code doesn't judge/],
      [{ steps: { scan: { run: "x", gives: "merge" } } }, /scan\.gives: "check"/],
      [{ steps: { scan: { run: "x", gives: "note", network: ["http://a b"] } } }, /scan\.network: a list of hosts/],
      [{ mode: "fast" }, /mode: "off", "shadow", "half", "on"/],
      [{ hand: {} }, /hand: not a setting/],
      [[], /an object with extends, mode and what differs/],
    ];
    for (const [file, problem] of refused) assert.match(problemsOf(file), problem, JSON.stringify(file));
  });

  test("what would never happen is refused, with what to say instead", () => {
    const flow = (more: Record<string, unknown>) => ({ extends: "flow", ...more });
    const own = (on: string, more: Record<string, unknown> = {}) =>
      flow({ handoffs: { mine: { title: "Mine", from: "done", to: "done", on, by: "code", do: ["notify"], ...more } } });
    const step = { steps: { scan: { run: "x", gives: "note" } } };
    const refused: [unknown, RegExp][] = [
      // The action its event exists for, dropped by code: the branch would wait for good.
      [
        flow({ handoffs: { merge: { do: ["notify"] } } }),
        /merge\.do: when every approval it needs holds on the same commit, "queue merge" is what has to happen, and nothing here would: keep it \("do": \["queue merge","notify"\]\), or give it to the planner/,
      ],
      [flow({ handoffs: { review: { do: ["tell planner"] } } }), /review\.do: .*"start reviewer" is what has to happen/],
      [flow({ handoffs: { start: { on: "merge.landed", do: ["notify"] } } }), /start\.do: .*"start claimant" is what has to happen/],
      // What the factory does itself, and what someone judges by their own instructions, doesn't follow a pack's entry.
      [flow({ handoffs: { leases: { wakeAfterMin: 5 } } }), /leases\.wakeAfterMin: .*the factory does this itself.*add a hand-off of your own/],
      [flow({ handoffs: { triage: { brief: "x" } } }), /triage\.brief: .*the planner judges this by its own instructions/],
      [flow({ handoffs: { approve: { by: "operator" } } }), /approve\.by: who approves is team\.json's to say/],
      // What only the operator or the approver acts on, and what leaves nothing to act on.
      [own("task.proposed"), /mine\.on: .*the approver's or yours alone.*a check \("before": "approved"\)/],
      [own("question.raised"), /mine\.on: .*yours alone, and nothing of a map follows it/],
      [own("work.arrived"), /mine\.on: nothing can follow when/],
      // A step is run by code, or by nobody.
      [flow({ ...step, handoffs: { landed: { by: "planner", do: ["run scan"] } } }), /landed\.do: only code can "run scan": "by": "code"/],
      [flow({ ...step, schedules: { s: { title: "S", every: "day", by: "planner", do: ["run scan"] } } }), /s\.do: only code can "run scan"/],
      [{ ...own("lease.expired", { do: ["run scan"], unless: { size: ["XL"] } }), ...step }, /mine\.unless: it gives the work to the planner/],
    ];
    const home = makeRepo(baseTeam({ roles }));
    const team = loadTeam(home);
    for (const [file, problem] of refused) assert.match(resolveHandoffs(file, team).problems.join("\n"), problem, JSON.stringify(file));
    const holds: unknown[] = [
      flow({ handoffs: { merge: { do: ["queue merge", "notify"] } } }),
      flow({ handoffs: { merge: { by: "planner", do: ["notify"] } } }),
      flow({ handoffs: { leases: { title: "Free what was dropped" } } }),
      // Another hand-off of the same event does it.
      flow({ handoffs: { landed: { do: ["log"] } } }),
      ...["lease.expired", "question.answered", "checks.failed", "test.flaky", "wait.over", "journey.proven", "member.waiting", "member.quiet"].map((on) =>
        own(on)
      ),
    ];
    for (const file of holds) assert.deepEqual(resolveHandoffs(file, team).problems, [], JSON.stringify(file));
  });

  test("a default hand-off for a role the team doesn't have isn't the team's", () => {
    const home = makeRepo(baseTeam({ roles: { planner: {}, builder: {}, reviewer: {} } }));
    const map = loadHandoffs(home, loadTeam(home));
    assert.equal(map.handoffs["ideas"], undefined);
    assert.equal(map.handoffs["approve"]?.by, "operator", "with no approver, proposals wait for you");
  });

  test("proposals wait for you where the team's rules say so", () => {
    const home = makeRepo(baseTeam({ roles, approval: { mode: "operator" } }));
    assert.equal(loadHandoffs(home, loadTeam(home)).handoffs["approve"]?.by, "operator");
    const other = makeRepo(baseTeam({ roles }));
    assert.equal(loadHandoffs(other, loadTeam(other)).handoffs["approve"]?.by, "approver");
  });

  test("agents can't write it, nor start one", async () => {
    const home = makeRepo(baseTeam({ roles }));
    const file = { file_path: join(home, ".a6g/handoffs.json"), content: "{}" };
    await holds(["planner", "builder", "reviewer"].map((role) => tool(home, `a6g:${role}`, "Write", file, "refuse")));
    const { code, out } = await a6g(["handoffs", "init"], { cwd: home, env: { A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: home } });
    assert.notEqual(code, 0);
    assert.match(out, /operator's/);
    assert.equal(existsSync(join(home, ".a6g/handoffs.json")), false);
  });
});

describe("the examples in the documents", () => {
  // Every whole map a document shows: a block of JSON that says which pack it starts from.
  const shown = (path: string): Record<string, unknown>[] =>
    [...readFileSync(join(ROOT, path), "utf8").matchAll(/```json\n([\s\S]*?)```/g)]
      .map(([, text]) => (/"(extends|handoffs|schedules)":/.test(text ?? "") ? (JSON.parse(text ?? "") as Record<string, unknown>) : null))
      .filter((raw) => raw !== null);
  // The roles of the team's own that docs/team.md adds beside its example.
  const own = { privacy: { base: "judges", summary: "x" }, scout: { base: "reads", summary: "x" } } as const;
  const home = makeRepo(baseTeam({ roles: { ...roles, "ux-specialist": {}, ...own } }), { ".a6g/roles/privacy.md": "x\n", ".a6g/roles/scout.md": "x\n" });

  for (const [path, count] of [
    ["docs/plans/complete-factory.md", 1],
    ["docs/team.md", 2],
  ] as const)
    test(`${path}: each is one a team could have`, () => {
      const maps = shown(path);
      assert.equal(maps.length, count);
      for (const raw of maps) {
        const { map, problems } = resolveHandoffs(raw, loadTeam(home));
        assert.deepEqual(problems, []);
        assert.ok(map.changed.length > 0);
      }
    });
});

describe("who takes a piece of work", () => {
  const { map } = resolveHandoffs({ extends: "flow", handoffs: { review: { unless: { area: ["payments"], path: ["lib/auth/"] } } } }, null);
  const by = (event: string, facts: Parameters<typeof routeOf>[2]): string | undefined => routeOf(map, event, facts)[0]?.by;

  test("code, but for what the map keeps with the planner", () => {
    assert.equal(by("verdicts.passed", { risk: "low" }), "code");
    assert.equal(by("verdicts.passed", { risk: "medium" }), "code");
    assert.equal(by("verdicts.passed", { risk: "high" }), "planner");
    assert.equal(by("task.submitted", { area: "search", files: ["lib/search/a.ts"] }), "code");
    assert.equal(by("task.submitted", { area: "payments", files: [] }), "planner");
    assert.equal(by("task.submitted", { area: null, files: ["lib/search/a.ts", "lib/auth/b.ts"] }), "planner", "one condition is enough");
    assert.equal(by("task.proposed", {}), "approver");
  });

  test("a branch approved with no risk given counts as high", () => {
    assert.equal(by("verdicts.passed", {}), "planner");
    assert.equal(by("verdicts.passed", { risk: null }), "planner");
  });
});

describe("checks and schedules", () => {
  test("a check is for the work it describes, and a review with no risk given counts as high", () => {
    const { map } = resolveHandoffs({ extends: "regulated" }, null);
    const needs = (facts: Parameters<typeof checksFor>[2]): string[] => checksFor(map, "merging", facts).map(([id]) => id);
    assert.deepEqual(needs({ risk: "low" }), []);
    assert.deepEqual(needs({ risk: "high" }), ["second-approval"]);
    assert.deepEqual(needs({}), ["second-approval"]);
    assert.equal(codeActs(map), true, "a team's own check is code's to ask for, whatever the mode");
  });
  test("quiet ticks hold in every mode where the team asks for them; a pack's start when code does its work", () => {
    const at = (raw: Record<string, unknown>, organisation?: Record<string, unknown>) =>
      quietTicks(resolveHandoffs(raw, null, organisation ? { organisation } : {}).map);
    assert.deepEqual(
      ["off", "shadow", "half", "on"].map((mode) => [
        at({ extends: "flow", mode }),
        at({ mode, ticks: "quiet" }),
        at({ extends: "flow", mode, ticks: "all" }),
      ]),
      [
        [false, true, false],
        [false, true, false],
        [true, true, false],
        [true, true, false],
      ]
    );
    assert.equal(at({ mode: "off" }, { ticks: "quiet" }), true, "an organisation may ask too");
    assert.equal(at({}), false);
  });
  test("how long a schedule's turn is", () => {
    assert.deepEqual(["30m", "6h", "day", "week", "cycle", "10 merges", "x"].map(everyMinutes), [30, 360, 1440, 10080, null, null, null]);
  });
});

describe("the diagram", () => {
  type Node = { id: string; parentId?: string; x: number; y: number; w: number; h: number; data?: { handoff: string } & Partial<Handoff> };
  const { map } = resolveHandoffs({ extends: "flow" }, null);
  const doc = handoffsDiagram(map, "Shop") as { nodes: Node[]; edges: { source: string; target: string }[] };

  test("has every hand-off once, in the lane of who does it, with its rule", () => {
    const lane = { code: "lane-code", planner: "lane-planner", approver: "lane-you", operator: "lane-you" };
    for (const [id, h] of Object.entries(map.handoffs)) {
      const card = doc.nodes.filter((node) => node.id === id);
      assert.equal(card.length, 1, id);
      assert.equal(card[0]?.parentId, lane[h.by], id);
      assert.equal(card[0]?.data?.on, h.on, id);
    }
  });

  test("shows what code leaves to the planner, joined to its hand-off", () => {
    assert.equal(doc.nodes.find((node) => node.id === "merge-unless")?.parentId, "lane-planner");
    assert.ok(doc.edges.some((edge) => edge.source === "merge" && edge.target === "merge-unless"));
  });

  test("no two cards overlap, none leaves its lane, and every line has both its ends", () => {
    const ids = new Set(doc.nodes.map((node) => node.id));
    assert.equal(ids.size, doc.nodes.length);
    for (const edge of doc.edges) assert.ok(ids.has(edge.source) && ids.has(edge.target));
    for (const lane of doc.nodes.filter((node) => node.id.startsWith("lane-"))) {
      const cards = doc.nodes.filter((node) => node.parentId === lane.id);
      for (const a of cards) {
        assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= lane.w && a.y + a.h <= lane.h, a.id);
        for (const b of cards)
          if (a !== b) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id} over ${b.id}`);
      }
    }
  });
});

describe("a6g handoffs", () => {
  const home = makeRepo(baseTeam({ roles }));
  const env = { A6G_HOME: tmp("a6g-home-") };

  test("shows, starts a file, checks it and draws it", async () => {
    const shown = await a6g(["handoffs", home], { env });
    assert.equal(shown.code, 0, shown.out);
    assert.match(shown.out, /the default, unchanged/);
    assert.match(shown.out, /Off: the planner does all of these today/);
    assert.match(shown.out, /\nPlanner\n[\s\S]*merge +In review → Merging +when every approval/);

    assert.equal((await a6g(["handoffs", "init", home], { env })).code, 0);
    assert.equal((await a6g(["handoffs", "init", home], { env })).code, 2, "never over a file that's there");
    assert.match((await a6g(["handoffs", "check", home], { env })).out, /hand-offs hold up/);

    write(home, { ".a6g/handoffs.json": { handoffs: { merge: { by: "planner" } } } });
    assert.match((await a6g(["handoffs", home], { env })).out, /1 changed in \.a6g\/handoffs\.json: merge/);
    const out = join(tmp(), "map.json");
    assert.equal((await a6g(["handoffs", "graph", home, "--out", out], { env })).code, 0);
    assert.match(readFileSync(out, "utf8"), /"id": "lane-code"/);

    // Another pack keeps the team's own change, says what's code's, and can be undone.
    const used = await a6g(["handoffs", "use", home, "flow"], { env });
    assert.equal(used.code, 0, used.out);
    assert.match(used.out, /the flow pack\. Shadow/);
    const flow = await a6g(["handoffs", home], { env });
    assert.match(flow.out, /the flow pack, 1 changed/);
    assert.match(flow.out, /\nCode\n[\s\S]*review +Building → In review/);
    assert.match((await a6g(["handoffs", "history", home], { env })).out, /the classic pack, off/);
    assert.match((await a6g(["handoffs", "try", home, "fast"], { env })).out, /0 tasks played back against the fast pack/);
    assert.equal((await a6g(["handoffs", "use", home, "quick"], { env })).code, 2);
    assert.equal((await a6g(["handoffs", "back", home], { env })).code, 0);
    assert.doesNotMatch((await a6g(["handoffs", home], { env })).out, /flow pack/);

    // A step at a time, without opening the file: each mode is kept with the rest of it, and says what comes next.
    assert.match((await a6g(["handoffs", home], { env })).out, /To let code do the routine: a6g handoffs try fixture flow plays/);
    const early = await a6g(["handoffs", "mode", home, "half"], { env });
    assert.equal(early.code, 2);
    assert.match(early.out, /the classic pack gives code nothing to take, so nothing was changed\.\nTo let code/);
    assert.equal((await a6g(["handoffs", "use", home, "flow"], { env })).code, 0);
    for (const [mode, next] of [
      ["half", /odd-numbered tasks[\s\S]*Next: a6g dispatch report fixture compares the halves, and a6g handoffs mode fixture on/],
      ["on", /On: code takes[\s\S]*a6g handoffs mode fixture off gives it all back/],
      ["off", /Off: the planner does[\s\S]*Next: a6g handoffs mode fixture shadow/],
      ["shadow", /Shadow: [\s\S]*a6g handoffs mode fixture half gives code/],
    ] as const) {
      const turned = await a6g(["handoffs", "mode", home, mode], { env });
      assert.equal(turned.code, 0, turned.out);
      assert.match(turned.out, next);
      const file = JSON.parse(readFileSync(join(home, ".a6g/handoffs.json"), "utf8")) as Record<string, unknown>;
      assert.deepEqual([file["extends"], file["mode"], file["handoffs"]], ["flow", mode, { merge: { by: "planner" } }]);
    }
    assert.match((await a6g(["handoffs", "mode", home, "shadow"], { env })).out, /it's that already/);
    assert.equal((await a6g(["handoffs", "mode", home, "sometimes"], { env })).code, 2);
    const member = { ...env, A6G_TEAM: "fixture", A6G_ROLE: "planner", A6G_HOME_DIR: home };
    assert.notEqual((await a6g(["handoffs", "mode", home, "on"], { env: member })).code, 0, "no agent turns it on");
    assert.doesNotMatch((await a6g(["handoffs", home], { env: member })).out, /handoffs mode/);
    assert.equal((await a6g(["handoffs", "back", home], { env })).code, 0);
    assert.match((await a6g(["handoffs", home], { env })).out, /\nOff: /);
    // One that comes at a cycle's end, where there are none.
    const sweep = { schedules: { links: { title: "Look at the links", every: "cycle", do: ["notify"], by: "code" } } };
    write(home, { ".a6g/handoffs.json": sweep });
    const never = /warn {2}handoffs\.json: schedules\.links never comes round/;
    assert.match((await a6g(["check", home], { env })).out, never);
    const settings = readFileSync(join(home, ".a6g/team.json"), "utf8");
    write(home, { ".a6g/team.json": { ...JSON.parse(settings), mode: "cycles" } });
    assert.doesNotMatch((await a6g(["check", home], { env })).out, /never comes round/);
    write(home, { ".a6g/team.json": JSON.parse(settings) });

    write(home, { ".a6g/handoffs.json": { handoffs: { approve: { by: "code" } } } });
    const bad = await a6g(["handoffs", "check", home], { env });
    assert.equal(bad.code, 2, bad.out);
    assert.match(bad.out, /approve\.by/);
    assert.match((await a6g(["check", home], { env })).out, /FAIL {2}handoffs\.json: handoffs\.approve\.by/);
  });
});
