// Which layer decides a setting (lib/layers.ts), and a team held to what its organisation locks: its own file may only be
// stricter, wherever the factory reads it (lib/config.ts, lib/handoffs.ts, lib/budget.ts, lib/steer.ts).
import "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type BudgetMove, budgetCheck, type Cap, capsFor, pausedUntil } from "../lib/budget.ts";
import { EVENTS, type Handoff, readPack } from "../lib/handoffs.ts";
import {
  EXCEPTION_FACTS,
  heldTo,
  inForce,
  type Layer,
  LOCK_HANDOFFS,
  LOCK_POLICIES,
  LOCKABLE,
  lockProblem,
  lockWords,
  modelAllowed,
  organisationLayer,
  settingsIn,
  stricterOf,
} from "../lib/layers.ts";
import { POLICIES } from "../lib/policies.ts";
import type { Control, Limits } from "../lib/tasks/controls.ts";
import { changed, newOrganisation, type Organisation } from "../lib/tasks/organisation.ts";
import type { Spend } from "../lib/tasks/spend.ts";

const factory: Layer = {
  name: "factory",
  label: "the factory's default",
  values: { "approval.mode": "thresholds", "approval.maxSize": "M", "policies.dependencies": "allow", hosts: [] },
};
const layer = (name: Layer["name"], label: string, values: Record<string, unknown>, why?: string): Layer => ({
  name,
  label,
  values,
  ...(why ? { locks: Object.fromEntries(Object.keys(values).map((s) => [s, { why }])) } : {}),
});
const acme = (values: Record<string, unknown>) => layer("organisation", "Acme", values, "the auditors ask");
const team = (values: Record<string, unknown>) => layer("team", "team.json", values);

describe("which layer decides", () => {
  test("the narrowest that speaks, and it says which that was", () => {
    const out = inForce([factory, layer("pack", "the fast pack", { "approval.mode": "full" }), team({ "approval.maxSize": "L" })]);
    assert.deepEqual([out["approval.mode"]?.value, out["approval.mode"]?.from.label, out["approval.mode"]?.lock], ["full", "the fast pack", null]);
    assert.deepEqual([out["approval.maxSize"]?.value, out["approval.maxSize"]?.from.name], ["L", "team"]);
    assert.deepEqual([out["policies.dependencies"]?.value, out["policies.dependencies"]?.from.name], ["allow", "factory"]);
  });

  test("a lock holds what's looser and lets what's stricter through, with its reason", () => {
    const locked = acme({ "approval.mode": "thresholds", "policies.dependencies": "deny" });
    const loose = inForce([factory, locked, team({ "approval.mode": "full", "policies.dependencies": "allow" })]);
    assert.deepEqual(loose["approval.mode"], {
      value: "thresholds",
      from: { name: "organisation", label: "Acme" },
      lock: { by: { name: "organisation", label: "Acme" }, value: "thresholds", why: "the auditors ask" },
      refused: [{ by: { name: "team", label: "team.json" }, value: "full" }],
    });
    assert.equal(loose["policies.dependencies"]?.value, "deny");
    const strict = inForce([factory, locked, team({ "approval.mode": "operator" })])["approval.mode"];
    assert.deepEqual([strict?.value, strict?.from.name, strict?.refused], ["operator", "team", []]);
    const task = inForce([factory, locked, team({}), layer("task", "#7", { "approval.mode": "full" })])["approval.mode"];
    assert.deepEqual([task?.value, task?.refused.length], ["thresholds", 1], "one task held is no way round it");
  });

  test("a lock never makes a team looser than it was, and two locks both hold", () => {
    const loosening = inForce([factory, acme({ "approval.maxSize": "L" })])["approval.maxSize"];
    assert.deepEqual([loosening?.value, loosening?.from.name, loosening?.lock?.value], ["M", "factory", "L"]);
    assert.deepEqual(inForce([factory, acme({ hosts: ["api.example.com"] })])["hosts"]?.value, [], "a list of what may be isn't a grant");
    const both = inForce([factory, layer("pack", "the regulated pack", { "approval.mode": "operator" }, "care"), acme({ "approval.mode": "thresholds" })]);
    assert.equal(both["approval.mode"]?.value, "operator");
    assert.equal(
      inForce([factory, layer("pack", "p", { x: 1 }, "w"), team({ x: 2 })])["x"]?.value,
      1,
      "what isn't known to have a strict side is the lock's"
    );
  });

  test("which way is stricter, for each kind of setting", () => {
    assert.equal(stricterOf("budget.daily", 50, null), 50, "no limit is the loosest");
    assert.equal(stricterOf("budget.daily", 50, 20), 20);
    assert.equal(stricterOf("budget.daily", 50, 80), 50);
    assert.deepEqual(stricterOf("review.required", ["builder", "tester"], ["scaffolder"]), ["scaffolder", "builder", "tester"]);
    assert.deepEqual(stricterOf("hosts", ["a.example.com", "b.example.com"], ["b.example.com", "c.example.com"]), ["b.example.com"]);
    const under = ["api.example.com", "*.api.example.com", "*.example.com", "example.com", "badexample.com", "*.com"];
    assert.deepEqual(stricterOf("hosts", ["*.example.com"], under), under.slice(0, 3), "a host under a wildcard is stricter than it");
    assert.deepEqual(stricterOf("models", ["opus"], ["claude-opus-5-1", "fable"]), ["claude-opus-5-1"]);
    assert.deepEqual(stricterOf("models", ["opus"], ["fable"]), ["opus"], "never none at all");
    assert.deepEqual(stricterOf("handoffs.merge.unless", { area: ["payments"] }, { risk: ["high"], area: ["auth"] }), {
      risk: ["high"],
      area: ["auth", "payments"],
    });
    assert.equal(stricterOf("handoffs.merge.by", "planner", "code"), "planner");
    assert.equal(stricterOf("security.audit", true, false), true);
    for (const nonsense of ["yes", 7, {}, ["x"]]) assert.equal(stricterOf("approval.mode", "operator", nonsense), "operator");
  });

  test("a role's model is held to the models allowed; a family's name allows all of it", () => {
    assert.ok(modelAllowed(["opus"], "claude-opus-5-1") && modelAllowed(["claude-opus-5-5"], "opus") && !modelAllowed(["claude-opus-5-1"], "opus"));
    const out = inForce([factory, acme({ models: ["sonnet", "opus"] }), team({ model: "opus", "roles.planner.model": "fable" })]);
    assert.equal(out["model"]?.value, "opus");
    assert.match(String(out["roles.planner.model"]?.value), /^claude-sonnet-/);
    assert.deepEqual(out["roles.planner.model"]?.refused, [{ by: { name: "team", label: "team.json" }, value: "fable" }]);
  });

  test("a file's settings go by dotted names, a list being one", () => {
    assert.deepEqual(settingsIn({ approval: { mode: "full" }, roles: { builder: { limit: 2 } }, hosts: ["x"], push: null }), {
      "approval.mode": "full",
      "roles.builder.limit": 2,
      hosts: ["x"],
      push: null,
    });
  });
});

describe("what may be locked", () => {
  test("only what the factory acts on, with a value that means something; the lists are the code's own", () => {
    assert.deepEqual(Object.keys(LOCK_POLICIES).sort(), POLICIES.map((p) => p.id).sort());
    // Every hand-off either code or the planner may take, but the line in the log; and what's known of its work by then.
    const either = Object.entries(readPack("classic")["handoffs"] as Record<string, Handoff>).filter(
      ([, h]) => ["code", "planner"].every((who) => EVENTS[h.on]?.by.includes(who as "code")) && !h.do.includes("log")
    );
    assert.deepEqual(LOCK_HANDOFFS, Object.fromEntries(either.map(([id, h]) => [id, h.title])));
    for (const [id, h] of either)
      for (const fact of EXCEPTION_FACTS)
        assert.equal(
          lockProblem(`handoffs.${id}.unless`, { [fact]: [{ kind: "bug", severity: "blocker", risk: "high" }[fact as string] ?? "x"] }) === null,
          EVENTS[h.on]?.knows.includes(fact),
          `${id} ${fact}`
        );
    for (const [setting, value] of [
      ["startPrompt", "x"],
      ["isolation", "strict"],
      ["policies.payments", "allow"],
      ["policies.nothing", "deny"],
      ["approval.mode", "full"],
      ["models", []],
      ["models", ["a model; rm"]],
      ["budget.daily", 0],
      ["budget.daily", "50"],
      ["hosts", ["https://api.example.com"]],
      ["handoffs.approve.by", "planner"],
      ["handoffs.start.unless", { risk: ["high"] }],
      ["handoffs.merge.unless", {}],
      ["handoffs.merge.unless", { risk: ["hihg"] }],
      ["constructor", 1],
    ] as const)
      assert.ok(lockProblem(setting, value), `${setting} ${JSON.stringify(value)}`);
    for (const [setting, value, words] of [
      ["policies.payments", "deny", "never, on any team"],
      [
        "handoffs.merge.unless",
        { area: ["payments"], path: ["src/billing/"] },
        "never code's for area payments, or files under src/billing/: the planner does those",
      ],
      ["models", ["opus"], "only Opus"],
      ["budget.weekly", 250, "each team stops at $250 a week"],
      ["review.required", ["builder", "tester"], "every builder's and tester's"],
    ] as const) {
      assert.equal(lockProblem(setting, value), null, setting);
      assert.equal(lockWords(setting, value).says, words);
    }
    for (const setting of Object.keys(LOCKABLE)) assert.ok(lockWords(setting, LOCKABLE[setting]?.choices?.[0]?.value).title);
  });

  test("an organisation keeps only locks that hold up, each with its reason", () => {
    const o = newOrganisation("acme", "Acme");
    const lock = (setting: string, value: unknown, why: string) => () => changed(o, (d) => void (d.locks[setting] = { value, why }));
    assert.throws(lock("policies.payments", "deny", " "), /Say why/);
    assert.throws(lock("title", "x", "why"), /can't be locked/);
    assert.throws(lock("budget.daily", -1, "why"), /An amount in dollars/);
    assert.equal(lock("policies.payments", "deny", "finance signs those")().locks["policies.payments"]?.why, "finance signs those");
    // One a newer version wrote, that this one can't read, is left out of the layer rather than guessed at.
    assert.deepEqual(organisationLayer({ name: "Acme", locks: { "later.setting": { value: 1, why: "w" } } }).values, {});
  });
});

// --- On a team ------------------------------------------------------------------------------------------------------

describe("a team in an organisation that locks", () => {
  let home: string;
  let dir: string;
  const organisation = (locks: Organisation["locks"]): Organisation => ({ ...newOrganisation("acme", "Acme"), teams: ["shop"], locks });
  const lock = (value: unknown, why = "the auditors ask") => ({ value, why });
  // Loaded in a process of its own, as each command does: the operator's folder is read from the environment.
  const load = async (
    raw: Record<string, unknown>,
    o: Organisation | null,
    handoffs?: unknown,
    env: Record<string, string> = {}
  ): Promise<Record<string, any>> => {
    mkdirSync(join(dir, ".a6g"), { recursive: true });
    writeFileSync(join(dir, ".a6g/team.json"), JSON.stringify({ name: "shop", branch: "a6g/next", ...raw }));
    if (handoffs) writeFileSync(join(dir, ".a6g/handoffs.json"), JSON.stringify(handoffs));
    else rmSync(join(dir, ".a6g/handoffs.json"), { force: true });
    if (o) writeFileSync(join(home, "organisation.json"), JSON.stringify(o));
    else rmSync(join(home, "organisation.json"), { force: true });
    const code = `
      const { loadTeam } = await import(${JSON.stringify(join(import.meta.dirname, "../lib/config.ts"))});
      const { loadHandoffs } = await import(${JSON.stringify(join(import.meta.dirname, "../lib/handoffs.ts"))});
      const team = loadTeam(${JSON.stringify(dir)}, { strict: false });
      const map = team.problems.length ? null : loadHandoffs(${JSON.stringify(dir)}, team);
      console.log(JSON.stringify({ ...team, handoffs: map && map.handoffs, steps: map && map.steps }));`;
    return JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, A6G_HOME: home, A6G_RUN: "", ...env } }).toString()
    );
  };
  before(() => {
    home = mkdtempSync(join(tmpdir(), "a6g-layers-home-"));
    dir = mkdtempSync(join(tmpdir(), "a6g-layers-"));
  });
  after(() => {
    for (const d of [home, dir]) rmSync(d, { recursive: true, force: true });
  });

  const ROLES = { planner: {}, builder: {}, reviewer: {}, approver: {}, tester: { write: ["^e2e/"] } };

  test("reads as it always did in none, or in one that locks nothing", async () => {
    const raw = { roles: ROLES, approval: { mode: "full" }, policies: { payments: "allow" } };
    const [alone, empty] = [await load(raw, null), await load(raw, organisation({}))];
    for (const key of ["layers", "warnings"]) delete alone[key];
    for (const key of ["layers"]) delete empty[key];
    assert.deepEqual({ ...alone, warnings: empty["warnings"] }, empty);
    assert.equal(alone["approval"].mode, "full");
  });

  test("is held where its file is looser, told so, and left where it's stricter", async () => {
    const loaded = await load(
      {
        roles: ROLES,
        approval: { mode: "full", maxSize: "S" },
        policies: { payments: "allow" },
        hosts: ["api.example.com", "elsewhere.example"],
        security: { audit: false },
      },
      organisation({
        "approval.mode": lock("thresholds"),
        "approval.maxSize": lock("M"),
        "policies.payments": lock("deny", "finance signs those"),
        "policies.dependencies": lock("deny"),
        hosts: lock(["*.other.example", "api.example.com"]),
        "security.audit": lock(true),
        "review.required": lock(["tester"]),
        models: lock(["sonnet"]),
      })
    );
    assert.deepEqual(loaded["problems"], []);
    assert.deepEqual([loaded["approval"].mode, loaded["approval"].maxSize], ["thresholds", "S"]);
    assert.deepEqual([loaded["policies"].payments, loaded["policies"].dependencies], ["deny", "deny"]);
    assert.deepEqual(loaded["hosts"], ["api.example.com"]);
    assert.equal(loaded["security"].audit, true);
    assert.deepEqual(loaded["review"].required.sort(), ["builder", "tester"]);
    for (const lane of Object.values(loaded["roles"] as Record<string, { model: string }>)) assert.match(lane.model, /sonnet/);
    const said = (loaded["warnings"] as string[]).join("\n");
    assert.match(said, /policies\.payments: Acme holds it to "deny" \(finance signs those\), so team\.json's "allow" isn't used/);
    assert.doesNotMatch(said, /policies\.dependencies|maxSize/, "what the file never said, or said stricter, isn't news");
    assert.equal(loaded["raw"].approval.mode, "full", "the file itself is as it was");
  });

  test("an organisation's file that doesn't hold up is a problem of the team's, never passed over", async () => {
    const loaded = await load({}, { ...organisation({}), locks: { "policies.payments": { value: "allow", why: "w" } } });
    assert.match((loaded["problems"] as string[]).join("\n"), /organisation\.json/);
  });

  test("a hand-off kept from code stays so, by whatever name the team's file gives it", async () => {
    const o = organisation({ "handoffs.merge.unless": lock({ area: ["payments"] }), "handoffs.start.by": lock("planner") });
    const plain = await load({}, o);
    assert.deepEqual(plain["handoffs"].merge.unless, { area: ["payments"] });
    // The flow pack gives both to code, and says what of a merge it leaves.
    const flow = await load({}, o, { extends: "flow", mode: "on" });
    assert.deepEqual(flow["handoffs"].merge.unless, { risk: ["high"], area: ["payments"] });
    assert.deepEqual([flow["handoffs"].start.by, flow["handoffs"].merge.by], ["planner", "code"]);
    const own = {
      handoffs: {
        merge: { on: "merge.timedout", do: ["log"], unless: { area: ["x"] } },
        mine: { title: "Queue it", from: "review", to: "merging", on: "verdicts.passed", do: ["queue merge"], by: "code" },
      },
    };
    const renamed = await load({}, o, own);
    assert.deepEqual(renamed["handoffs"].mine.unless, { area: ["payments"] });
  });

  test("a step of its own reaches no host the organisation's lock leaves out", async () => {
    const steps = {
      try: { run: "npm test", gives: "check", network: ["api.example.com", "elsewhere.example"] },
      quiet: { run: "npm test", gives: "check" },
    };
    const map = {
      steps,
      checks: { try: { title: "Try it", before: "merging", do: ["run try"] }, quiet: { title: "Q", before: "merging", do: ["run quiet"] } },
    };
    const free = await load({}, organisation({}), map);
    assert.deepEqual(free["problems"], []);
    assert.deepEqual([free["steps"].try.network, free["steps"].quiet.network], [["api.example.com", "elsewhere.example"], []]);
    const held = await load({}, organisation({ hosts: lock(["*.example.com"]) }), map);
    assert.deepEqual([held["steps"].try.network, held["steps"].quiet.network], [["api.example.com"], []]);
  });

  test("a registered team is held whatever name its file or run folder its environment gives", async () => {
    const run = join(home, "runs", "shop");
    mkdirSync(join(home, "teams"), { recursive: true });
    mkdirSync(run, { recursive: true });
    writeFileSync(join(home, "teams", "shop.json"), JSON.stringify({ name: "shop", home: realpathSync(dir), run }));
    writeFileSync(join(run, "organisation.json"), JSON.stringify(organisation({ "policies.payments": lock("deny") })));
    try {
      const raw = { policies: { payments: "allow" } };
      assert.equal((await load(raw, null))["policies"].payments, "deny");
      assert.equal((await load({ ...raw, name: "other" }, null))["policies"].payments, "deny", "another name in its file");
      assert.equal((await load(raw, null, undefined, { A6G_RUN: join(home, "elsewhere") }))["policies"].payments, "deny", "another run folder");
      // The same of an organisation the operator keeps on this machine, for a team whose tasks are files.
      rmSync(join(run, "organisation.json"));
      const own = organisation({ "policies.payments": lock("deny") });
      assert.equal((await load({ ...raw, name: "other" }, own))["policies"].payments, "deny", "another name, under the operator's own");
    } finally {
      for (const d of ["teams", "runs"]) rmSync(join(home, d), { recursive: true, force: true });
    }
    assert.equal((await load({ policies: { payments: "allow" } }, null))["policies"].payments, "allow");
  });

  test("what's in force, and why, is explained (a6g config explain); the web app offers no hand-off that's kept", async () => {
    const o = organisation({ "policies.payments": lock("deny", "finance signs those"), "handoffs.start.by": lock("planner", "people first") });
    await load({ policies: { payments: "allow" } }, o, { extends: "flow", mode: "on" });
    const code = `
      const { loadTeam } = await import(${JSON.stringify(join(import.meta.dirname, "../lib/config.ts"))});
      const { explain } = await import(${JSON.stringify(join(import.meta.dirname, "../lib/explain.ts"))});
      const { mapView } = await import(${JSON.stringify(join(import.meta.dirname, "../lib/maps.ts"))});
      const team = loadTeam(${JSON.stringify(dir)}, { strict: false });
      const rule = mapView(${JSON.stringify(dir)}, ${JSON.stringify(home)}, team).rules.find((r) => r.id === "start");
      console.log(JSON.stringify([explain("policies.payments", team), explain("handoffs.start.by", team), explain("approval.mode", team), rule]));`;
    const [payments, start, mode, rule] = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, A6G_HOME: home, A6G_RUN: "" } }).toString()
    ) as Record<string, unknown>[];
    assert.deepEqual([payments?.["value"], payments?.["written"]], ["deny", "allow"]);
    assert.deepEqual(payments?.["locked"], { by: "Acme", to: "deny", why: "finance signs those" });
    assert.deepEqual([start?.["value"], start?.["from"]], ["planner", "your organisation's rules"]);
    assert.equal(mode?.["locked"], undefined);
    assert.deepEqual([rule?.["may"], rule?.["note"]], [[], "Acme keeps it from code: people first"]);
  });

  test("held settings that nest where the file says something else are left for its own check to refuse", () => {
    const out = heldTo({ approval: "full" }, [factory, acme({ "approval.mode": "operator" })]);
    assert.deepEqual(out.raw, { approval: "full" });
  });
});

// --- Spending -------------------------------------------------------------------------------------------------------

describe("a limit from above the team", () => {
  const spend = (fields: Partial<Spend> = {}): Spend => ({
    day: "2026-12-22",
    today: 0,
    week: 0,
    total: 0,
    since: "2026-12-01",
    unpriced: 0,
    at: "",
    ...fields,
  });
  const o = (daily: number | null, weekly: number | null = null): Organisation => {
    const locks: Organisation["locks"] = {};
    if (daily) locks["budget.daily"] = { value: daily, why: "the year's plan" };
    if (weekly) locks["budget.weekly"] = { value: weekly, why: "the year's plan" };
    return { ...newOrganisation("acme", "Acme"), teams: ["shop"], locks };
  };
  let n = 0;
  const log = (...moves: (BudgetMove["control"] | null)[]): Control[] => moves.flatMap((c) => (c ? [{ ...c, id: `k${++n}`, version: 1 } as Control] : []));
  const check = (caps: Cap[], s: Spend, controls: Control[] = [], limits: Limits | null = null, paused = false) =>
    budgetCheck("shop", limits, s, controls, [], paused, caps);
  const own = (fields: Partial<Limits>): Limits => ({
    daily: null,
    weekly: null,
    total: null,
    since: "2026-12-01T00:00:00.000Z",
    autoResume: false,
    ...fields,
  });

  test("pauses a team with no budget of its own, in the organisation's words, and starts it again the next day", () => {
    assert.deepEqual(capsFor(null, spend()), []);
    assert.deepEqual(capsFor(o(null), spend()), []);
    const at = spend({ today: 50 });
    const move = check(capsFor(o(50), at), at);
    assert.equal(move.control?.trigger, "daily:2026-12-22^acme+");
    assert.equal(move.control?.scope, "tasks");
    assert.match(move.why ?? "", /\$50.* of the \$50.* a day Acme lets each team spend.*starts again tomorrow/);
    const paused = log(move.control);
    assert.equal(pausedUntil(paused, null), "tomorrow");
    assert.equal(check(capsFor(o(50), at), at, paused, null, true).control, null, "still over: it stays");
    const next = spend({ day: "2026-12-23", today: 0, week: 50 });
    assert.equal(check(capsFor(o(50), next), next, paused, null, true).control?.kind, "resume");
    assert.equal(check([], at, paused, null, true).control?.kind, "resume", "the limit was taken away");
  });

  test("a tenth past it pauses now, and someone resuming the team doesn't lift it", () => {
    const at = spend({ today: 56 });
    const first = check(capsFor(o(50), at), at).control;
    assert.equal(first?.scope, "now");
    const resumed = log(first, { ...first!, kind: "resume", by: "operator", scope: null, trigger: null } as never);
    assert.equal(check(capsFor(o(50), at), at, resumed).control?.kind, "pause");
  });

  test("the team's own budget, raised or with auto-resume, never lifts a pause the organisation's made", () => {
    const at = spend({ today: 50 });
    const paused = log(check(capsFor(o(50), at), at).control);
    const limits = own({ daily: 500, autoResume: true });
    const raised = [...paused, ...log({ ...paused[0]!, kind: "budget", by: "operator", trigger: null, limits } as never)];
    assert.equal(check(capsFor(o(50), at), at, raised, limits, true).control, null);
  });

  test("beside the team's own, whichever is reached holds; both must be free before it starts again", () => {
    const at = spend({ today: 20 });
    const limits = own({ daily: 20 });
    const move = check(capsFor(o(50), at), at, [], limits);
    assert.equal(move.control?.trigger, "daily:2026-12-22", "its own");
    const later = spend({ today: 50 });
    const both = [...log(move.control), ...log(check(capsFor(o(50), later), later).control)];
    const next = spend({ day: "2026-12-23" });
    assert.equal(check(capsFor(o(50), next), next, both, limits, true).control, null, "its own budget waits for the operator");
    assert.equal(check(capsFor(o(50), next), next, both, own({ daily: 20, autoResume: true }), true).control?.kind, "resume");
  });
});
