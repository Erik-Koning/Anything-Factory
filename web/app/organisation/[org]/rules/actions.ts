"use server";
// The rules an organisation locks: a team of its may be stricter, never looser. Each change takes organisation:manage
// there and a code from the person's authenticator; each team's Mac reads it within a minute (lib/layers.ts).
import type { ActionResult } from "../../../../components/action-result.ts";
import { EXCEPTION_FACTS, lockable, lockProblem, lockWords } from "../../../../../lib/layers.ts";
import { allTeams, Refused } from "../../../../server/factory.ts";
import { changeOrganisation } from "../../../../server/organisations.ts";
import { unheld, unheldWords } from "../../../../server/views.ts";
import { all, codeOf, text, within } from "../../run.ts";

const words = (value: string): string[] => [...new Set(value.split(/[,\n]/).map((w) => w.trim()))].filter(Boolean);

// The setting a form names, and the value it gives: one of the setting's choices, or what its own fields hold.
function asked(form: FormData): { setting: string; value: unknown } {
  const [picked = "", choice] = text(form, "pick").split("=");
  let setting = picked || text(form, "setting");
  const given = text(form, "value");
  // A hand-off kept from code altogether, or only for the work named.
  if (setting === "handoffs") {
    const id = text(form, "handoff");
    const fact = text(form, "fact");
    if (!fact) return { setting: `handoffs.${id}.by`, value: "planner" };
    if (!(EXCEPTION_FACTS as readonly string[]).includes(fact)) throw new Refused("Choose what the work is known by from the list.");
    return { setting: `handoffs.${id}.unless`, value: { [fact]: words(given) } };
  }
  const rule = lockable(setting);
  if (!rule) throw new Refused("Choose a rule from the page.");
  if (rule.choices) return { setting, value: rule.choices.find((c) => String(c.value) === (choice ?? given))?.value };
  if (setting.startsWith("budget.")) return { setting, value: Math.round(Number(given.replace(/^\$/, "")) * 100) / 100 };
  if (setting === "review.required") return { setting, value: all(form, "value") };
  return { setting, value: words(given.toLowerCase()) };
}

export async function lockAction(form: FormData): Promise<ActionResult> {
  return within("organisation.rule", form, "organisation:manage", async (viewer, o) => {
    if (text(form, "move") === "unlock") {
      const setting = text(form, "setting");
      const lock = Object.hasOwn(o.locks, setting) ? o.locks[setting] : undefined;
      if (!lock) throw new Refused("That isn't locked.");
      await codeOf(viewer, form);
      await changeOrganisation(o.id, (draft) => void delete draft.locks[setting]);
      return { ok: `${lockWords(setting, lock.value).title}: unlocked. Each team's own rules hold there now.`, target: setting, detail: "unlocked" };
    }
    const { setting, value } = asked(form);
    const wrong = lockProblem(setting, value);
    if (wrong) throw new Refused(wrong);
    const why = text(form, "why");
    if (!why) throw new Refused("Say why: its teams read it beside the rule.");
    await codeOf(viewer, form);
    await changeOrganisation(o.id, (draft) => void (draft.locks[setting] = { value, why }));
    const { title, says } = lockWords(setting, value);
    const old = unheld(await allTeams({ retired: true }), o.teams);
    const most = "Each team's Mac holds it within a minute";
    const held = !old.length ? `${most}.` : old.length < o.teams.length ? `${most}, but ${unheldWords(old, "it")}` : unheldWords(old, "it");
    return { ok: `${title}: locked. ${held}`, target: setting, detail: says };
  });
}
