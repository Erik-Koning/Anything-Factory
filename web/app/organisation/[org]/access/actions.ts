"use server";
// Who may do what in an organisation: the roles it defines, and who holds each right of the operator's. Each change
// takes organisation:manage there and a code from the person's authenticator, and nobody gives more than they may do
// themselves (server/access.ts).
import type { ActionResult } from "../../../../components/action-result.ts";
import { isRight, ORGANISATION_ID, RIGHTS } from "../../../../../lib/tasks/organisation.ts";
import { isGiveable, mayGiveRight, roleGrant } from "../../../../server/access.ts";
import { Refused } from "../../../../server/factory.ts";
import { changeOrganisation, type Organisation } from "../../../../server/organisations.ts";
import { signOnOf } from "../../../../server/sign-on.ts";
import type { Person } from "../../../../server/viewer.ts";
import { all, codeOf, text, within } from "../../run.ts";

// What a role would allow that `viewer` may not do here themselves.
function beyond(viewer: Person, o: Organisation, abilities: readonly string[]): boolean {
  const theirs: readonly string[] = roleGrant(o, o.people[viewer.userId] ?? "")?.abilities ?? [];
  return !viewer.admin && abilities.some((a) => !theirs.includes(a));
}

// A role: made, changed or removed. Whoever has it has what it says from then on.
export async function roleAction(form: FormData): Promise<ActionResult> {
  return within("organisation.role", form, "organisation:manage", async (viewer, o) => {
    const id = text(form, "role");
    const move = text(form, "move");
    if (!ORGANISATION_ID.test(id)) throw new Refused("Give the role a short name: lowercase letters, digits and dashes.");
    const had = Object.hasOwn(o.roles, id) ? o.roles[id] : undefined;
    if (move === "make" && had) throw new Refused(`There's a role ${id} already.`);
    if (move !== "make" && !had) throw new Refused("No such role.");
    const name = text(form, "name");
    const abilities = move === "remove" ? [] : all(form, "ability").filter(isGiveable);
    if (move !== "remove" && !abilities.length) throw new Refused("Tick what the role may do.");
    if (beyond(viewer, o, [...abilities, ...(had?.abilities ?? [])]))
      throw new Refused("That role allows more than you may do here yourself: ask an admin of the organisation.");
    if (move === "remove" && (await signOnOf(o.id)).joinAs === id)
      throw new Refused(
        `Whoever joins ${o.name} by its own sign-in or its directory gets the role ${had?.name}: choose another on the Sign-on page first.`
      );
    await codeOf(viewer, form);
    await changeOrganisation(o.id, (draft) => {
      if (move === "remove") delete draft.roles[id];
      else draft.roles[id] = { name, abilities };
    });
    return move === "remove"
      ? { ok: `The role ${had?.name} is gone.`, target: id, detail: "removed" }
      : { ok: `${name} is ${move === "make" ? "made" : "changed"}.`, target: id, detail: abilities.join(", ") };
  });
}

// Who holds a right: the people and groups ticked, and whether it takes two of them; nobody ticked, and it's whoever may
// by their role, as before.
export async function rightAction(form: FormData): Promise<ActionResult> {
  return within("organisation.right", form, "organisation:manage", async (viewer, o) => {
    const right = text(form, "right");
    if (!isRight(right)) throw new Refused("Choose a right from the page.");
    if (!mayGiveRight(viewer, o, right)) throw new Refused("You don't hold that yourself here: ask an admin of the organisation.");
    const people = all(form, "person").filter((id) => Object.hasOwn(o.people, id));
    const groups = all(form, "group").filter((id) => Object.hasOwn(o.groups, id));
    const two = text(form, "two") === "yes";
    await codeOf(viewer, form);
    await changeOrganisation(o.id, (draft) => {
      if (!people.length && !groups.length && !two) delete draft.rights[right];
      else {
        // Nobody ticked and two asked for: whoever may, as long as they're two.
        const anyone = people.length || groups.length ? {} : { anyone: true as const };
        draft.rights[right] = { people, groups, ...anyone, two, since: draft.rights[right]?.since ?? new Date().toISOString() };
      }
    });
    const who = people.length || groups.length ? [...groups, ...people].join(", ") : "whoever may by their role";
    const held = [...groups.map((id) => `group ${id}`), ...people.map((id) => `person:${id}`)].join(", ") || "whoever may by their role";
    const pair = two ? ", two people" : "";
    return { ok: `${RIGHTS[right].title}: saved. It holds from now on.`, target: right, detail: `${who}${pair}`, trail: `${held}${pair}` };
  });
}
