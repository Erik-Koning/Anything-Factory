"use server";
// The second person's part, where an organisation asks for two (server/approvals.ts): agree to what someone else asked
// for, with a code of their own, and it runs as that person's form would have; refuse it; or take back one's own. What
// an action does, and whether this person may, is still that action's to check.
import type { ActionResult } from "../../components/action-result.ts";
import { Refused } from "../../server/factory.ts";
import { askWaiting, dropAsk, formOf, reopen, settled, WENT_WRONG } from "../../server/approvals.ts";
import { getViewer, NotAllowed, type Person } from "../../server/viewer.ts";
import { blocked } from "../../server/access.ts";
import {
  addTaskAction,
  agreementAction,
  allowAction,
  answerAction,
  budgetAction,
  decideAction,
  directionAnswerAction,
  checkAction,
  levelAction,
  machineLimitsAction,
  mapAction,
  subscriptionsAction,
} from "../t/[team]/actions.ts";
import { setSecretAction } from "../t/[team]/secret-actions.ts";
import { refresh, revalidatePath } from "next/cache";

const said = ({ error, ok }: { error: string | null; ok?: string }): ActionResult => (error ? { error } : { ok: ok ?? "Done." });

// Every action that asks for two, by the name it's kept under. Those with a form of their own start from an empty one.
const RUNS: Record<string, (form: FormData) => Promise<ActionResult>> = {
  addTaskAction: async (form) =>
    said(await addTaskAction({ error: null, title: "", body: "", kind: "", severity: "", parent: "", after: "", approved: true }, form)),
  decideAction,
  answerAction: async (form) => said(await answerAction({ error: null, pick: "", extra: "" }, form)),
  allowAction,
  setSecretAction,
  budgetAction,
  subscriptionsAction,
  machineLimitsAction,
  checkAction,
  mapAction,
  levelAction: async (form) => said(await levelAction({ error: null, level: "" }, form)),
  agreementAction: async (form) =>
    said(await agreementAction({ error: null, topics: {}, notes: "", messages: "team", every: "", direction: "default", directionEvery: "" }, form)),
  directionAnswerAction,
};

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
};
async function asker(): Promise<Person> {
  const viewer = await getViewer();
  if (!viewer || blocked(viewer)) throw new NotAllowed("Sign in first.");
  return viewer;
}
const refusal = (error: unknown): ActionResult => {
  if (error instanceof Refused || error instanceof NotAllowed) return { error: error.message };
  console.error(error);
  return { error: WENT_WRONG };
};

export async function agreeAction(form: FormData): Promise<ActionResult> {
  let ask;
  try {
    ask = await askWaiting(await asker(), text(form, "id"));
  } catch (error) {
    return refusal(error);
  }
  const action = RUNS[ask.action];
  if (!action) return { error: "This version can't do that any more: refuse it, and ask for it again." };
  const agreed = formOf(ask, text(form, "code"));
  const result = await action(agreed);
  // Agreed, but what was asked was refused after all: it waits again, for them to try once more or refuse it.
  if (result.error && !(await reopen(ask, agreed, result.error)) && settled(agreed))
    return { error: "Something went wrong, and it may have been done all the same. Look at the team, and ask for it again if it wasn't." };
  return result;
}

export async function dropAction(form: FormData): Promise<ActionResult> {
  let result: ActionResult;
  try {
    const viewer = await asker();
    const ask = await askWaiting(viewer, text(form, "id"));
    await dropAsk(viewer, ask);
    result = { ok: ask.by === viewer.userId ? "Taken back." : "Refused. It won't be done." };
  } catch (error) {
    result = refusal(error);
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}
