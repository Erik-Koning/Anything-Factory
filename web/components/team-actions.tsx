// What an admin can do to a team, beside its name on every one of its pages: stop it or pause it (or resume it), and
// behind ⋯ the less used: restart its planner or its environment, upgrade its factory, wake it, delete it. Each press
// completes at once, says so in a toast, and the team's Mac applies it within a minute; the overview's Controls panel
// shows how each went. Only deleting asks for more: the team's name, typed, and a code from the authenticator.
//
// For an emergency, Stop and interrupt doesn't wait for anyone: the team stops, and every member at work and the
// planner's turn are interrupted (lib/actions.ts interruptTeam), after a dialog that says so. On a team stopped
// already it interrupts what's still finishing its turn.
//
// A pause can end by itself when the usage limit the team waits on resets, for a team stopped because its subscription
// was used up: a tick in the Pause dialog, and for a team stopped already, under ⋯ (where it's taken back too). Offered
// where the team's Mac will read it (it reports that), and not while the budget paused the team, which waits for the
// budget.
import { controlAction, teamAction } from "../app/t/[team]/actions.ts";
import { LIMITS } from "../server/access.ts";
import {
  ACTION_WORDS,
  actionsOf,
  budgetHolds,
  type Control,
  holdOf,
  journeysUnderWay,
  type Task,
  type TeamAction,
  type TeamDoc,
} from "../server/factory.ts";
import { controlsView } from "../server/views.ts";
import { ActionForm } from "./action-form.tsx";
import { CloseDialog, Dialog, MoreMenu, OpenDialog } from "./overlays.tsx";
import { SubmitButton } from "./submit-button.tsx";
import { CodeField } from "./team-controls.tsx";
import { Chip } from "./ui.tsx";

// The actions behind ⋯ that run at once, in the order the menu lists them.
const AT_ONCE: TeamAction[] = ["rotate", "env", "upgrade", "wake"];

// A press that sends one thing: the team, and the hidden fields that say what.
function Press({
  action,
  team,
  fields,
  className,
  children,
  disabled = false,
}: {
  action: (form: FormData) => Promise<{ ok?: string; error?: string }>;
  team: string;
  fields: Record<string, string>;
  className?: string;
  children: string;
  disabled?: boolean;
}) {
  return (
    <ActionForm action={action}>
      <input type="hidden" name="team" value={team} />
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {disabled ? (
        <button type="button" className={className} disabled aria-disabled>
          {children}
        </button>
      ) : (
        <SubmitButton className={className}>{children}</SubmitButton>
      )}
    </ActionForm>
  );
}

export function TeamActions({ team, controls, tasks, mayDelete }: { team: TeamDoc; controls: Control[]; tasks: Task[]; mayDelete: boolean }) {
  const name = team.name;
  const title = team.title || team.name;
  const dialog = (what: string) => `${name}-${what}`;
  // As asked, not only as the Mac last reported: a stop shows Resume the moment it's pressed.
  const held = holdOf(controls);
  const { pending } = controlsView(team.status, controls);
  // An action of a kind already asked, and not yet done, isn't offered again until it is.
  const busy = new Set(
    actionsOf(controls)
      .filter((s) => s.outcome === "asked" || s.outcome === "started" || s.outcome === "waiting")
      .map((s) => s.action)
  );
  // Stopped already: what's left to do is interrupt what's still finishing its turn.
  const stoppedNow = held?.scope === "now";
  const interrupting = busy.has("interrupt");
  const open = tasks.filter((t) => t.kind === "journey" && t.status !== "done" && t.status !== "rejected");
  const underWay = new Set(journeysUnderWay(tasks).map((j) => j.id));
  // Whether its Mac ends a pause at the usage limit's reset; for one stopped already, whether that can be asked now.
  const untilReset = team.status?.untilReset === true;
  const stopped = held?.scope === "now" && untilReset && !budgetHolds(controls);
  return (
    <div className="team-actions">
      {pending ? (
        <Chip tone="caution">{pending.kind === "resume" ? "resuming…" : pending.scope === "now" || !pending.scope ? "stopping…" : "pausing…"}</Chip>
      ) : null}
      {held ? (
        <>
          <Press action={controlAction} team={name} fields={{ kind: "resume" }} className="primary s">
            Resume
          </Press>
          {/* Pausing after the work under way: it can still be stopped at once. */}
          {held.scope !== "now" ? (
            <Press action={controlAction} team={name} fields={{ kind: "stop" }} className="danger s">
              Stop now
            </Press>
          ) : null}
        </>
      ) : (
        <>
          <Press action={controlAction} team={name} fields={{ kind: "stop" }} className="danger s">
            Stop
          </Press>
          <OpenDialog target={dialog("pause")} className="s">
            Pause…
          </OpenDialog>
        </>
      )}
      {interrupting ? (
        <Chip tone="caution">interrupting…</Chip>
      ) : (
        <OpenDialog target={dialog("interrupt")} className="danger s interrupt-key">
          {stoppedNow ? "Interrupt…" : "Stop and interrupt…"}
        </OpenDialog>
      )}
      <MoreMenu label={`More for ${title}`}>
        {/* On a phone the emergency key is here, first, so the team's keys stay on one line under its name. */}
        {interrupting ? null : (
          <OpenDialog target={dialog("interrupt")} className="menu-item danger interrupt-item">
            {stoppedNow ? "Interrupt…" : "Stop and interrupt…"}
          </OpenDialog>
        )}
        {held ? (
          <OpenDialog target={dialog("resume")} className="menu-item">
            Resume with a note…
          </OpenDialog>
        ) : null}
        {stopped ? (
          held?.until === "reset" ? (
            <Press action={controlAction} team={name} fields={{ kind: "stop" }} className="menu-item">
              Keep it paused until I resume it
            </Press>
          ) : (
            <Press action={controlAction} team={name} fields={{ kind: "stop", until: "reset" }} className="menu-item">
              Resume when its usage limit resets
            </Press>
          )
        ) : null}
        {AT_ONCE.map((action) => (
          <Press key={action} action={teamAction} team={name} fields={{ action }} className="menu-item" disabled={busy.has(action)}>
            {busy.has(action) ? `${ACTION_WORDS[action].button} (asked)` : ACTION_WORDS[action].button}
          </Press>
        ))}
        {mayDelete ? (
          <>
            <hr />
            <OpenDialog target={dialog("delete")} className="menu-item danger">
              Delete the team…
            </OpenDialog>
          </>
        ) : null}
      </MoreMenu>

      {held ? null : (
        <Dialog id={dialog("pause")} title={`Pause ${title}`}>
          <ActionForm action={controlAction} className="stack">
            <input type="hidden" name="team" value={name} />
            <input type="hidden" name="kind" value="pause" />
            <fieldset className="choices">
              <legend>When does it stop?</legend>
              <label className="check">
                <input type="radio" name="scope" value="tasks" defaultChecked />
                <span>After the work under way: what&apos;s being built or reviewed finishes and merges; nothing new starts.</span>
              </label>
              <label className="check">
                <input type="radio" name="scope" value="journeys" disabled={!open.length} />
                <span>After these journeys are done, their verification and polish included:</span>
              </label>
              {open.length ? (
                <div className="choices nested">
                  {open.map((j) => (
                    <label key={j.id} className="check">
                      <input type="checkbox" name="journey" value={j.id} defaultChecked={underWay.has(j.id)} />
                      <span>
                        #{j.id} {j.title}
                        {underWay.has(j.id) ? null : <span className="muted"> (not begun)</span>}
                      </span>
                    </label>
                  ))}
                </div>
              ) : null}
              <label className="check">
                <input type="radio" name="scope" value="now" />
                <span>Now: nothing starts or merges; members finish their current turn. (Stop does this.)</span>
              </label>
            </fieldset>
            {untilReset ? (
              <label className="check">
                <input type="checkbox" name="until" value="reset" />
                <span>
                  Resume by itself when its usage limit resets. For a team that ran out of its subscription&apos;s usage: its Mac starts it again once the
                  limit it waits on resets. Unticked, it stays paused until you resume it.
                </span>
              </label>
            ) : null}
            <label htmlFor={dialog("pause-note")}>
              Note (optional, for the record and the report)
              <textarea id={dialog("pause-note")} name="note" rows={2} maxLength={LIMITS.note} />
            </label>
            <div className="inline">
              <SubmitButton className="danger">Pause</SubmitButton>
              <CloseDialog className="quiet">Cancel</CloseDialog>
            </div>
          </ActionForm>
        </Dialog>
      )}

      {interrupting ? null : (
        <Dialog id={dialog("interrupt")} title={stoppedNow ? `Interrupt ${title}'s work` : `Stop ${title} and interrupt its work`}>
          <ActionForm action={teamAction} className="stack">
            <input type="hidden" name="team" value={name} />
            <input type="hidden" name="action" value="interrupt" />
            <p>
              {stoppedNow
                ? "It's stopped, but members still finishing their turn run on until they're done. This interrupts them, and the planner's turn, now."
                : "It stops now, and every member at work and the planner's current turn are interrupted at once, instead of finishing."}{" "}
              Nothing starts again until you resume it.
            </p>
            <p className="hint">
              What a member hadn&apos;t committed is left in its worktree. When you resume, the planner starts the interrupted work again from its last
              commit.
            </p>
            <label htmlFor={dialog("interrupt-note")}>
              Note (optional, for the record)
              <textarea id={dialog("interrupt-note")} name="note" rows={2} maxLength={LIMITS.note} />
            </label>
            <div className="inline">
              <SubmitButton className="danger">{stoppedNow ? "Interrupt" : "Stop and interrupt"}</SubmitButton>
              <CloseDialog className="quiet">Cancel</CloseDialog>
            </div>
          </ActionForm>
        </Dialog>
      )}

      {held ? (
        <Dialog id={dialog("resume")} title={`Resume ${title}`}>
          <ActionForm action={controlAction} className="stack">
            <input type="hidden" name="team" value={name} />
            <input type="hidden" name="kind" value="resume" />
            <label htmlFor={dialog("resume-note")}>
              Feedback for the planner
              <textarea id={dialog("resume-note")} name="note" rows={3} maxLength={LIMITS.note} required />
            </label>
            <div className="inline">
              <SubmitButton className="primary">Resume</SubmitButton>
              <CloseDialog className="quiet">Cancel</CloseDialog>
            </div>
          </ActionForm>
        </Dialog>
      ) : null}

      {mayDelete ? (
        <Dialog id={dialog("delete")} title={`Delete ${title}`}>
          <ActionForm action={teamAction} className="stack">
            <input type="hidden" name="team" value={name} />
            <input type="hidden" name="action" value="unregister" />
            <p>
              It stops now and leaves Teams and Waiting on you at once. Within a minute its Mac takes it off: its agents and its place in the watchdog go.
              Any other Mac that builds for it is asked to leave it too. Its checkout, branch, run folder, tasks and history are kept, and{" "}
              <code>a6g register</code> on its Mac brings it back.
            </p>
            <label htmlFor={dialog("delete-name")}>
              Type <b>{name}</b> to confirm
              <input id={dialog("delete-name")} name="confirm" required autoComplete="off" spellCheck={false} />
            </label>
            <CodeField id={dialog("delete-code")} />
            <div className="inline">
              <SubmitButton className="danger">Delete the team</SubmitButton>
              <CloseDialog className="quiet">Cancel</CloseDialog>
            </div>
          </ActionForm>
        </Dialog>
      ) : null}
    </div>
  );
}
