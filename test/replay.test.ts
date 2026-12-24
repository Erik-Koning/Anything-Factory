// Four teams' real histories against the packs: what moved between whom, and when, with nothing of what it was about
// (test/fixtures/replay). The dispatcher's rules must have had due, just before, what the team went on to do.
import { ROOT } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { owed } from "../lib/dispatch.ts";
import { resolveHandoffs } from "../lib/handoffs.ts";
import { type Past, replay } from "../lib/replay.ts";
import type { Event, Task } from "../lib/tasks/model.ts";

type Row = [string, string, string, string | null, string | null];
const roles = ["planner", "builder", "tester", "scaffolder", "reviewer", "security-reviewer", "approver", "innovator", "ux-specialist", "councillor"];
const EMPTY = { roles, hold: null, starts: [], branches: {}, members: [], running: {}, ledger: [] };
const histories = Object.fromEntries(
  ["one", "two", "three", "four"].map((name) => {
    const { tasks } = JSON.parse(gunzipSync(readFileSync(join(ROOT, "test", "fixtures", "replay", `${name}.json.gz`))).toString()) as {
      tasks: (Omit<Past, "history"> & { history: Row[] })[];
    };
    const past = tasks.map((t) => ({
      ...t,
      history: t.history.map(([at, by, what, to, sha]) => ({ at, by, what: to ? "" : what, ...(to ? { from: what, to } : {}), ...(sha ? { sha } : {}) })),
    }));
    return [name, past as unknown as Past[]];
  })
);
const packed = (name: string) => resolveHandoffs({ extends: name }, null).map;

// The rest of the map's hand-offs, and why a task's own history can't show one: said here, so that a new hand-off is
// either compared or accounted for.
const UNSHOWN: Record<string, string> = {
  ...Object.fromEntries(["requests", "suggestions"].map((id) => [id, "a request isn't a task, and what a stakeholder's words became isn't kept"])),
  ...Object.fromEntries(
    ["ideas", "business", "direction", "arrivals", "cycle", "finish"].map((id) => [id, "it goes by the whole graph and the team's settings"])
  ),
  ...Object.fromEntries(
    ["directed", "overturned", "question", "answered"].map((id) => [id, "it's in the answers and decisions, which hold people's words"])
  ),
  ...Object.fromEntries(["council", "close-council", "concept", "design", "approve"].map((id) => [id, "it's judged, with what was weighed left out"])),
  ...Object.fromEntries(["stopped", "waiting", "quiet"].map((id) => [id, "it's about a member, and members aren't in a task's history"])),
  ...Object.fromEntries(["rounds", "requeue", "refused", "weaker", "landed"].map((id) => [id, "a merge's own result isn't in a task's history"])),
  ...Object.fromEntries(["journey", "walk"].map((id) => [id, "an audit or a walk leaves its mark on the journey's record, not its history"])),
  research: "who was given it isn't kept",
  flaky: "it's filed as a failed check is, and what tells them apart is in the words",
};

describe("the histories", () => {
  for (const [name, past] of Object.entries(histories))
    test(`${name}: whatever the team did was due by the rules just before`, () => {
      const { seen, planner } = replay(packed("classic"), past, { roles });
      for (const event of ["task.ready", "review.changes", "merge.conflict", "task.submitted", "security.needed", "verdicts.passed"])
        assert.ok((seen[event]?.expected ?? 0) > 0, `${event}: none compared`);
      for (const [what, { unexpected }] of Object.entries({ ...seen, ...planner })) assert.deepEqual(unexpected, [], what);
    });

  test("between them they show approvals, council seats and thinking streams too, and little that no rule asks for", () => {
    const { seen, planner, byHand } = replay(packed("classic"), Object.values(histories).flat(), { roles });
    for (const event of ["proposals.waiting", "council.opened", "stream.wanted"]) assert.ok((seen[event]?.expected ?? 0) > 0, event);
    for (const stage of ["triage", "researching", "blocked"]) assert.ok((planner[stage]?.expected ?? 0) > 10, stage);
    const extra = Object.values(seen).reduce((sum, one) => sum + (one.extra ?? 0), 0);
    assert.deepEqual([extra, byHand], [30, 79], "verdicts given twice or too late, and merges of a task that wasn't in review");
  });

  // What the factory does by itself, seen by a hand-off a team adds on it.
  test("a claim that ran out, a wait that was over, a failed check and a journey closed are each seen, once", () => {
    const own = (on: string) => ({ title: on, from: "done", to: "done", on, by: "code", do: ["notify"] });
    const events = ["lease.expired", "wait.over", "checks.failed", "journey.proven"];
    const { map, problems } = resolveHandoffs(
      { extends: "classic", handoffs: Object.fromEntries(events.map((on) => [on.replace(".", "-"), own(on)])) },
      null
    );
    assert.deepEqual(problems, []);
    for (const [event, was] of Object.entries({
      "lease.expired": (e: Event) => e.from === "building" && e.to === "approved" && e.by === "watchdog",
      "wait.over": (e: Event) => e.from === "blocked" && ["watchdog", "merge-queue"].includes(e.by) && !e.sha,
      "checks.failed": (e: Event) => e.what.startsWith("added as ") && e.by === "merge-queue",
      "journey.proven": (e: Event, t: Past) => t.kind === "journey" && e.to === "done",
    })) {
      let count = 0;
      for (const t of Object.values(histories).flat())
        for (const [i, e] of t.history.entries()) {
          if (!was(e, t)) continue;
          count++;
          const task = { ...t, notes: [], body: "", title: "", history: t.history.slice(0, i + 1), createdAt: t.history[0]?.at, status: e.to ?? "triage" };
          const due = owed({ ...EMPTY, map, all: [task as unknown as Task], now: Date.parse(e.at) + 60_000 }).filter((d) => d.event === event);
          assert.equal(due.filter((d) => d.since === e.at).length, 1, `${event} on #${t.id}`);
        }
      assert.ok(count > 10, `${event}: ${count}`);
    }
  });

  test("and the rest of the map's hand-offs are accounted for", () => {
    const { handoffs } = packed("classic");
    const compared = ["start", "rework", "conflict", "review", "security", "merge", "rebased", "proposals", "seats", "stream"];
    const list = [...compared, "triage", "again", "leases", "waits", "checks", "proven"];
    assert.deepEqual([...list, ...Object.keys(UNSHOWN)].sort(), Object.keys(handoffs).sort());
  });

  test("classic gives code none of it, flow what's routine, and flow keeps risky merges with the planner", () => {
    const past = Object.values(histories).flat();
    const by = (pack: string) => Object.fromEntries(replay(packed(pack), past, { roles }).rows.map((r) => [r.handoff, r]));
    assert.ok(Object.values(by("classic")).every((r) => r.code === 0));
    const flow = by("flow");
    assert.equal(flow["review"]?.code, flow["review"]?.times);
    const risky = past.filter((t) => t.risk === "high" || !t.risk).length;
    assert.ok(risky > 0 && (flow["merge"]?.code ?? 0) < (flow["merge"]?.times ?? 0));
    const fast = by("fast");
    assert.equal(fast["merge"]?.code, fast["merge"]?.times);
  });
});
