// Where the last ask about something stands, on the card it was made from: on its way, done, or what its Mac said when it
// couldn't. The overview's Controls say it too, but not everyone who may answer sees those.
import { type ActionState, actionOpen } from "../../lib/tasks/controls.ts";
import { actionSaid } from "../server/views.ts";
import { Ago, Chip } from "./ui.tsx";

export function LastAsk({ last }: { last: ActionState | null }) {
  if (!last) return null;
  const { outcome, said } = last;
  return (
    <div className="actions-done small">
      <div className="head">
        <span>{actionSaid(last.control)}</span>
        <Chip tone={outcome === "failed" ? "warn" : outcome === "done" ? "ok" : "caution"}>{outcome}</Chip>
        <span className="muted">
          <Ago at={last.at} />
        </span>
      </div>
      {said ? <p className="said">{said}</p> : actionOpen(last) ? <p className="said">The team&apos;s Mac does it within a minute.</p> : null}
    </div>
  );
}
