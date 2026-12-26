// The steps a Mac goes through to build for a team (lib/tasks/mac.ts), in the same words wherever they're shown: the row of
// marks on a Mac being put on it, and "What happens next" beside the form that asks. The team's lead says the second.
import type { MacState, MacStep } from "../../lib/tasks/mac.ts";
import type { MarkState } from "./marks.tsx";

export const JOIN_MARKS: { steps: MacStep[]; label: string }[] = [
  { steps: ["picked-up"], label: "Picked up" },
  { steps: ["waits", "naming", "named"], label: "Lead named" },
  { steps: ["repository"], label: "Code" },
  { steps: ["register"], label: "Registered" },
];
// Each mark's state, and which has been reached (-1: none yet).
export function joinMarks({ step, stoppedAt, lost, own }: Pick<MacState, "step" | "stoppedAt" | "lost" | "own">): { at: number; states: MarkState[] } {
  const reached = step === "failed" || step === "refused" ? (stoppedAt ?? "picked-up") : step;
  const at = JOIN_MARKS.findIndex(({ steps }) => (steps as string[]).includes(reached));
  const stopped = step === "failed" || step === "refused" || lost;
  return {
    at,
    states: JOIN_MARKS.map((_, index): MarkState => {
      if (step === "done") return "done";
      // The lead has said its part before the Mac has the ask.
      if (at < 0 || index > at || (index === 0 && at > 0 && own === null)) return "todo";
      return index < at ? "done" : stopped ? "stopped" : "now";
    }),
  };
}
