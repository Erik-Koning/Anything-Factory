// Someone's place on this installation, seen from one organisation: whether they've a part in another, who from outside it
// has a role on its teams, taking them out of it with every role they had there, and what its admins are told by email.
import { ADMIN_ROLE, type Organisation, type Right, RIGHTS, shut } from "../../lib/tasks/organisation.ts";
import type { TeamRole } from "./access.ts";
import { config } from "./config.ts";
import { authDb } from "./db.ts";
import { sendMail } from "./mail.ts";
import { changeOrganisation, dropPerson, organisationsNow, peopleOf } from "./organisations.ts";
import { type Membership, memberships, removeMembership } from "./people.ts";

// Whether they've a part here outside `o`: a role on another team, or in another organisation.
export const hasPartElsewhere = (
  userId: string,
  o: Pick<Organisation, "id" | "teams">,
  all: readonly Organisation[],
  roles: readonly Pick<Membership, "team">[]
): boolean => all.some((other) => other.id !== o.id && peopleOf(other).includes(userId)) || roles.some((m) => !o.teams.includes(m.team));
export const partElsewhere = async (userId: string, o: Pick<Organisation, "id" | "teams">, all: readonly Organisation[]): Promise<boolean> =>
  hasPartElsewhere(userId, o, all, await memberships({ userId }));

// Who has a role of their own on `teams` and isn't in `o`: from before the organisation, or given by whoever runs the
// installation.
export interface Outsider {
  userId: string;
  team: string;
  role: TeamRole;
}
export async function outsiders(o: Organisation, teams: readonly string[] = o.teams): Promise<Outsider[]> {
  const theirs = new Set(peopleOf(o));
  const all = await Promise.all(teams.map((team) => memberships({ team })));
  return all.flat().flatMap(({ userId, team, role }) => (theirs.has(userId) ? [] : [{ userId, team, role }]));
}

// Who'd lose their role on `team` if it were put in `o`, by address: those not in `o`, but for whoever runs the installation,
// who sees every team as it is.
export async function losesOn(o: Organisation, team: string): Promise<{ id: string; email: string }[]> {
  const { accountsOf } = await import("./accounts.ts");
  const accounts = await accountsOf((await outsiders(o, [team])).map((one) => one.userId));
  return [...accounts.values()].flatMap(({ id, email, admin }) => (admin ? [] : [{ id, email }])).sort((a, b) => a.email.localeCompare(b.email));
}

// Takes away someone's own roles on `teams`, and their Macs' keys where they may have none any more.
export async function dropRoles(userId: string, teams: readonly string[]): Promise<string[]> {
  const theirs = (await memberships({ userId })).filter((m) => teams.includes(m.team));
  for (const { team } of theirs) await removeMembership(userId, team);
  const { unlinkIfNotAllowed } = await import("./machines.ts");
  await unlinkIfNotAllowed(userId);
  return theirs.map((m) => m.team);
}

// Takes someone out of an organisation, and of its teams: their role there, their groups, the rights they held by name,
// and any role they had on one of its teams by itself. `also` may refuse it, as the organisation stands then.
export async function takeOut(id: string, userId: string, also: (draft: Organisation) => void = () => {}): Promise<void> {
  const { teams } = await changeOrganisation(id, (draft) => {
    dropPerson(draft, userId);
    also(draft);
  });
  await dropRoles(userId, teams);
}

// The same for what an organisation's directory says, which is never refused: a right it leaves nobody to hold stays shut,
// and the admins hear of it.
export async function directorySays(id: string, change: (draft: Organisation) => void): Promise<Organisation> {
  const now = await changeOrganisation(id, change, { byDirectory: true });
  const left = (Object.keys(now.rights) as Right[]).filter((right) => now.rights[right]?.since === now.updatedAt && shut(now, right));
  if (left.length) await tellShut(now, left);
  return now;
}

// --- What its admins are told -------------------------------------------------------------------------------------------

type Told = { email: string };
// The organisation's admins who can sign in; where there's none, whoever runs the installation, so somebody hears.
async function adminsOf(o: Organisation): Promise<Told[]> {
  const { accountsOf } = await import("./accounts.ts");
  const theirs = [...(await accountsOf(Object.keys(o.people).filter((id) => o.people[id] === ADMIN_ROLE))).values()].filter((a) => !a.banned);
  if (theirs.length) return theirs;
  const { isAdminRole } = await import("./auth.ts");
  const all = await authDb().collection<Told & { role?: string; banned?: boolean }>("user").find({ role: /admin/ }).toArray();
  return all.filter((user) => isAdminRole(user.role) && user.banned !== true);
}
async function tell(o: Organisation, mail: { subject: string; heading: string; lines: string[]; page: string; foot: string }): Promise<void> {
  const link = `${config().baseURL}/organisation/${o.id}${mail.page}`;
  const { subject, heading, lines, foot } = mail;
  const text = `${lines.join("\n\n")}\n\n${link}\n\n${foot}`;
  const sent = await Promise.allSettled(
    (await adminsOf(o)).map(({ email }) => sendMail({ to: email, subject, text, link, heading, lines, button: "Look at it", foot }))
  );
  for (const one of sent) if (one.status === "rejected") console.error(`organisation ${o.id}: an admin wasn't told:`, one.reason);
}

// How its people sign in was changed: whoever controls that can come in as any of them, so every admin hears of it.
export const tellSignOnChanged = (o: Organisation, who: { name: string; email: string }, what: string): Promise<void> =>
  tell(o, {
    subject: `How people sign in to ${o.name} was changed`,
    heading: `${o.name}'s sign-in was changed`,
    lines: [`${who.name} (${who.email}) changed how ${o.name}'s people sign in to Anything Factory: ${what}.`],
    page: "/sign-on",
    foot: "Every admin gets this email. Not expected? Undo it on that page, and ask them.",
  });
const tellShut = (o: Organisation, rights: Right[]): Promise<void> => {
  const titles = rights.map((right) => RIGHTS[right].title.toLowerCase()).join(", ");
  return tell(o, {
    subject: `${o.name} has too few people left to ${titles}`,
    heading: "A right has too few people left",
    lines: [
      `${o.name}'s directory took someone out, and too few people are left who may do this on its teams: ${titles}. Nobody can until you name someone else.`,
    ],
    page: "/access",
    foot: "Every admin gets this email.",
  });
};
