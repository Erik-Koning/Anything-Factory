// One of the team's own checks that's the operator's to give (lib/tasks/your-checks.ts): what it's about, what to look at,
// and their word on it. Passing takes a code, since the work then goes on; sending it back takes a reason. The team's Mac
// records either within a minute, and refuses it if what was judged has changed since.
import Link from "next/link";
import { actionOpen, actionsOf, type Control } from "../../lib/tasks/controls.ts";
import type { Task } from "../../lib/tasks/model.ts";
import type { YourCheck } from "../../lib/tasks/your-checks.ts";
import { checkAction } from "../app/t/[team]/actions.ts";
import { LIMITS } from "../server/access.ts";
import { ActionForm } from "./action-form.tsx";
import { LastAsk } from "./last-ask.tsx";
import { SubmitButton } from "./submit-button.tsx";
import { Ago } from "./ui.tsx";

// `answers`: whether the viewer is one who gives it. `here`: on the task's own page, which names the task already.
// `controls`: the team's, which say how what was last said of it went.
export function GiveCheck({
  team,
  task,
  check: c,
  answers = true,
  here = false,
  controls = [],
}: {
  team: string;
  task: Task;
  check: YourCheck;
  answers?: boolean;
  here?: boolean;
  controls?: readonly Control[];
}) {
  // Of the same version of it: an earlier one's isn't about what's judged now.
  const last =
    actionsOf(controls).find((s) => s.control.check?.task === task.id && s.control.check.check === c.check && s.control.check.sha === c.sha) ?? null;
  const id = `check-${team}-${task.id}-${c.check}`;
  return (
    <section className="panel stack give-check" id={id} aria-labelledby={`${id}-h`}>
      <div>
        <h2 id={`${id}-h`} className="title">
          Your check: {c.title}
        </h2>
        <p className="small muted">
          {here ? null : (
            <>
              <Link href={`/t/${team}/tasks/${task.id}`}>
                #{task.id} {task.title}
              </Link>{" "}
              ·{" "}
            </>
          )}
          {c.before === "merging" ? (
            <>
              <code>{c.subject}</code> at <code>{c.sha.slice(0, 9)}</code>, before it merges
            </>
          ) : (
            `the ${task.status === "triage" ? "finding" : "proposal"} as it's written, before it's approved`
          )}{" "}
          · asked <Ago at={c.at} />
        </p>
      </div>
      {c.brief ? <p>{c.brief}</p> : null}
      {task.preview && task.preview.sha === c.sha ? (
        <p className="small">
          <a href={task.preview.url} rel="noreferrer" target="_blank">
            See it running
          </a>
        </p>
      ) : null}
      <LastAsk last={last} />
      {answers && !(last && actionOpen(last)) ? (
        <ActionForm action={checkAction} className="stack" label={`${c.title} on #${task.id}`}>
          <input type="hidden" name="team" value={team} />
          <input type="hidden" name="id" value={task.id} />
          <input type="hidden" name="check" value={c.check} />
          <input type="hidden" name="sha" value={c.sha} />
          <div className="field">
            <label htmlFor={`${id}-note`}>
              <span>
                What you found <span className="optional">to send it back, say what&apos;s wrong</span>
              </span>
            </label>
            <textarea id={`${id}-note`} name="note" rows={2} maxLength={LIMITS.note} />
          </div>
          <div className="field">
            <label htmlFor={`${id}-code`}>
              <span>
                Code from your authenticator <span className="optional">6 digits, to pass it</span>
              </span>
            </label>
            <div className="code-row">
              <input
                id={`${id}-code`}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                required
                className="code six"
              />
              <SubmitButton className="primary" name="verdict" value="pass">
                It passes
              </SubmitButton>
              <SubmitButton className="quiet" name="verdict" value="issues" noCheck>
                Send it back
              </SubmitButton>
            </div>
          </div>
        </ActionForm>
      ) : null}
    </section>
  );
}
