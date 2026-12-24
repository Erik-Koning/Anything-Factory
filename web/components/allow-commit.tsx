// Allowing the commit a question carries (a branch that checks less than the team's tests did, which the merge queue
// holds for the operator: lib/tasks/model.ts Ask.allow), beside the answers on Waiting on you and on the task's page.
// The key opens a dialog that says what it allows, with the reason that goes with the allowance (a6g harness allow
// asks for one), started from the team's where its recommendation reads as allowing it. The team's Mac allows it
// within a minute and answers the question with it, so the planner queues the merge again (app/t/[team]/actions.ts
// allowAction), and how it went shows here (`controls`: the team's).
import { allowAction } from "../app/t/[team]/actions.ts";
import { LIMITS } from "../server/access.ts";
import type { Task } from "../server/factory.ts";
import { actionOpen, actionsOf, type Control } from "../../lib/tasks/controls.ts";
import { allowsRules } from "../../lib/tasks/model.ts";
import { ActionForm } from "./action-form.tsx";
import { allowReason } from "./ask-text.ts";
import { CloseDialog, Dialog, OpenDialog } from "./overlays.tsx";
import { LastAsk } from "./last-ask.tsx";
import { SubmitButton } from "./submit-button.tsx";

export function AllowCommit({ team, task, controls = [] }: { team: string; task: Task; controls?: readonly Control[] }) {
  const allow = task.ask?.allow;
  if (!allow) return null;
  const dialog = `allow-${team}-${task.id}`;
  const short = allow.sha.slice(0, 9);
  const rules = allowsRules(allow);
  const last = actionsOf(controls).find((s) => s.control.allow?.task === task.id && s.control.allow.sha === allow.sha) ?? null;
  if (last && actionOpen(last)) return <LastAsk last={last} />;
  return (
    <>
      <LastAsk last={last} />
      <div className="inline allow-commit">
        <OpenDialog target={dialog} className="s">
          Allow this commit…
        </OpenDialog>
        <span className="hint">
          lets <code>{allow.branch}</code> at <code>{short}</code> {rules ? "come in with its changes to the team’s rules" : "merge as it is"}; an answer
          alone doesn&apos;t
        </span>
      </div>
      <Dialog id={dialog} title={rules ? "Allow changes to the team's rules" : `Allow #${task.id}'s commit to check less`}>
        <ActionForm action={allowAction} className="stack">
          <input type="hidden" name="team" value={team} />
          <input type="hidden" name="id" value={task.id} />
          <input type="hidden" name="sha" value={allow.sha} />
          <p>
            {rules ? (
              <>
                Someone pushed <code>{short}</code> to <code>{allow.branch}</code> on the team&apos;s repository, and it changes the team&apos;s own rules:
                what its gate runs, who reviews, what&apos;s allowed. Read it there first. Only that commit: a later change to them is held for you again.
              </>
            ) : (
              <>
                <code>{allow.branch}</code> at <code>{short}</code> merges although the team&apos;s tests check less with it. Only that commit: anything
                the team adds after it is held for you again.
              </>
            )}
          </p>
          <label htmlFor={`${dialog}-why`}>
            {rules ? "Why it may come in" : "Why it may check less"} (kept with the allowance)
            <textarea id={`${dialog}-why`} name="why" rows={3} maxLength={LIMITS.note} required defaultValue={allowReason(task.ask?.recommendation)} />
          </label>
          <label htmlFor={`${dialog}-code`}>
            Code from your authenticator
            <input id={`${dialog}-code`} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required />
          </label>
          <div className="inline">
            <SubmitButton className="primary">Allow this commit</SubmitButton>
            <CloseDialog className="quiet">Cancel</CloseDialog>
          </div>
        </ActionForm>
      </Dialog>
    </>
  );
}
