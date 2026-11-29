// The queue in the task graph (lib/tasks/graph.ts queuedView): only the features queued to be built, inside the
// journeys that hold them, with what comes before one and isn't drawn said on its card, and the next one marked. A
// direction proposal is never drawn as work.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { layout, levelDiagram, levels, NO_JOURNEY, queuedView, tasksIn } from "../lib/tasks/graph.ts";
import { ideasQueued, newTask, type Task } from "../lib/tasks/model.ts";

let at = 0;
const task = (id: string, fields: Partial<Task>): Task =>
  ({
    ...newTask({ team: "fixture", title: `Task ${id}`, kind: "feature", status: "approved", by: "planner" }),
    id,
    version: 1,
    createdAt: new Date(Date.UTC(2026, 10, 1, 0, ++at)).toISOString(),
    ...fields,
  }) as Task;

const GRAPH: Task[] = [
  task("1", { kind: "journey", title: "Book a class", status: "approved" }),
  task("2", { parent: "1", status: "done" }),
  task("3", { parent: "1", status: "building", branch: "a6g/t-3" }),
  task("4", { parent: "1", after: ["3"] }),
  task("5", { parent: "1", after: ["2"] }),
  task("6", { status: "triage", by: "innovator" }),
  task("7", { kind: "bug", severity: "minor" }),
  task("8", { kind: "direction", status: "researching" }),
];
type Node = { id: string; description?: string; team?: string; label?: string };

describe("the queue in the graph", () => {
  test("the planner's count: features not begun, in the order a builder takes them; their journeys; what's before them", () => {
    const view = queuedView(GRAPH);
    assert.deepEqual(
      view.queued.map((t) => t.id),
      ideasQueued(GRAPH)
        .map((t) => t.id)
        .sort((a, b) => view.queued.findIndex((t) => t.id === a) - view.queued.findIndex((t) => t.id === b))
    );
    assert.deepEqual([...view.ids].sort(), ["1", "4", "5", "6"]);
    assert.equal(view.next, "5");
    assert.deepEqual(view.before.get("4"), ["after #3, in progress"]);
    assert.equal(view.before.has("5"), false, "what's done before it needs no word");
    assert.equal(tasksIn(GRAPH, "1"), 4);
    assert.equal(tasksIn(GRAPH, NO_JOURNEY), 2, "a direction proposal isn't work");
  });

  test("drawn: only the queue, each journey saying how many of its tasks are queued, the next tagged", () => {
    const view = queuedView(GRAPH);
    const doc = levelDiagram(GRAPH, { title: "Fixture", queued: view }) as { nodes: Node[] };
    const ids = doc.nodes.filter((n) => !n.id.startsWith("bar:")).map((n) => n.id);
    assert.deepEqual(ids.sort(), [NO_JOURNEY, "t1", "t4", "t5", "t6"].sort());
    const node = (id: string) => doc.nodes.find((n) => n.id === id)!;
    assert.match(node("t1").description ?? "", /2 of 4 tasks queued\n1 ready to build · 1 waiting on other work/);
    assert.match(node(NO_JOURNEY).description ?? "", /^1 of 2 tasks queued\n1 not approved yet$/);
    assert.equal(node("t5").team, "Next");
    assert.match(node("t5").description ?? "", /^next to build/);
    assert.match(node("t4").description ?? "", /after #3, in progress/);
    // The whole graph never draws the proposal either; the list's layout keeps to the queue when asked.
    assert.ok(!levels(GRAPH).some((c) => c.id === "8"));
    assert.deepEqual(
      layout(GRAPH, { only: view.ids })
        .placed.map((p) => p.task.id)
        .sort(),
      ["4", "5", "6"]
    );
  });
});
