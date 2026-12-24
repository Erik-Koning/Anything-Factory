"use server";
// An organisation's writes. Each checks the session and what the person may do in that organisation before it reads or
// writes anything (server/viewer.ts allowedIn); which teams are in which organisation is the installation's admin's
// alone. What may be stored is the factory's own check (lib/tasks/organisation.ts).
import { headers } from "next/headers";
import type { ActionResult } from "../../components/action-result.ts";
import { ADMIN_ROLE, ORGANISATION_ID, PERSON_ID, RIGHTS } from "../../../lib/tasks/organisation.ts";
import {
  groupTakesCode,
  heldBy,
  isAdminOf,
  LIMITS,
  mayChange,
  mayGive,
  mayGiveRight,
  personProblem,
  roleTakesCode,
  TEAM_PARAM,
} from "../../server/access.ts";
import { accountAt, accountsOf } from "../../server/accounts.ts";
import { auth } from "../../server/auth.ts";
import { Refused, teamDoc } from "../../server/factory.ts";
import { unlinkIfNotAllowed } from "../../server/machines.ts";
import { changeOrganisation, createOrganisation, moveTeam, type Organisation, organisation, organisationOfTeam } from "../../server/organisations.ts";
import { dropRoles, losesOn, outsiders, takeOut } from "../../server/places.ts";
import { signOnOf } from "../../server/sign-on.ts";
import { allowed, allowedIn, type Person } from "../../server/viewer.ts";
import { all, codeOf, run, text, within } from "./run.ts";

export async function createAction(form: FormData): Promise<ActionResult> {
  return run(
    "organisation.made",
    form,
    () => allowed("organisations:all"),
    async () => {
      const o = await createOrganisation(text(form, "org"), text(form, "name"));
      return { ok: `${o.name} is set up. Put its teams in it next.`, target: o.id };
    }
  );
}

// A team into the organisation, or out of it: the installation's admin's, since it's what one organisation may see. Going
// in, it's only for those in the organisation: whoever else has a role on it loses that, and the form named them first.
export async function teamAction(form: FormData): Promise<ActionResult> {
  return run(
    "organisation.team",
    form,
    () => allowed("organisations:all"),
    async () => {
      const team = text(form, "team");
      const org = text(form, "org");
      const out = text(form, "move") === "out";
      if (!TEAM_PARAM.test(team) || !(await teamDoc(team))) throw new Refused("Choose a team.");
      const from = await organisationOfTeam(team);
      if (out && from?.id !== org) throw new Refused(`${team} isn't in this organisation.`);
      const to = out ? null : await organisation(org);
      if (!out && !to) throw new Refused("No such organisation.");
      const lose = to ? await losesOn(to, team) : [];
      if (lose.map((one) => one.id).join(",") !== text(form, `lose-${team}`))
        throw new Refused(
          lose.length
            ? `${lose.map((one) => one.email).join(", ")} would lose their role on ${team}, since they aren't in ${to?.name}: that has just changed. Look at the form again, then put it in.`
            : `Nobody would lose a role on ${team} any more: look at the form again, then put it in.`
        );
      await moveTeam(team, to?.id ?? null);
      for (const { id } of lose) await dropRoles(id, [team]);
      const lost = lose.length ? ` ${lose.map((one) => one.email).join(", ")} ${lose.length === 1 ? "has" : "have"} no role on it any more.` : "";
      return out
        ? { ok: `${team} is out of ${from?.name}, and in no organisation.`, target: org, team, detail: "out" }
        : {
            ok: `${team} is in now${from && from.id !== org ? `, and out of ${from.name}` : ""}.${lost}`,
            target: org,
            team,
            detail: `${from ? `from ${from.id}` : "in"}${lose.length ? `; ${lose.length} lost their role on it` : ""}`,
          };
    }
  );
}

// Its name, as its people and teams read it. The short name in its address stays.
export async function renameAction(form: FormData): Promise<ActionResult> {
  return within("organisation.renamed", form, "organisation:manage", async (viewer, o) => {
    if (!isAdminOf(viewer, o)) throw new Refused(`Only an admin of ${o.name} renames it.`);
    const name = text(form, "name");
    if (name === o.name) throw new Refused("That's its name already.");
    await changeOrganisation(o.id, (draft) => void (draft.name = name));
    return { ok: `It's called ${name} now.`, target: o.id, detail: `${o.name} → ${name}` };
  });
}

const beyondYou = "That role allows more than you may do here yourself: ask an admin of the organisation.";
// An organisation keeps an admin who can sign in: its last one doesn't step down, nor is taken out, until there's another.
// Whoever runs the installation still may.
async function keepsAnAdmin(viewer: Person, o: Organisation): Promise<(draft: Organisation) => void> {
  if (viewer.admin) return () => {};
  const isAdmin = (org: Organisation) => (id: string) => org.people[id] === ADMIN_ROLE;
  const known = Object.keys(o.people).filter(isAdmin(o));
  const accounts = await accountsOf(known);
  const gone = new Set(known.filter((id) => accounts.get(id)?.banned !== false));
  return (draft) => {
    if (!Object.keys(draft.people).some((id) => isAdmin(draft)(id) && !gone.has(id)))
      throw new Refused(`${o.name} would have no admin left who can sign in: make someone else one first.`);
  };
}

// Someone's place in the organisation: added by their address with a role on all its teams (and a sign-in link), given
// another role, or taken out, which takes them out of its groups and off its teams too. A role that may do more than a
// member's takes a code.
export async function personAction(form: FormData): Promise<ActionResult> {
  return within("organisation.person", form, "people:manage", async (viewer, o) => {
    const move = text(form, "move");
    const role = text(form, "role");
    if (move === "add") {
      const email = text(form, "email").toLowerCase();
      const name = text(form, "name");
      const problem = personProblem({ email, name });
      if (problem) throw new Refused(problem);
      if (!mayGive(viewer, o, role)) throw new Refused(beyondYou);
      if (roleTakesCode(o, role)) await codeOf(viewer, form);
      const { account } = await accountAt(email, name);
      if (Object.hasOwn(o.people, account.id)) throw new Refused(`${email} is in ${o.name} already: change their role below.`);
      await changeOrganisation(o.id, (draft) => {
        draft.people[account.id] = role;
      });
      if (!account.admin)
        await auth().api.signInMagicLink({ body: { email, callbackURL: "/", metadata: { organisation: o.name } }, headers: await headers() });
      return {
        ok: `${email} is in ${o.name} now${account.admin ? "" : ", and has a sign-in link by email"}.`,
        target: email,
        detail: role,
        trail: `added as ${role}`,
      };
    }
    const id = text(form, "userId");
    const emailOf = async (): Promise<string> => (await accountsOf([id])).get(id)?.email ?? "Someone whose account is gone";
    if (move === "off-teams") {
      const theirs = (await outsiders(o)).filter((one) => one.userId === id);
      if (!theirs.length) throw new Refused("They've no role on its teams from outside it.");
      if (!theirs.every((one) => mayGive(viewer, o, one.role))) throw new Refused(beyondYou);
      const email = await emailOf();
      const teams = await dropRoles(id, o.teams);
      return { ok: `${email} has no role on ${teams.join(", ")} any more.`, target: email, detail: `off ${teams.join(", ")}`.slice(0, LIMITS.note) };
    }
    const had = PERSON_ID.test(id) && Object.hasOwn(o.people, id) ? o.people[id] : undefined;
    if (had === undefined) throw new Refused("They're not in this organisation.");
    if (!mayChange(viewer, o, id)) throw new Refused("They may do more here than you, so only an admin of the organisation changes that.");
    const email = await emailOf();
    const keeps = had === ADMIN_ROLE ? await keepsAnAdmin(viewer, o) : () => {};
    if (move === "remove") {
      if (id === viewer.userId && !viewer.admin) throw new Refused("You can't take yourself out: ask another admin.");
      await takeOut(o.id, id, keeps);
      return { ok: `${email} is out of ${o.name}, its groups and its teams.`, target: email, detail: "removed" };
    }
    if (!mayGive(viewer, o, role)) throw new Refused(beyondYou);
    if (role !== had && roleTakesCode(o, role)) await codeOf(viewer, form);
    await changeOrganisation(o.id, (draft) => {
      draft.people[id] = role;
      keeps(draft);
    });
    await unlinkIfNotAllowed(id);
    return { ok: `${email}'s role is changed.`, target: email, detail: role, trail: `${had} → ${role}` };
  });
}

// Someone who may change a group, or who's in it: they may give its role, and each right it holds, since being in the
// group is holding it. So may which teams are in a group with a budget: it's what holds them to it.
async function mayChangeGroup(viewer: Person, o: Organisation, id: string, role: string | null, teams: boolean): Promise<void> {
  if (!mayGive(viewer, o, role)) throw new Refused("That group's role allows more than you may do here yourself: ask an admin of the organisation.");
  const held = heldBy(o, id);
  if (held.length || (teams && o.groups[id]?.budget)) await allowedIn("organisation:manage", o.id);
  const beyond = held.filter((right) => !mayGiveRight(viewer, o, right));
  if (beyond.length)
    throw new Refused(
      `That group holds what you may not do here yourself (${beyond.map((r) => RIGHTS[r].title).join(", ")}): ask an admin of the organisation.`
    );
}

// A group: made or changed (its name, teams and role), its people added or taken out, or the group removed. One that holds
// a right, or whose role may do more than a member's, takes a code.
export async function groupAction(form: FormData): Promise<ActionResult> {
  return within("organisation.group", form, "people:manage", async (viewer, o) => {
    const id = text(form, "group");
    const move = text(form, "move");
    if (!ORGANISATION_ID.test(id)) throw new Refused("Give the group a short name: lowercase letters, digits and dashes.");
    const group = Object.hasOwn(o.groups, id) ? o.groups[id] : undefined;
    if (move === "make" && group) throw new Refused(`There's a group ${id} already.`);
    if (move !== "make" && !group) throw new Refused("No such group.");
    await mayChangeGroup(viewer, o, id, group?.role ?? null, move === "save" || move === "remove");
    if (move === "make" || move === "save") {
      const role = text(form, "role") || null;
      if (!mayGive(viewer, o, role)) throw new Refused(beyondYou);
      if (groupTakesCode(o, id) || roleTakesCode(o, role)) await codeOf(viewer, form);
      const name = text(form, "name");
      const teams = all(form, "team");
      await changeOrganisation(o.id, (draft) => {
        const was = draft.groups[id];
        draft.groups[id] = { name, people: was?.people ?? [], teams, role, budget: was?.budget ?? null };
      });
      return {
        ok: move === "make" ? `${name} is made. Add its people below.` : `${name} is changed.`,
        target: id,
        detail: move,
        trail: `${move === "make" ? "made" : "changed"}: ${teams.length ? `teams ${teams.join(", ")}` : "no teams"}; ${role ? `role ${role}` : "no role"}`,
      };
    }
    if (move === "remove") {
      if (groupTakesCode(o, id)) await codeOf(viewer, form);
      await changeOrganisation(o.id, (draft) => {
        delete draft.groups[id];
      });
      await Promise.all((group?.people ?? []).map((person) => unlinkIfNotAllowed(person)));
      return { ok: `${group?.name} is gone. Its people are still in ${o.name}.`, target: id, detail: "removed" };
    }
    const person = text(form, "userId");
    if (!PERSON_ID.test(person) || !Object.hasOwn(o.people, person)) throw new Refused("Choose someone who's in the organisation.");
    const email = (await accountsOf([person])).get(person)?.email ?? "Someone whose account is gone";
    const out = move === "take-out";
    if (!out && move !== "put-in") throw new Refused("That isn't a change to a group.");
    if (Object.hasOwn((await signOnOf(o.id)).groups, id)) throw new Refused(`${o.name}'s directory says who's in ${group?.name}: change it there.`);
    if (groupTakesCode(o, id)) await codeOf(viewer, form);
    await changeOrganisation(o.id, (draft) => {
      const now = draft.groups[id];
      if (now) now.people = out ? now.people.filter((p) => p !== person) : [...new Set([...now.people, person])];
    });
    if (out) await unlinkIfNotAllowed(person);
    return { ok: `${email} is ${out ? "out of" : "in"} ${group?.name}.`, target: email, detail: `${out ? "out of" : "into"} ${id}`.slice(0, LIMITS.note) };
  });
}
