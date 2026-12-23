// A journey's record and panel as the task page shows them (server/journey-view.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { journeyView } from "../../server/journey-view.ts";
import { type JourneyWhole, mergeOf, newWhole, recordFrom, type JourneyRecord } from "../../../lib/tasks/journey.ts";
import { newTask, type Task } from "../../../lib/tasks/model.ts";

const cell = { sees: "the total, with shipping", next: "pay, or go back to the list", told: "the page says it" };
const record = recordFrom({
  goal: "somebody gives one thing",
  people: [
    { id: "donor", who: "a first-time giver", wants: "to give", knows: "the address", opens: "/", device: "phone" },
    { id: "receiver", who: "who it's for", wants: "to know", knows: "their page", opens: "/mine", walks: false },
  ],
  states: [
    { id: "start", kind: "start", what: "nothing chosen", cells: { donor: cell, receiver: "not involved: nothing is given yet" } },
    { id: "given", kind: "end", what: "ordered", cells: { donor: cell, receiver: cell } },
    { id: "refused", kind: "stop", what: "card refused", cells: { donor: cell, receiver: "not involved: nothing was promised" } },
  ],
  varies: [{ id: "how-many", what: "how many are given", values: ["one", "five"] }],
  measure: { what: "gifts finished", where: "the admin page" },
}) as JourneyRecord;
const task = (fields: Partial<Task>): Task =>
  ({ ...newTask({ team: "t", title: "Give", kind: "journey", status: "approved", by: "planner" }), id: "1", version: 1, ...fields }) as Task;
const whole = (more: Partial<JourneyWhole> = {}): JourneyWhole => ({ ...newWhole(["walker", "tester"]), record, ...more });

test("a journey without a record of its own shows none", () => {
  assert.equal(journeyView(task({}), []), null);
});
test("people across, states down; what's missing first, then the panel, then whole", () => {
  assert.match(journeyView(task({ journey: newWhole(["tester"]) }), [])?.stands ?? "", /Not ready to build: it has no record/);
  const early = journeyView(task({ journey: whole() }), []);
  assert.match(early?.stands ?? "", /read by the tester/);
  assert.deepEqual(early?.readers, [{ role: "tester", read: false }]);
  assert.deepEqual(
    early?.states[0]?.cells.map((c) => [c.who, c.said.length, c.none]),
    [
      ["donor", 3, null],
      ["receiver", 0, "nothing is given yet"],
    ]
  );
  const reads = [{ role: "tester", edition: 1, at: "2026-12-01T00:00:00Z", checked: "all", gaps: [] }];
  const built = task({ id: "2", kind: "feature", parent: "1", status: "done", sha: "a".repeat(40) });
  const j = task({ journey: whole({ reads }) });
  const view = journeyView(j, [j, built]);
  assert.match(view?.stands ?? "", /0 of 2 have passed it/);
  assert.deepEqual(
    view?.panel.map((s) => [s.seat, s.words]),
    [
      ["walker, as donor", "to sit"],
      ["tester", "to sit"],
    ]
  );
  const passed = ["walker:donor", "tester"].map((seat) => ({
    seat,
    verdict: "pass" as const,
    did: "went through all of it",
    found: [],
    ...(seat === "tester" ? { tried: ["how-many"] } : {}),
    sha: "a".repeat(40),
    covers: [mergeOf(built)],
    edition: 1,
    round: 1,
    at: "2026-12-02T00:00:00Z",
  }));
  const done = task({ journey: whole({ reads, verdicts: passed }) });
  assert.match(journeyView(done, [done, built])?.stands ?? "", /^Whole:/);
  assert.deepEqual(journeyView(done, [done, built])?.varies, [{ what: "how many are given", values: ["one", "five"] }]);
});
