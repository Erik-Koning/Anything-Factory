"use server";
// Checks an organisation's audit trail, or one of its teams', from its first entry to its last; and how long they're kept.
import type { ActionResult } from "../../../../components/action-result.ts";
import { Refused } from "../../../../server/factory.ts";
import { changeOrganisation } from "../../../../server/organisations.ts";
import { checkSiteTrail, reachOf, reportWords, trailWritten } from "../../../../server/trail.ts";
import { codeOf, text, within } from "../../run.ts";

export async function checkTrailAction(form: FormData): Promise<ActionResult> {
  return within("trail.checked", form, "audit:read", async (_viewer, o) => {
    const reach = await reachOf(o, text(form, "of"));
    if (!reach) throw new Refused("No such trail.");
    await trailWritten();
    const report = await checkSiteTrail(reach);
    const said = reportWords(report);
    if (report.problems.length)
      throw new Refused(
        `${said.slice(0, 5).join(" ")}${said.length > 5 ? ` And ${said.length - 5} more: check an export with a6g audit verify --file.` : ""}`
      );
    return { ok: said.join(" "), target: reach.chain };
  });
}

export async function keepTrailAction(form: FormData): Promise<ActionResult> {
  return within("organisation.retention", form, "organisation:manage", async (viewer, o) => {
    const given = text(form, "days");
    if (given && !/^\d{1,4}$/.test(given)) throw new Refused("Give a number of days, or none to keep it for good.");
    await codeOf(viewer, form);
    const days = given ? Number(given) : null;
    // Refused by the organisation's own check when it's too few or too many.
    await changeOrganisation(o.id, (draft) => void (draft.retention.trailDays = days));
    return {
      ok: days ? `Kept ${days} days. What's older goes within a day, and the trail says so.` : "Kept for good.",
      target: o.id,
      detail: days ? `${days} days` : "for good",
    };
  });
}
