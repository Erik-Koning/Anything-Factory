// The key to both drawings of the task graph (components/task-graph.tsx, components/level-graph.tsx), in one
// vocabulary: what each kind of card means, what the lines mean, and the tag on the operator's own work. It lists only
// what the drawing has.
import { atWorkNow, cardKind, type Decided, LEVEL_KINDS, lineage, originOf } from "../../lib/tasks/graph.ts";
import type { Task } from "../../lib/tasks/model.ts";
import { PixelLoader } from "./pixel-loader.tsx";

// Who a task came from, for the person looking: "from you" to the operator ("from the operator" to anyone else); for
// work someone asked for, who asked, and for the team's own, which member added it, as the board says them
// (server/origin.ts gives `said`: "requested by customer", "by the planner"). Without it, in the graph's own words.
export function originFor(you: boolean, said?: (task: Task) => string): (task: Task) => string {
  return (task) => {
    const origin = originOf(task);
    if (origin === "operator") return you ? "from you" : "from the operator";
    const words = said?.(task);
    if (!words || (origin === "requested" && words.startsWith("by the ")))
      return origin === "requested" ? "requested by a stakeholder" : `added by the ${task.by}`;
    return words.startsWith("by the ") ? `added ${words}` : words;
  };
}

// What a drawing of these tasks has in it, for the key.
export interface Drawn {
  cards: Set<string>;
  decisions: boolean;
  first: boolean;
  waits: boolean;
  operators: boolean;
  // Work someone is on now, wearing Claude's asterisk.
  working: boolean;
}
// `led`: done work drawn faded, where a run of the queue picks up from (graph.ts queuedView). `working`: the tasks
// someone is on now (server/activity.ts workingNow); else those built under a live lease.
export function drawnIn(
  tasks: Task[],
  decisions: Decided[] = [],
  { led, working }: { led?: ReadonlySet<string> | undefined; working?: ReadonlySet<string> | undefined } = {}
): Drawn {
  const shown = tasks.filter((t) => t.status !== "rejected" && t.kind !== "direction");
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const ids = new Set(shown.map((t) => t.id));
  const work = shown.filter((t) => t.kind !== "journey");
  const cards = new Set(
    work.map((t) =>
      t.status === "done"
        ? led?.has(t.id)
          ? "led"
          : "done"
        : t.status === "building" || t.status === "review"
          ? "building"
          : ({
              [LEVEL_KINDS.ready]: "ready",
              [LEVEL_KINDS.waiting]: "waiting",
              [LEVEL_KINDS.unapproved]: "unapproved",
              [LEVEL_KINDS.question]: "question",
              [LEVEL_KINDS.blocked]: "blocked",
            }[cardKind(t, byId)] ?? "waiting")
    )
  );
  return {
    cards,
    decisions: lineage(shown, decisions).length > 0,
    first: work.some((t) => t.after.some((id) => ids.has(id) && byId.get(id)?.kind !== "journey")),
    waits: work.some((t) => t.status === "blocked" && (t.wait?.on ?? []).some((id) => ids.has(id))),
    operators: shown.some((t) => originOf(t) === "operator"),
    working: work.some((t) => (working ? working.has(t.id) : atWorkNow(t))),
  };
}

export function GraphKey({ drawn, you, hint }: { drawn: Drawn; you: boolean; hint?: string }) {
  const card = (key: string, swatch: string, words: string) =>
    drawn.cards.has(key) ? (
      <li key={key}>
        <i className={`swatch ${swatch}`} aria-hidden="true" />
        {words}
      </li>
    ) : null;
  return (
    <div className="graph-key">
      <ul aria-label="What the cards mean">
        {card("ready", "k-ready", "Ready to build")}
        {card("building", "k-task under-way", "In progress")}
        {drawn.working ? (
          <li>
            <PixelLoader kind="spark" size="s" />
            at work now
          </li>
        ) : null}
        {card("done", "k-done", "Done")}
        {card("led", "k-done led", "Done last before it")}
        {card("waiting", "k-waiting", "Waiting on other work")}
        {card("unapproved", "k-unapproved", "Not approved yet")}
        {card("question", "k-question", `A question for ${you ? "you" : "the operator"}`)}
        {card("blocked", "k-blocked", "Blocked")}
        {drawn.decisions ? (
          <li>
            <i className="swatch k-decision" aria-hidden="true" />
            Team decision
          </li>
        ) : null}
        {drawn.operators ? (
          <li>
            <span className="you-tag">{you ? "You" : "Operator"}</span>
            {you ? "work you gave" : "work the operator gave"}
          </li>
        ) : null}
      </ul>
      <ul aria-label="What the lines mean">
        {drawn.first ? (
          <li>
            <i className="stroke" aria-hidden="true" />
            comes first
          </li>
        ) : null}
        {drawn.decisions ? (
          <li>
            <i className="stroke stroke-decision stroke-dashed" aria-hidden="true" />
            decision was about
          </li>
        ) : null}
        {drawn.decisions ? (
          <li>
            <i className="stroke stroke-decision" aria-hidden="true" />
            decision led to
          </li>
        ) : null}
        {drawn.waits ? (
          <li>
            <i className="stroke stroke-waits" aria-hidden="true" />
            blocked until it's done
          </li>
        ) : null}
        {hint ? <li className="hint">{hint}</li> : null}
      </ul>
    </div>
  );
}
