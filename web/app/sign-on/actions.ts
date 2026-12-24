"use server";
// Someone's own word on whether an organisation's sign-in may open their account, where they've a part here outside it
// too (server/sign-on.ts vouchesFor): given from a session they opened another way, since the organisation's own can't
// speak for the rest of what they may do.
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionResult } from "../../components/action-result.ts";
import { pendingStep } from "../../server/access.ts";
import { letSignIn, signInsOf } from "../../server/sign-on.ts";
import { checkCode } from "../../server/step-up.ts";
import { authHeaders, getViewer, record, STEP_PAGE } from "../../server/viewer.ts";

export async function letSignInAction(form: FormData): Promise<ActionResult> {
  const viewer = await getViewer();
  if (!viewer) redirect("/sign-in");
  // Going through that sign-in may be all this session owes: saying it may is how they get to.
  const step = pendingStep(viewer);
  if (step && step !== "sign-on") redirect(STEP_PAGE[step]);
  const may = form.get("may") === "yes";
  const theirs = (await signInsOf(viewer)).find((one) => one.id === form.get("org") && one.asks);
  let error: string | null = null;
  if (!theirs || viewer.admin) error = "That isn't a sign-in of yours.";
  else if (may && viewer.signOn)
    error = "You came in through an organisation's sign-in. Sign out, sign in another way (a link by email, say), and allow it from there.";
  else if (viewer.twoFactor) error = await checkCode(viewer.userId, String(form.get("code") ?? "").replace(/\s+/g, ""), await authHeaders());
  if (theirs) {
    if (!error) await letSignIn(viewer.userId, theirs.id, may);
    const said = may ? "it may open their account" : "it may not any more";
    await record(viewer, {
      action: "organisation.link",
      outcome: error ? "refused" : "ok",
      organisation: theirs.id,
      detail: error ?? said,
      trail: said,
    });
  }
  refresh();
  return error
    ? { error }
    : { ok: may ? `${theirs?.name}'s sign-in opens your account from now on.` : `${theirs?.name}'s sign-in doesn't open your account any more.` };
}
