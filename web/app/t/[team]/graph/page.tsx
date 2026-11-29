import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { drawnIn, GraphKey, originFor } from "../../../../components/graph-key.tsx";
import { GraphSteps, NeedsYouIn } from "../../../../components/graph-steps.tsx";
import { LevelGraph } from "../../../../components/level-graph.tsx";
import { reviewOf } from "../../../../../lib/tasks/decisions.ts";
import { levelDiagram, lineage } from "../../../../../lib/tasks/graph.ts";
import { can } from "../../../../server/access.ts";
import { originsFor } from "../../../../server/origin.ts";
import { controlsFor, decisionsFor, readAhead, tasksOf, teamFor } from "../team.ts";

export const metadata: Metadata = { title: "Graph" };

// The task graph by level (lib/tasks/graph.ts): the journeys, each one's tasks a level down, and what's inside those
// further down. ?at=<id> opens the level inside that card, or the one a task or a decision is on
// (components/level-graph.tsx). What the team decided in the operator's place is drawn with it, for those who may read
// the decision log: each flagged decision a dated card before the task it was decided on and the work that followed.
// Every card says where the work stands and who it came from, and the key above it says what the rest means. On a
// phone, the same graph is a list in order (components/graph-steps.tsx): the journey ?at= names, or all of them.
export default async function GraphPage({ params, searchParams }: { params: Promise<{ team: string }>; searchParams: Promise<{ at?: string }> }) {
  const { team: name } = await params;
  const { at } = await searchParams;
  readAhead(name, "decisions", "controls");
  const { viewer, team } = await teamFor(name);
  if (!can(viewer, "team:board", team.name)) notFound();
  const reads = can(viewer, "decisions:read", team.name);
  const [tasks, decisions, controls] = await Promise.all([
    tasksOf(team.name),
    reads ? decisionsFor(team.name) : Promise.resolve([]),
    reads ? controlsFor(team.name) : Promise.resolve([]),
  ]);
  const records = new Map(decisions.map((d) => [d.id, d]));
  const drawn = lineage(
    tasks.filter((t) => t.status !== "rejected"),
    decisions
  );
  const you = can(viewer, "proposals:decide", team.name);
  const origin = originFor(you, (await originsFor(team.name, viewer)).of);
  const taskHref = (t: { id: string }) => `/t/${team.name}/tasks/${t.id}`;
  const decisionHref = (d: { id: string }) => `/t/${team.name}/decided?all=yes#${d.id}`;
  // The band the list keeps to: the journey asked for, the one a task asked for is in, or the work in none.
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const asked = at ? (byId.get(at) ?? null) : null;
  const decidedOn = at && !asked ? drawn.find((l) => l.decision.id === at) : undefined;
  const home = asked ?? byId.get([...(decidedOn?.on ?? []), ...(decidedOn?.led ?? [])][0] ?? "") ?? null;
  const journey = home?.kind === "journey" ? home : home?.parent ? byId.get(home.parent) : undefined;
  const only = at === "none" ? "none" : journey?.kind === "journey" ? `j${journey.id}` : home ? "none" : null;
  return (
    <section className="panel" aria-labelledby="graph">
      <h2 id="graph">Graph</h2>
      {tasks.some((t) => t.status !== "rejected") ? (
        <>
          <p className="small muted graph-how graph-how-wide">
            Double-click a journey (or press its ⊞) to open it; Esc goes back out. ↗ opens a card&apos;s page.
          </p>
          <p className="small muted graph-how graph-how-narrow">
            Each journey&apos;s work in the order it has to happen; what shares a step can happen at the same time. Tap a title to open it.
          </p>
          <GraphSteps
            tasks={tasks}
            decisions={decisions}
            origin={origin}
            you={you}
            taskHref={taskHref}
            decisionHref={decisionHref}
            only={only}
            all={`/t/${team.name}/graph`}
          />
          <div className="graph-drawing">
            <NeedsYouIn tasks={tasks} decisions={decisions} you={you} taskHref={taskHref} decisionHref={decisionHref} fold />
            <GraphKey drawn={drawnIn(tasks, decisions)} you={you} />
            <LevelGraph
              diagram={levelDiagram(tasks, {
                title: team.title || team.name,
                href: taskHref,
                decisions,
                decisionHref,
                // The review in force: one asked for counts before the team's machine has written it onto the record.
                reviewed: (d) => {
                  const record = records.get(d.id);
                  return (record ? reviewOf(record, controls)?.verdict : null) ?? null;
                },
                origin,
                you,
              })}
              filename={`${team.name}-task-graph`}
              moments={Object.fromEntries(drawn.map((line) => [line.decision.id, line.decision.at]))}
            />
          </div>
        </>
      ) : (
        <p className="empty">No tasks yet.</p>
      )}
    </section>
  );
}
