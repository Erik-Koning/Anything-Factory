// The queue in the task graph (lib/tasks/graph.ts queuedView): only the features queued to be built and the work under
// way, inside the journeys that hold them, with the task done last before each run of it faded, what else comes before
// one and isn't drawn said on its card, and the next one marked. Work under way is at work in every drawing. A
// direction proposal is never drawn as work.
import "./helpers.ts";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  agoWords,
  atWorkNow,
  heldWords,
  layout,
  LEVEL_KINDS,
  levelDiagram,
  levels,
  NO_JOURNEY,
  queuedView,
  sinceWords,
  tasksIn,
} from "../lib/tasks/graph.ts";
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
  task("3", {
    parent: "1",
    status: "building",
    branch: "a6g/t-3",
    claim: { role: "builder", machine: "studio", worktree: "/w/3", at: new Date().toISOString(), until: new Date(Date.now() + 600_000).toISOString() },
  }),
  task("4", { parent: "1", after: ["3"] }),
  task("5", { parent: "1", after: ["2"] }),
  task("6", { status: "triage", by: "innovator" }),
  task("7", { kind: "bug", severity: "minor" }),
  task("8", { kind: "direction", status: "researching" }),
];
type Node = { id: string; description?: string; team?: string; label?: string; kind?: string; status?: string };

describe("the queue in the graph", () => {
  test("the planner's count: features not begun, in the order a builder takes them; their journeys; what's before them", () => {
    const view = queuedView(GRAPH);
    assert.deepEqual(
      view.queued.map((t) => t.id),
      ideasQueued(GRAPH)
        .map((t) => t.id)
        .sort((a, b) => view.queued.findIndex((t) => t.id === a) - view.queued.findIndex((t) => t.id === b))
    );
    assert.deepEqual([...view.ids].sort(), ["1", "2", "3", "4", "5", "6"]);
    assert.deepEqual(
      view.active.map((t) => t.id),
      ["3"]
    );
    assert.deepEqual([...view.led], ["2"], "#5 picks up after #2; #4 after #3, which is drawn");
    assert.equal(view.next, "5");
    assert.equal(view.before.has("4"), false, "the work under way before it is drawn");
    assert.equal(view.before.has("5"), false, "what's done before it needs no word");
    assert.equal(tasksIn(GRAPH, "1"), 4);
    assert.equal(tasksIn(GRAPH, NO_JOURNEY), 2, "a direction proposal isn't work");
  });

  test("drawn: the queue and the work under way, each journey saying how many are queued, the next tagged", () => {
    const view = queuedView(GRAPH);
    const doc = levelDiagram(GRAPH, { title: "Fixture", queued: view }) as { nodes: Node[] };
    const ids = doc.nodes.filter((n) => !n.id.startsWith("bar:")).map((n) => n.id);
    assert.deepEqual(ids.sort(), [NO_JOURNEY, "t1", "t2", "t3", "t4", "t5", "t6"].sort());
    const node = (id: string) => doc.nodes.find((n) => n.id === id)!;
    assert.match(node("t1").description ?? "", /2 of 4 tasks queued · 1 in progress\n1 ready to build · 1 waiting on other work/);
    assert.match(node(NO_JOURNEY).description ?? "", /^1 of 2 tasks queued\n1 not approved yet$/);
    assert.equal(node("t5").team, "Next");
    assert.match(node("t5").description ?? "", /^next to build/);
    assert.match(node("t4").description ?? "", /^waits on #3/);
    // At work: the task under way, and its journey.
    assert.equal(node("t3").status, "active");
    assert.match(node("t3").description ?? "", /^the builder is on it/);
    assert.equal(node("t1").status, "active");
    assert.equal(node("t4").status, undefined);
    // Faded: done last before #5, saying when and what it leads into.
    assert.equal(node("t2").kind, LEVEL_KINDS.lead);
    assert.match(node("t2").description ?? "", /^done (just now|\d+ (min|h|d) ago) · leads into #5 · added by the planner$/);
    // The whole graph never draws the proposal either; the list's layout keeps to the queue when asked.
    assert.ok(!levels(GRAPH).some((c) => c.id === "8"));
    assert.deepEqual(
      layout(GRAPH, { only: view.ids })
        .placed.map((p) => p.task.id)
        .sort(),
      ["2", "3", "4", "5", "6"]
    );
  });

  test("the task done last before a run: only where a run starts, the latest of those it comes after", () => {
    const done = (id: string, day: number, fields: Partial<Task> = {}): Task => {
      const when = new Date(Date.UTC(2026, 10, day)).toISOString();
      return task(id, {
        parent: "10",
        status: "done",
        updatedAt: when,
        history: [{ at: when, by: "planner", what: "review → done", from: "review", to: "done" }],
        ...fields,
      });
    };
    const tasks = [
      task("10", { kind: "journey", title: "Pay", status: "approved" }),
      done("11", 1),
      done("12", 3),
      done("13", 2),
      task("14", { parent: "10", after: ["11", "12", "13"] }),
      task("15", { parent: "10", after: ["14", "11"] }),
      task("16", { parent: "10", status: "building", branch: "a6g/t-16", after: ["13"] }),
      task("17", { parent: "10", kind: "chore", after: ["12"] }),
    ];
    const view = queuedView(tasks);
    assert.deepEqual([...view.led].sort(), ["12", "13"], "#14 after #12, done last; #16 after #13; #15 comes after #14, drawn");
    assert.ok(!view.ids.has("11"));
    assert.ok(!view.ids.has("17"), "a chore isn't queued, so what it comes after isn't drawn for it");
    // How long ago, the same wherever its reader is.
    const doc = levelDiagram(tasks, { title: "Fixture", queued: view, now: Date.UTC(2026, 10, 3, 5) }) as { nodes: Node[] };
    assert.match(doc.nodes.find((n) => n.id === "t12")!.description ?? "", /^done 5 h ago · leads into #14 · /);
  });

  test("at work only while someone is on it: a lease run out, or a review nobody has taken up, is in progress but still", () => {
    const lapsed = GRAPH.map((t) => (t.id === "3" ? { ...t, claim: { ...t.claim!, until: new Date(Date.now() - 60_000).toISOString() } } : t));
    const view = queuedView(lapsed);
    assert.deepEqual(
      view.active.map((t) => t.id),
      ["3"],
      "still drawn with the queue"
    );
    const doc = levelDiagram(lapsed, { title: "Fixture", queued: view }) as { nodes: Node[] };
    const node = (id: string) => doc.nodes.find((n) => n.id === id)!;
    assert.equal(node("t3").kind, LEVEL_KINDS.progress);
    assert.equal(node("t3").status, undefined);
    assert.match(node("t3").description ?? "", /^held by the builder/, "held, but nobody on it now");
    assert.equal(node("t1").status, undefined, "nor is its journey at work");
    assert.match(node("t1").description ?? "", /· 1 in progress/);
    // In review: at work while the team reports a reviewer at work, which the web app says (`working`).
    const review = task("9", { parent: "1", status: "review", branch: "a6g/t-9" });
    assert.equal(atWorkNow(review), false);
    assert.equal(atWorkNow(review, { reviewing: true }), true);
    const reviewed = levelDiagram([...lapsed, review], { title: "Fixture", working: new Set(["9"]) }) as { nodes: Node[] };
    assert.equal(reviewed.nodes.find((n) => n.id === "t9")!.status, "active");
    assert.equal(reviewed.nodes.find((n) => n.id === "t1")!.status, "active");
    assert.equal(reviewed.nodes.find((n) => n.id === "t3")!.status, undefined);
  });

  test("who is on a task says for how long, since they claimed it; not one just claimed, nor one only held", () => {
    const claim = { role: "builder", machine: "studio", worktree: "/w/3", at: "2026-11-03T05:00:00.000Z", until: "2026-11-03T09:00:00.000Z" };
    const at = (minutes: number) => Date.parse(claim.at) + minutes * 60_000;
    assert.equal(heldWords(claim, true, at(0.5)), "the builder is on it");
    assert.equal(heldWords(claim, true, at(12)), "the builder has been on it 12 min");
    assert.equal(heldWords(claim, true, at(200)), "the builder has been on it 3 h");
    assert.equal(heldWords(claim, true, at(3 * 24 * 60)), "the builder has been on it 3 d");
    assert.equal(heldWords(claim, false, at(200)), "held by the builder", "its lease run out: nobody is on it");
    assert.equal(heldWords({ ...claim, at: "" }, true, at(12)), "the builder is on it", "a time that can't be read is left out");
    assert.equal(sinceWords(claim.at, at(-5)), null, "nor one a clock running behind puts in the future");
    assert.equal(agoWords(claim.at, at(12)), "12 min ago");
    assert.equal(agoWords(claim.at, at(0)), "just now");
    assert.equal(agoWords("", at(0)), "at a time unknown");
    // On its card, as the drawing's own clock has it.
    const held = GRAPH.map((t) => (t.id === "3" ? { ...t, claim } : t));
    const doc = levelDiagram(held, { title: "Fixture", now: at(47) }) as { nodes: Node[] };
    assert.equal(doc.nodes.find((n) => n.id === "t3")!.description, "the builder has been on it 47 min · added by the planner");
  });

  test("the whole graph: work someone is on, and the journeys it's in, are at work; nothing is faded", () => {
    const doc = levelDiagram(GRAPH, { title: "Fixture" }) as { nodes: Node[] };
    const node = (id: string) => doc.nodes.find((n) => n.id === id)!;
    assert.equal(node("t3").status, "active");
    assert.equal(node("t1").status, "active");
    assert.equal(node("t2").kind, LEVEL_KINDS.done);
    assert.ok(!doc.nodes.some((n) => n.kind === LEVEL_KINDS.lead));
  });
});
