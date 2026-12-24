// What a task's making is marked with, beside its kind: held out of code's hands, a thinking stream, throwaway versions to pick from, and the small
// findings built on one branch. And the versions themselves, on the task's page. Server-only, like ui.tsx.
import { groupLabel } from "../../lib/tasks/group.ts";
import { awaitsStream, heldLabel, isHeld, streamLabel, type Task } from "../../lib/tasks/model.ts";
import { awaitsPrototype, type Prototype, prototypeLabel, readyToPick } from "../../lib/tasks/prototype.ts";
import { Chip } from "./ui.tsx";

export function TaskMarks({ task }: { task: Task }) {
  return (
    <>
      {/* The factory's code leaves it alone: the task's page says who asked for that, why, and how it's lifted. */}
      {isHeld(task) ? <Chip tone="caution">{heldLabel(task)}</Chip> : null}
      {/* Marked for a thinking stream: held from claims until its concept is settled. */}
      {task.stream ? <Chip tone={awaitsStream(task) ? "caution" : ""}>{streamLabel(task)}</Chip> : null}
      {/* Held until the operator has picked a version, or none. */}
      {task.prototype ? <Chip tone={awaitsPrototype(task) ? "caution" : ""}>{prototypeLabel(task)}</Chip> : null}
      {task.group ? <Chip tone="">{groupLabel(task)}</Chip> : null}
    </>
  );
}

// Someone's reason, to carry on from or close with one full stop.
const reason = (text: string): string => text.trim().replace(/\.+$/, "");
// How it stands with the versions, in a sentence.
function standing(p: Prototype): string {
  if (p.picked?.off) return `Called off: ${reason(p.picked.why)}. It's built as it's written.`;
  if (p.picked)
    return p.picked.n === null
      ? `None was picked: ${reason(p.picked.why)}. It's built as it's written.`
      : `Version ${p.picked.n} was picked: ${reason(p.picked.why)}.`;
  return readyToPick(p)
    ? "They're all in, to pick from. Nobody builds it until one is picked, or none."
    : `${p.want} were asked for. Nobody builds it until they're in and one is picked, or none.`;
}

export function Prototypes({ prototype: p }: { prototype: Prototype }) {
  return (
    <section className="panel" aria-labelledby="versions">
      <h2 id="versions">Throwaway versions</h2>
      <p className="small">
        {reason(p.why)}. {standing(p)} <span className="muted">None of them is ever merged: what&apos;s picked is built again, properly.</span>
      </p>
      {p.versions.length ? (
        <ol className="plain rows small">
          {p.versions.map((v) => (
            <li key={v.n}>
              <div className="head">
                <b>
                  {v.n}. {v.idea}
                </b>
                {p.picked && !p.picked.off && p.picked.n === v.n ? <Chip tone="ok">picked</Chip> : v.sha ? null : <Chip tone="">being made</Chip>}
              </div>
              {v.see ? <p>To see it: {v.see}</p> : null}
              {v.walk?.length ? (
                <details>
                  <summary>Going through it</summary>
                  <ul>
                    {v.walk.map((step, i) => (
                      <li key={i}>
                        {step.did}: <span className="muted">{step.saw}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
