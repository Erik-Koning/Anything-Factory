"use server";
// Setting a secret a team is blocked on (server/secrets.ts). What comes here is the secret sealed in the browser to the
// team's lead, never its value: the form's field for it has no name, so no form carries it, and the page seals it
// before anything is sent (components/secret-form.tsx). Only an admin sets one, with a code from their authenticator,
// as for what changes how a team runs; the audit log records where it goes and to which Mac's key.
import { refresh, revalidatePath } from "next/cache";
import { after } from "next/server";
import type { ActionResult } from "../../../components/action-result.ts";
import { TASK_ID, TEAM_PARAM } from "../../../server/access.ts";
import { Refused, stakeholderOf } from "../../../server/factory.ts";
import { setSecretFromWeb } from "../../../server/secrets.ts";
import { Waits, WENT_WRONG, yesTo } from "../../../server/approvals.ts";
import { checkCode } from "../../../server/step-up.ts";
import { allowedRight, authHeaders, getViewer, NotAllowed, record } from "../../../server/viewer.ts";

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

export async function setSecretAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  const destination = text(form, "destination");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("secret", team);
    viewer = person;
    if (!TASK_ID.test(id)) throw new Refused("That isn't a task.");
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const { control, lead, task } = await setSecretFromWeb(team, {
      task: id,
      destination,
      kid: text(form, "kid"),
      at: text(form, "at"),
      sealed: text(form, "sealed"),
      from,
      waited: text(form, "approval") !== "",
      yes: () =>
        yesTo(person, team, "secret", {
          action: "setSecretAction",
          form,
          says: `store the secret #${id} waits for, in ${destination}`,
          task: id,
          coded: true,
        }),
    });
    result = {
      ok: lead.online
        ? `Set for #${id}, sealed to ${lead.machine}. It stores it within a minute, and the planner hears so.`
        : `Set for #${id}, sealed to ${lead.machine}, which hasn't reported lately: it stores it once it's back, if that's within the hour.`,
    };
    after(
      record(viewer, {
        action: "secret.set",
        outcome: "ok",
        team,
        target: `#${task.id} ${task.title}`,
        detail: `goes to ${destination}, sealed to ${lead.machine}'s key ${lead.shown} (${control.id})`,
      })
    );
  } catch (error) {
    const waits = error instanceof Waits;
    const known = waits || error instanceof NotAllowed || error instanceof Refused;
    if (!known) console.error(error);
    result = waits ? { ok: error.message } : { error: known ? (error as Error).message : WENT_WRONG };
    const who = viewer ?? (await getViewer());
    if (!waits)
      after(record(who, { action: "secret.set", outcome: "refused", team, target: TASK_ID.test(id) ? `#${id}` : null, detail: result.error ?? "" }));
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}
