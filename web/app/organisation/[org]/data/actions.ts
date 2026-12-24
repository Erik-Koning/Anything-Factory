"use server";
// Erases a person, and deletes an organisation. Each takes a code from the authenticator, and says what it couldn't do.
import { redirect } from "next/navigation";
import type { ActionResult } from "../../../../components/action-result.ts";
import { withNotice } from "../../../../components/ui.tsx";
import { PERSON_ID } from "../../../../../lib/tasks/organisation.ts";
import { accountsOf } from "../../../../server/accounts.ts";
import { Refused } from "../../../../server/factory.ts";
import { organisationsNow, peopleOf } from "../../../../server/organisations.ts";
import { answersFor, deleteOrganisation, erasePerson, eraseProblem } from "../../../../server/records.ts";
import { NotAllowed } from "../../../../server/viewer.ts";
import { codeOf, text, within } from "../../run.ts";

const leftWords = (left: readonly string[]): string => (left.length ? ` Still there: ${left.join("; ")}.` : "");

export async function erasePersonAction(form: FormData): Promise<ActionResult> {
  return within("person.erased", form, "organisation:manage", async (viewer, o) => {
    const id = text(form, "userId");
    const person = PERSON_ID.test(id) && peopleOf(o).includes(id) ? (await accountsOf([id])).get(id) : undefined;
    if (!person) throw new Refused("No such person here.");
    const problem = eraseProblem(viewer, person, o, await answersFor(viewer, person, o, await organisationsNow()));
    if (problem) throw new Refused(problem);
    await codeOf(viewer, form);
    const { left } = await erasePerson(person);
    // The log and the trail have their id, never the address that has just gone.
    return { ok: `They're erased.${leftWords(left)}`, target: `person:${id}`, detail: left.length ? `still there: ${left.join("; ")}` : "erased" };
  });
}

export async function deleteOrganisationAction(form: FormData): Promise<ActionResult> {
  const done = await within("organisation.deleted", form, "organisation:manage", async (viewer, o) => {
    if (!viewer.admin) throw new NotAllowed("Only the installation's admin deletes an organisation.");
    if (text(form, "confirm") !== o.id) throw new Refused(`Type ${o.id} to delete it.`);
    await codeOf(viewer, form);
    const records = text(form, "records") === "yes";
    const { left, trail } = await deleteOrganisation(o, records);
    return {
      ok: `${o.name} is deleted${records ? ", with its teams' records" : ". Its teams are in no organisation"}.${leftWords(left)}`,
      target: o.id,
      detail: [records ? "with its teams' records" : "its teams kept", trail, left.length ? `still there: ${left.join("; ")}` : null]
        .filter(Boolean)
        .join("; "),
    };
  });
  // Its own page has gone with it.
  if (done.ok) redirect(withNotice("/organisation", { ok: done.ok }));
  return done;
}
