// The Macs a team runs on, as its page shows them (server/macs-view.ts): each one's part, what's done and spent there, and
// for each thing that can be asked of it, that it can, or why not and what to run instead; and which of a person's Macs can
// be put on a team, and what stands in the way when none can.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Control, type Limits, macControl, macSaidControl, macWithdrawnControl } from "../../../lib/tasks/controls.ts";
import type { MacAsk, MacProgress } from "../../../lib/tasks/mac.ts";
import type { Task } from "../../../lib/tasks/model.ts";
import type { TeamMachine } from "../../../lib/tasks/on-team.ts";
import type { TeamDoc } from "../../../lib/tasks/teams.ts";
import { joinMarks } from "../../components/mac-marks.ts";
import type { Machine } from "../../server/machines.ts";
import { askedApart, busyWith, joining, joinsFrom, macRows, type OnTeam, ownRepo, shownAsks } from "../../server/macs-view.ts";

const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const ID = (n: number): string => `m${String(n).repeat(24)}`;

const team = (status: object = {}, more: object = {}): TeamDoc =>
  ({
    name: "shop",
    title: "Shop",
    roles: ["planner", "builder", "reviewer"],
    branch: "a6g/next",
    repo: { name: "octocat/shop", url: "https://github.com/octocat/shop" },
    status: {
      state: "active",
      members: { builder: 1, reviewer: 1 },
      machines: { lead: "studio", named: true, may: [], pushes: true },
      subscriptions: { available: [], use: {}, roles: {}, moving: {}, waiting: {} },
      at: ago(1),
      ...status,
    },
    ...more,
  }) as unknown as TeamDoc;
const record = (name: string, part: TeamMachine["part"], more: Partial<TeamMachine> = {}): TeamMachine => ({
  ...{ team: "shop", machine: `uid-${name}`, name, formerly: [], part, since: ago(9000), seen: ago(3), factory: "0.10.0" },
  ...more,
});
const projects = { dir: "~/code", repos: [], subscriptions: [{ name: "work", percent: 20 }], github: "octocat", reads: ["stop", "roles", "mac"] };
const linked = (n: number, name: string, more: Partial<Machine> = {}): Machine => ({
  ...{ id: ID(n), userId: "u1", name, linkedAt: ago(9000), lastIp: null, factory: "0.10.0", teams: [], projects, canStart: true, health: null },
  ...{ sealKey: null, at: ago(2) },
  ...more,
});
const reports = (members: Record<string, number>) => [
  { name: "shop", title: "Shop", part: "worker", store: "mongo", home: "~/code/shop-a6g", factory: "0.10.0", state: "active", planner: null, members },
];
const studio: OnTeam = { record: record("studio", "lead"), machine: linked(1, "studio") };
const mini: OnTeam = {
  record: record("mini", "worker", { subscriptions: { available: [], use: {}, roles: { builder: null }, moving: {}, waiting: {} } }),
  machine: linked(2, "mini", { teams: reports({ builder: 2 }) as Machine["teams"] }),
};

const rows = (over: Partial<Parameters<typeof macRows>[0]> = {}) =>
  macRows({ team: team(), macs: [mini, studio], tasks: [], controls: [], limits: null, ...over }, NOW);
const row = (name: string, over: Partial<Parameters<typeof macRows>[0]> = {}) => rows(over).find((one) => one.name === name) ?? assert.fail(name);

let made = 0;
const asked = (ask: MacAsk, at: string, ...said: (Partial<MacProgress> & { minutes: number })[]): Control[] => {
  const id = `k${(made += 1)}`;
  return [
    { ...macControl("shop", "web:s1", ask, at), id, version: 1 },
    ...said.map(({ minutes, ...progress }) => ({
      ...macSaidControl("shop", ask.name, { of: id, step: "picked-up", problem: null, ...progress }, ago(minutes)),
      ...{ id: `k${(made += 1)}`, version: 1 },
    })),
  ];
};
const joins: MacAsk = { do: "join", machine: ID(3), name: "attic", repo: "octocat/shop", branch: "a6g/next", use: [] };
const leaves: MacAsk = { do: "leave", machine: ID(2), name: "mini", stop: "finish" };

test("each Mac of a team: its lead first, its part, who's at work there on what, and what was spent", () => {
  const claim = (id: string, machine: string, until = ago(-10)): Task =>
    ({ id, title: `Task ${id}`, status: "building", claim: { role: "builder", machine, worktree: "", at: ago(5), until } }) as unknown as Task;
  const spend = { day: "2026-12-25", today: 30, week: 90, total: 90, machines: { mini: { today: 12, week: 40 }, studio: { today: 18, week: 50 } } };
  const there = rows({
    team: team({ spend }),
    // The last is one whose member went quiet: nobody holds it.
    tasks: [claim("4", "mini"), claim("5", "studio"), claim("6", "mini", ago(1))],
  });
  assert.deepEqual(
    there.map(({ name, part, quiet, members, tasks, spent }) => ({ name, part, quiet, members, tasks: tasks.map(({ id }) => id), spent })),
    [
      { name: "studio", part: "leads", quiet: false, members: [["builder", 1], ["reviewer", 1]], tasks: ["5"], spent: { today: 18, week: 50 } }, // prettier-ignore
      { name: "mini", part: "builds", quiet: false, members: [["builder", 2]], tasks: ["4"], spent: { today: 12, week: 40 } },
    ]
  );
  // One nobody has heard from is at nothing, whatever it said last; and one paused has nobody at work.
  const late = { record: record("mini", "worker", { seen: ago(40) }), machine: linked(2, "mini", { ...mini.machine, at: ago(41) }) };
  assert.deepEqual([row("mini", { macs: [studio, late] }).quiet, row("mini", { macs: [studio, late] }).members], [true, []]);
  assert.deepEqual(row("mini", { team: team({ state: "paused" }) }).members, []);
  // A lead that moved: the team's own report says who leads now, before the old one's record does.
  const moved = team({ machines: { lead: "mini", named: true, may: ["studio", "mini"], pushes: true } });
  assert.deepEqual(
    rows({ team: moved }).map(({ name, part }) => [name, part]),
    [
      ["mini", "leads"],
      ["studio", "stands by"],
    ]
  );
});

test("a limit on one Mac is its own by the name it has now, and one that's reached says until when", () => {
  const spend = { day: "2026-12-25", today: 30, week: 90, total: 90, since: null, machines: { mini: { today: 12, week: 40, formerly: ["old-mini"] } } };
  const limits: Limits = {
    daily: null,
    weekly: 200,
    total: null,
    since: ago(9000),
    autoResume: false,
    machines: { "old-mini": { daily: 10, weekly: null } },
  };
  const renamed = { ...mini, record: record("mini", "worker", { formerly: ["old-mini"] }) };
  const there = row("mini", { team: team({ spend }), limits, macs: [studio, renamed] });
  assert.deepEqual(there.limit, { daily: 10, weekly: null });
  assert.match(there.full ?? "", /^The team has spent .*\$12.*\$10.* on mini, so mini starts nobody more until tomorrow\.$/);
  assert.equal(row("studio", { team: team({ spend }), limits, macs: [studio, renamed] }).full, null);
});

test("what can't be asked of a Mac says why, and what to run instead", () => {
  const no = (name: string, over: Partial<Parameters<typeof macRows>[0]> = {}) => row(name, over).no;
  assert.match(no("studio").leave?.why ?? "", /leads the team, and a team can't do without its lead/);
  assert.equal(no("mini").leave, null);
  assert.equal(no("mini").limit, null);
  assert.equal(no("mini").subscriptions, null);

  // To lead, the rules have to name it, which the lead sees to when it's there; else with what to put there, beside those
  // they name already.
  assert.deepEqual([no("mini").lead, row("mini").named], [null, false]);
  const away = { ...studio, machine: linked(1, "studio", { at: ago(9000) }) };
  const alone = (lead: OnTeam, over = {}) => no("mini", { ...over, macs: [lead, mini] }).lead;
  assert.match(
    alone(away)?.why ?? "",
    /studio, which leads the team, puts that in when it's asked from here, and isn't reporting now\..*put "standby": \["mini"\] in "tasks" and commit that/
  );
  assert.equal(alone(away)?.command, "a6g register");
  assert.match(alone({ ...studio, machine: null })?.why ?? "", /and isn't linked to this site by anyone who runs the team/);
  const may = (...names: string[]) => ({ team: team({ machines: { lead: "studio", named: true, may: names, pushes: true } }) });
  assert.match(alone(away, may("studio", "attic"))?.why ?? "", /put "standby": \["attic","mini"\] in "tasks"/);
  assert.equal(no("mini", may("studio", "mini")).lead, null);
  const untold = { ...mini, machine: linked(2, "mini", { projects: null }) };
  assert.match(no("mini", { macs: [studio, untold] }).lead?.why ?? "", /isn't among them\. mini hasn't been told that it may.*By hand: in the team's/);

  // One that isn't linked, wasn't told it may, or has an older factory is taken off, or made the lead, at its own terminal.
  const as = (machine: Machine | null) => ({ ...may("studio", "mini"), macs: [studio, { ...mini, machine }] });
  for (const [machine, why] of [
    [null, /isn't linked to this site/],
    [linked(2, "mini", { projects: null }), /hasn't been told that it may/],
    [linked(2, "mini", { projects: { ...projects, reads: ["stop", "roles"] } }), /has an older factory/],
  ] as const) {
    assert.match(no("mini", as(machine)).leave?.why ?? "", why);
    assert.equal(no("mini", as(machine)).leave?.command, "a6g unregister shop");
    assert.equal(no("mini", as(machine)).lead?.command, "a6g start shop --take-over");
  }
  assert.equal(no("mini", as(null)).subscriptions?.command, "a6g subscriptions use shop <name>[,<name>…]");
  const silent = { ...mini, record: record("mini", "worker") };
  assert.match(no("mini", { macs: [studio, silent] }).subscriptions?.why ?? "", /doesn't say which subscriptions it has/);

  // A lead from before all this would pass over a limit, and take another Mac's subscriptions for its own.
  const old = { team: team({ machines: undefined }) };
  for (const each of [no("mini", old).limit, no("mini", old).subscriptions, no("mini", old).lead])
    assert.match(each?.why ?? "", /The team's lead has an older factory/);
  // One of an older factory would start past a limit of its own.
  const before = { macs: [studio, { ...mini, record: record("mini", "worker", { factory: "0.9.0" }) }] };
  assert.match(no("mini", before).limit?.why ?? "", /mini has an older factory \(0\.9\.0\), which wouldn't hold to a limit/);
  // It leaves by itself, whatever its lead has.
  assert.equal(no("mini", old).leave, null);
});

test("where another Mac gets the team's code, or what stands in the way of any", () => {
  const from = (status: object = {}, more: object = {}, macs = [studio]) => joinsFrom(team(status, more), macs, false, NOW);
  const why = (...args: Parameters<typeof from>) => {
    const said = from(...args);
    return "why" in said ? said : assert.fail("nothing in the way");
  };
  const rules = { lead: "studio", named: false, may: [], pushes: true };
  assert.deepEqual(from(), { repo: "octocat/shop", branch: "a6g/next", lead: "studio", first: false, waits: false });
  assert.deepEqual(from({ machines: rules }), { repo: "octocat/shop", branch: "a6g/next", lead: "studio", first: true, waits: false });
  const away = { ...studio, machine: linked(1, "studio", { at: ago(60) }) };
  assert.deepEqual(from({ machines: rules }, {}, [away]), { repo: "octocat/shop", branch: "a6g/next", lead: "studio", first: true, waits: true });
  // Its lead names itself first, and can only tell that an ask is the operator's when it's linked.
  const unlinked = why({ machines: rules }, {}, [{ ...studio, machine: null }]);
  assert.match(unlinked.why, /isn't linked to this site.*couldn't tell that the ask is yours/);
  assert.equal(unlinked.command, "a6g connect app");
  assert.equal("why" in from({}, {}, [{ ...studio, machine: null }]), false, "a lead that's named already has no part in it");
  assert.match(why({ machines: undefined }).why, /once its lead has the factory version/);
  assert.match(why({ machines: { ...rules, pushes: false } }).why, /pushes its work nowhere.*"push": \{"remote": "origin"\}/);
  assert.match(why({}, { repo: null }).why, /pushes its work nowhere/);
  assert.match(why({}, { repo: { name: "git.example.com/shop", url: "https://git.example.com/shop" } }).why, /this team's repository isn't there/);
});

test("every Mac of the person's that isn't on the team is there: those that can be asked, and the rest with why", () => {
  const stop = { id: "t3", level: "stop", says: "T3 Code doesn't answer" } as const;
  const health = (needs: object[]) => ({ needs }) as unknown as Machine["health"];
  const machines = [
    mini.machine ?? assert.fail(),
    linked(3, "attic"),
    linked(4, "bench", { health: health([stop]) }),
    linked(5, "cellar", { projects: { ...projects, github: null } }),
    linked(6, "den", { projects: { ...projects, reads: ["stop", "roles"] } }),
    linked(7, "eaves", { projects: null }),
    linked(8, "foyer"),
    linked(9, "studio"),
  ];
  const under = asked({ ...joins, machine: ID(8), name: "foyer" }, ago(1));
  const { able, others, asked: open } = joining(machines, [studio, mini], shownAsks(under, [studio, mini], team(), NOW), NOW);
  assert.deepEqual(
    able.map(({ name, trouble }) => [name, trouble.map(({ command }) => command)]),
    [
      ["attic", []],
      ["bench", ["t3 service restart"]],
      ["cellar", ["gh auth login"]],
      // Another Mac, with the name of one that's on the team.
      ["studio", ["a6g connect mongo --machine <name>"]],
    ]
  );
  assert.deepEqual(
    others.map(({ name, standing }) => [name, standing]),
    [
      ["den", "old"],
      ["eaves", "off"],
    ]
  );
  assert.deepEqual(open, ["foyer"]);
  assert.equal(ownRepo("Octocat/shop", "octocat"), true);
  assert.equal(ownRepo("acme/shop", "octocat"), false);
  assert.equal(ownRepo("octocat/shop", null), false);
});

test("what was asked of a Mac shows until it's done, and what stopped until it's put right or a week old", () => {
  const macs = [studio, mini];
  const shown = (controls: Control[], on = macs) => [
    rows({ controls, macs: on }).flatMap(({ name, ask }) => (ask ? [`${name}: ${ask.step}`] : [])),
    askedApart(controls, on, team(), NOW).map(({ ask, step }) => `${ask.name}: ${step}`),
  ];
  const attic: OnTeam = { record: record("attic", "worker", { since: ago(5) }), machine: linked(3, "attic") };
  // Joining: a line of its own, until its record has it on the team.
  assert.deepEqual(shown(asked(joins, ago(10), { step: "repository", minutes: 8 })), [[], ["attic: repository"]]);
  assert.deepEqual(shown(asked(joins, ago(10), { step: "done", minutes: 5 }), [...macs, attic]), [[], []]);
  const failed = asked(joins, ago(60 * 30), { step: "failed", stoppedAt: "repository", problem: "No.", minutes: 60 * 29 });
  assert.deepEqual(shown(failed), [[], ["attic: failed"]]);
  assert.deepEqual(shown(failed, [...macs, attic]), [[], []], "carried through at its terminal since");
  assert.deepEqual(shown(asked(joins, ago(60 * 24 * 9), { step: "failed", stoppedAt: "register", problem: "No.", minutes: 60 * 24 * 8 })), [[], []]);
  // Leaving: on its own line, and for a day once it's gone, since what it kept is said there.
  assert.deepEqual(shown(asked(leaves, ago(3), { step: "leaving", minutes: 2 })), [["mini: leaving"], []]);
  const left = asked(leaves, ago(9), { step: "done", minutes: 5 });
  assert.deepEqual(shown(left, [studio]), [[], ["mini: done"]]);
  assert.deepEqual(shown(left), [[], []], "it's back on the team");
  const long = asked(leaves, ago(60 * 26), { step: "done", minutes: 60 * 25 });
  assert.deepEqual(shown(long, [studio]), [[], []]);
  // One that stopped halfway keeps anybody from starting there, so it's said for as long as it does.
  const stuck = asked(leaves, ago(60 * 24 * 20), { step: "failed", problem: "No.", minutes: 60 * 24 * 20 });
  assert.deepEqual(shown(stuck), [["mini: failed"], []]);
  // Withdrawn, or cleared away.
  for (const each of [asked(joins, ago(10)), failed, stuck]) {
    const [{ id } = { id: "" }] = each;
    const back = { ...macWithdrawnControl("shop", "web:s1", id, ago(1)), id: "k999", version: 1 };
    assert.deepEqual(shown([...each, back]), [[], []]);
  }
});

test("a Mac nobody has heard from for a day may be gone for good; its lead may not be taken off for that", () => {
  const off = (hours: number, on: OnTeam, linkedToo = true): OnTeam => ({
    record: on.record && { ...on.record, seen: ago(hours * 60) },
    machine: linkedToo && on.machine ? { ...on.machine, at: ago(hours * 60) } : null,
  });
  assert.equal(row("mini").gone, null);
  assert.equal(row("mini", { macs: [studio, off(20, mini)] }).gone, null);
  assert.equal(row("mini", { macs: [studio, off(30, mini)] }).gone, "not heard from for 30 hours");
  assert.equal(row("mini", { macs: [studio, off(90, mini, false)] }).gone, "not heard from for 3 days");
  assert.equal(row("mini", { macs: [studio, { ...off(90, mini), machine: mini.machine }] }).gone, null, "its link still reports");
  assert.equal(row("studio", { macs: [off(90, studio), mini] }).gone, null);
});

test("a Mac that's at one thing isn't asked another, but those who finish there can still be stopped", () => {
  const state = (ask: MacAsk, ...said: Parameters<typeof asked>[2][]) => shownAsks(asked(ask, ago(3), ...said), [studio, mini], team(), NOW)[0] ?? null;
  assert.equal(busyWith(null), null);
  assert.match(busyWith(state(leaves))?.why ?? "", /mini was asked to leave the team already/);
  assert.equal(busyWith(state(leaves), true), null);
  assert.ok(busyWith(state({ ...leaves, stop: "now" }), true));
  // The page says so before anyone types a code.
  const { no } = row("mini", { controls: asked(leaves, ago(3)), team: team({ machines: { lead: "studio", named: true, may: ["mini"], pushes: true } }) });
  assert.match(no.lead?.why ?? "", /mini was asked to leave the team already, and isn't done: withdraw that first/);
  assert.equal(no.leave, null);
  // Nobody carries on stopping those at work for hours: that's over, and can be asked again.
  assert.equal(busyWith(state({ ...leaves, stop: "now" }, { step: "leaving", minutes: 60 * 20 })), null);
  assert.equal(busyWith(state(leaves, { step: "failed", problem: "No.", minutes: 1 })), null);
});

test("the marks of a Mac joining say how far it has got, and the lead's part before the Mac has begun", () => {
  const marks = (step: string, more: object = {}) => joinMarks({ step, stoppedAt: null, lost: false, own: "picked-up", ...more } as never);
  assert.deepEqual(marks("waiting", { own: null }), { at: -1, states: ["todo", "todo", "todo", "todo"] });
  assert.deepEqual(marks("naming", { own: null }), { at: 1, states: ["todo", "now", "todo", "todo"] });
  assert.deepEqual(marks("waits"), { at: 1, states: ["done", "now", "todo", "todo"] });
  assert.deepEqual(marks("register", { lost: true }), { at: 3, states: ["done", "done", "done", "stopped"] });
  assert.deepEqual(marks("failed", { stoppedAt: "repository" }), { at: 2, states: ["done", "done", "stopped", "todo"] });
  assert.deepEqual(marks("refused", { own: "refused" }), { at: 0, states: ["stopped", "todo", "todo", "todo"] });
  assert.deepEqual(marks("done").states, ["done", "done", "done", "done"]);
});
