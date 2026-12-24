"use server";
// What a group's teams may spend together (lib/tasks/organisation.ts GroupBudget): each of their Macs holds its team to it.
import type { ActionResult } from "../../../../components/action-result.ts";
import { ORGANISATION_ID } from "../../../../../lib/tasks/organisation.ts";
import { Refused } from "../../../../server/factory.ts";
import { changeOrganisation } from "../../../../server/organisations.ts";
import { dollars } from "../../../../server/views.ts";
import { codeOf, text, within } from "../../run.ts";

function amount(form: FormData, key: string): number | null {
  const given = text(form, key);
  if (!given) return null;
  const value = Number(given);
  if (!/^\d+(\.\d{1,2})?$/.test(given) || !(value > 0) || value > 1_000_000) throw new Refused("Give each limit in dollars, like 50, or leave it empty.");
  return value;
}

export async function groupBudgetAction(form: FormData): Promise<ActionResult> {
  return within("organisation.budget", form, "organisation:manage", async (viewer, o) => {
    const id = text(form, "group");
    const group = ORGANISATION_ID.test(id) && Object.hasOwn(o.groups, id) ? o.groups[id] : undefined;
    if (!group) throw new Refused("No such group.");
    const [daily, weekly] = [amount(form, "daily"), amount(form, "weekly")];
    const autoResume = text(form, "autoResume") === "yes";
    await codeOf(viewer, form);
    await changeOrganisation(o.id, (draft) => {
      const now = draft.groups[id];
      if (now) now.budget = daily === null && weekly === null ? null : { daily, weekly, autoResume };
    });
    const says = [daily === null ? null : `${dollars(daily)} a day`, weekly === null ? null : `${dollars(weekly)} a week`].filter(Boolean).join(" and ");
    return {
      ok: says ? `${group.name}'s teams may spend ${says}. Each team's Mac holds to it within five minutes.` : `${group.name} has no budget now.`,
      target: id,
      detail: says || "none",
      trail: says ? `${says}; ${autoResume ? "teams start again by themselves" : "teams wait to be resumed"}` : "none",
    };
  });
}
