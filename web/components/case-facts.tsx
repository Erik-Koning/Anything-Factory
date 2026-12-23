import type { Task } from "../../lib/tasks/model.ts";

// What scoring a feature settled besides its scores, on a team whose journeys are whole: the bet a new idea is, why one
// belongs to no journey, and what the architect said it builds on. Rows of the case's own list (dl.facts); nothing for a
// task with none of them.
export const hasCaseFacts = (t: Pick<Task, "bet" | "gate" | "structure">): boolean => Boolean(t.bet || t.gate?.alone || t.structure);

export function CaseFacts({ task: { bet, gate, structure } }: { task: Pick<Task, "bet" | "gate" | "structure"> }) {
  return (
    <>
      {bet ? (
        <>
          <dt>It&apos;s a bet on</dt>
          <dd>
            {bet.measure}. Worth keeping at: {bet.goal}.{" "}
            {bet.outcome
              ? `${bet.outcome.result[0]?.toUpperCase()}${bet.outcome.result.slice(1)}: ${bet.outcome.said}`
              : `The team looks on ${bet.until}.`}
          </dd>
        </>
      ) : null}
      {gate?.alone ? (
        <>
          <dt>Part of no journey</dt>
          <dd>{gate.alone}</dd>
        </>
      ) : null}
      {structure ? (
        <>
          <dt>What it builds on</dt>
          <dd>
            {structure.state === "wanted" ? (
              <span className="muted">waits for the architect&apos;s note</span>
            ) : (
              [
                structure.reuse ?? "",
                structure.note ?? "",
                `Stored data: ${structure.data ?? "no change"}`,
                structure.first?.length ? `After ${structure.first.map((id) => `#${id}`).join(", ")}` : "",
              ]
                .filter(Boolean)
                .map((part) => part.replace(/\.$/, ""))
                .join(". ")
                .concat(".")
            )}
          </dd>
        </>
      ) : null}
    </>
  );
}
