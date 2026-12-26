// Who may see and do what, per team. Pure: the pages and the server actions ask here, and the unit tests prove it.
//
// - admin (the operator): everything, on every team, but only from a session signed in with a second factor;
// - anyone: nothing at all while their session still owes a step: an authenticator's code (admins always, others once
//   they've turned one on), then confirming, from their email, an IP address they haven't used before (admins always,
//   others unless they've turned the check off), then, for someone who signed up and hasn't yet, setting up their
//   authenticator or putting it off;
// - member: the board, what's in progress, journeys, the graph, every request (senders by role), what the team
//   decided in the operator's place (reading it, never reviewing it), sending requests and suggesting tasks for the
//   planner to triage;
// - contributor: the team's overview (status, journeys, progress counts), their own requests, and sending requests;
// - admins and members: the machines they've linked to their account (a6g connect app, server/machines.ts) and the
//   teams each runs; an admin sees every machine. A team's card names only the machines of its members and admins.
//
// Above teams are organisations (lib/tasks/organisation.ts). One's own admin may do everything on its teams and
// nothing anywhere else; a role it defines is a named set of the abilities below, which a person has on one team, on
// every team of the organisation, or on their group's. With no organisation set up there are none of these, and
// everything is as it was. The admin above is the installation's: the operator, in every organisation.
//
// Each right the Constitution gives the operator (approving proposals, allowing a commit, storing a secret…) is held
// by whoever may do it by their role, unless the team's organisation names who holds it: then by them alone (holds).
import { ADMIN_ROLE, holdersOf, type Organisation, organisationOf, type Right, RIGHTS } from "../../lib/tasks/organisation.ts";
import { KINDS, type Kind, SEVERITIES, type Severity } from "../../lib/tasks/model.ts";

export const TEAM_ROLES = ["member", "contributor"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];
export const isTeamRole = (value: unknown): value is TeamRole => typeof value === "string" && (TEAM_ROLES as readonly string[]).includes(value);

export interface Viewer {
  userId: string;
  admin: boolean;
  // This session has a second factor: it began with one (an authenticator code, a backup code, or a passkey that
  // verified the person with a PIN or biometrics), or one was entered since. Admins need it, and so does anyone who has
  // turned on an authenticator.
  secondFactor: boolean;
  // The person has an authenticator turned on.
  twoFactor: boolean;
  // The request comes from an IP address the person has confirmed.
  ipConfirmed: boolean;
  // The organisation whose own sign-in they must use, by name, when this session didn't come through it (sign-on.ts).
  signOnDue?: string;
  // They've a part outside that organisation too, and haven't let it sign them in yet: they do so first, from a session
  // opened another way.
  signOnToLink?: boolean;
  // The person's own choice, an admin's too: a sign-in from an address they haven't used asks them by email first. On
  // unless they turned it off on their account page.
  ipCheck: boolean;
  // How long this device stays signed in without use, in days, as its person chose on the account page
  // (SESSION_DAYS): the usual week, or longer on a device they keep signed in. A device kept longer isn't asked about
  // a new network again (kept), since it was confirmed when it was kept.
  keepDays?: number;
  kept?: boolean;
  // The person signed up (two-factor authentication is on for every sign-up) and hasn't set up their authenticator yet.
  authenticatorDue: boolean;
  // They put it off for this sign-in ("Set it up later"), which they may in their first AUTHENTICATOR_GRACE_DAYS: the
  // next sign-in asks again, and after those days it's set up before anything opens.
  authenticatorPutOff?: boolean;
  // When the account was made (ISO), for that grace.
  signedUpAt?: string;
  // The person's role on each team they belong to.
  teams: Readonly<Record<string, TeamRole>>;
  // What an organisation gives them besides (accessOf): on its teams, by a role of its own, its admin's or a group's,
  // and in the organisation itself. Absent on an installation with none.
  given?: Given;
}

// A role on a team as an organisation gives it: what it's called, and all it allows.
export interface TeamGrant {
  role: string;
  abilities: readonly Ability[];
}
export interface Given {
  teams: Readonly<Record<string, TeamGrant>>;
  organisations: Readonly<Record<string, TeamGrant>>;
  // On each team, the rights its organisation names holders for, and whether they're one of them.
  rights: Readonly<Record<string, Partial<Record<Right, boolean>>>>;
}

export type Ability =
  // The team's status, its journeys and how many tasks are where.
  | "team:overview"
  // The board, what's in progress, the graph, recent merges and each task.
  | "team:board"
  // Every request of the team (otherwise only one's own).
  | "requests:all"
  | "requests:send"
  // Add a task as the operator: a proposal, or approved as it's added (a6g task add).
  | "tasks:add"
  // Suggest a task, which goes to triage for the planner.
  | "tasks:suggest"
  // Who sent a request, by name and email (otherwise by role).
  | "senders:names"
  // Approve, reject, research and escalate proposals; answer what waits on the operator; and review what the team
  // decided in their place (agree, or overturn it).
  | "proposals:decide"
  // Read the decision log: what the team decided in the operator's place, and why each wasn't asked.
  | "decisions:read"
  // Link a Mac to one's account, whose reports then speak for the team.
  | "machines:link"
  // Every machine, whose it is, and the teams each runs (otherwise only one's own).
  | "machines:all"
  // Read the audit log: everyone's sign-ins and changes.
  | "audit:read"
  // Invite people, set their roles, remove and ban them.
  | "people:manage"
  // Pause and resume a team, set its budget and its subscriptions, and see and change its working agreement (how
  // readily it asks the operator): how it runs, the operator's alone, each change with an authenticator code.
  | "team:control"
  // Ask a machine of one's own to start a new team (lib/tasks/start.ts): an admin's alone, with a code.
  | "projects:start"
  // Take a team no Mac runs off the site, and put one back (lib/tasks/controls.ts retiredOf): an admin's alone, with
  // a code.
  | "team:retire"
  // Set up organisations, and say which teams each has: the installation's admin's alone.
  | "organisations:all"
  // Change an organisation: its groups, roles, who holds which right, the rules it locks and its sign-in.
  | "organisation:manage"
  // See what an organisation's teams and departments spend.
  | "organisation:spend"
  | "api:tokens";

export const ROLE_ABILITIES: Record<TeamRole, readonly Ability[]> = {
  member: ["team:overview", "team:board", "requests:all", "requests:send", "tasks:suggest", "decisions:read", "machines:link"],
  contributor: ["team:overview", "requests:send"],
};

// What a role an organisation defines may allow, in the words its page shows: on its teams, and in the organisation
// itself. Every machine and starting a project are the installation's admin's alone: a Mac runs other
// organisations' teams too.
export const TEAM_ABILITIES = {
  "team:overview": "See a team's overview",
  "team:board": "See the board, the graph and each task",
  "requests:all": "See every request",
  "requests:send": "Send requests",
  "senders:names": "See who sent a request, by name",
  "tasks:suggest": "Suggest tasks",
  "tasks:add": "Add tasks as the operator",
  "proposals:decide": "Decide proposals, answer questions and review decisions",
  "decisions:read": "Read the decision log",
  "machines:link": "Link a Mac that runs a team",
  "team:control": "Pause, resume and change how a team runs",
  "team:retire": "Delete a team or take it off the site",
} as const satisfies Partial<Record<Ability, string>>;
export const ORGANISATION_ABILITIES = {
  "people:manage": "Invite people and set their roles and groups",
  "organisation:manage": "Change roles, rights and locked rules",
  "organisation:spend": "See what departments spend",
  "audit:read": "Read the audit trail",
} as const satisfies Partial<Record<Ability, string>>;
const GIVEABLE: readonly string[] = [...Object.keys(TEAM_ABILITIES), ...Object.keys(ORGANISATION_ABILITIES)];
export const isGiveable = (value: unknown): value is Ability => typeof value === "string" && GIVEABLE.includes(value);

// All a role allows in `organisation`: an admin's everything there, a role of its own what it says, and a built-in one
// what it always did. Null for a role nobody defined (one since removed, say), which allows nothing.
export function roleGrant(organisation: Organisation | null, role: string): TeamGrant | null {
  if (isTeamRole(role)) return { role, abilities: ROLE_ABILITIES[role] };
  if (!organisation) return null;
  if (role === ADMIN_ROLE) return { role, abilities: GIVEABLE as readonly Ability[] };
  const own = Object.hasOwn(organisation.roles, role) ? organisation.roles[role] : undefined;
  return own ? { role: own.name, abilities: own.abilities.filter(isGiveable) } : null;
}

// What a person's memberships and the organisations give them: `teams`, their own role on each team as ever, and
// `given`, what an organisation adds to it by their role there or their groups', or nothing when there are none.
export function accessOf(
  userId: string,
  memberships: readonly { team: string; role: string }[],
  organisations: readonly Organisation[]
): { teams: Record<string, TeamRole>; given?: Given } {
  const teams: Record<string, TeamRole> = {};
  for (const { team, role } of memberships) if (isTeamRole(role)) teams[team] = role;
  if (!organisations.length) return { teams };
  const onTeams: Record<string, TeamGrant> = {};
  const within: Record<string, TeamGrant> = {};
  const rights: Record<string, Partial<Record<Right, boolean>>> = {};
  // Only what a role says of teams counts on one, and whoever may do anything there sees its overview. Two roles at
  // once allow all that either does, called by the one that allows more.
  const add = (team: string, grant: TeamGrant | null): void => {
    const abilities = grant?.abilities.filter((a) => Object.hasOwn(TEAM_ABILITIES, a)) ?? [];
    if (!grant || !abilities.length) return;
    const had = Object.hasOwn(onTeams, team) ? onTeams[team] : undefined;
    onTeams[team] = {
      role: had && had.abilities.length >= abilities.length ? had.role : grant.role,
      abilities: [...new Set<Ability>(["team:overview", ...(had?.abilities ?? []), ...abilities])],
    };
  };
  for (const o of organisations) {
    const own = Object.hasOwn(o.people, userId) ? roleGrant(o, o.people[userId] ?? "") : null;
    if (own) {
      within[o.id] = { role: own.role, abilities: own.abilities.filter((a) => Object.hasOwn(ORGANISATION_ABILITIES, a)) };
      for (const team of o.teams) add(team, own);
    }
    for (const group of Object.values(o.groups))
      if (group.role !== null && group.people.includes(userId)) for (const team of group.teams) add(team, roleGrant(o, group.role));
    const named = (Object.keys(RIGHTS) as Right[]).flatMap((right) => {
      const rule = holdersOf(o, right);
      return rule?.named ? [[right, rule.people.has(userId)] as const] : [];
    });
    if (!named.length) continue;
    for (const team of o.teams) {
      rights[team] = Object.fromEntries(named);
      // Whoever holds a right sees the work it's about, whatever else they are there.
      if (named.some(([, theirs]) => theirs)) add(team, HOLDER);
    }
  }
  return { teams, given: { teams: onTeams, organisations: within, rights } };
}

const HOLDER: TeamGrant = { role: "approver", abilities: ["team:overview", "team:board"] };

// What each right is part of, for whoever holds it by their role.
const RIGHT_ABILITY = {
  proposals: "proposals:decide",
  direction: "proposals:decide",
  rules: "team:control",
  allow: "team:control",
  secret: "team:control",
  production: "team:control",
  run: "team:control",
} as const satisfies Record<Right, Ability>;

// Whether `viewer` holds `right` on `team`: one of those its organisation names, the installation's admin only when
// they're among them; where it names nobody, whoever may do it by their role, as ever.
export function holds(viewer: Viewer | null, right: Right, team: string, ability: Ability = RIGHT_ABILITY[right]): boolean {
  if (!viewer || blocked(viewer)) return false;
  const named = viewer.given && Object.hasOwn(viewer.given.rights, team) ? viewer.given.rights[team]?.[right] : undefined;
  return named ?? can(viewer, ability, team);
}
// Whether `viewer` stops, resumes, restarts and upgrades `team`; deletes it or takes it off the site; and sees its rules:
// the agreement, the budget and the settings.
export const runs = (viewer: Viewer | null, team: string): boolean => can(viewer, "team:control", team) || holds(viewer, "run", team);
export const deletes = (viewer: Viewer | null, team: string): boolean => holds(viewer, "run", team, "team:retire");
export const seesRules = (viewer: Viewer | null, team: string): boolean => can(viewer, "team:control", team) || holds(viewer, "rules", team);
// Whether `viewer` hears of what takes `ability` to see.
export const hears = (viewer: Viewer | null, ability: Ability, team: string): boolean =>
  ability === "proposals:decide" ? decides(viewer, team) : can(viewer, ability, team);
// Whether anything that waits on the operator on `team` is `viewer`'s to settle.
export const decides = (viewer: Viewer | null, team: string): boolean =>
  (["proposals", "direction", "allow", "secret"] as const).some((right) => holds(viewer, right, team));

// Whether `viewer` may give the second yes to something on `team`: they hold a right its organisation asks two people for.
export const givesSecond = (viewer: Viewer | null, team: string, organisations: readonly Organisation[]): boolean => {
  const organisation = organisationOf(organisations, team);
  return (Object.keys(RIGHTS) as Right[]).some((right) => holdersOf(organisation, right)?.two === true && holds(viewer, right, team));
};

// All `person` may do on `team`: their role there, and what their organisation adds.
function abilitiesOn(person: Pick<Viewer, "teams" | "given">, team: string): readonly Ability[] {
  const role = Object.hasOwn(person.teams, team) ? person.teams[team] : undefined;
  const given = person.given && Object.hasOwn(person.given.teams, team) ? person.given.teams[team] : undefined;
  return [...(role ? ROLE_ABILITIES[role] : []), ...(given?.abilities ?? [])];
}

// Whether a new IP address is checked for this person: unless they turned it off, an admin as anyone.
export const checksIp = (person: Pick<Viewer, "ipCheck">): boolean => person.ipCheck;

// How long a session lasts without use: the usual week, or what its person chose for the device on the account page.
export const SESSION_DAYS = { usual: 7, choices: [7, 30, 90], longest: 90 } as const;
// A session's chosen days as stored, or the usual week for one that chose nothing (or something not offered).
export const keepDaysOf = (value: unknown): number =>
  (SESSION_DAYS.choices as readonly number[]).includes(Number(value)) ? Number(value) : SESSION_DAYS.usual;

// How long after signing up the authenticator may be put off: two-factor authentication can't be turned off, only
// set up a little later.
export const AUTHENTICATOR_GRACE_DAYS = 7;
export const mayPutOffAuthenticator = (signedUpAt: string | undefined, now = Date.now()): boolean =>
  !signedUpAt || Date.parse(signedUpAt) + AUTHENTICATOR_GRACE_DAYS * 86_400_000 > now;

// What a session must still do before anything opens: come through its person's organisation, where that's asked; enter an
// authenticator's code, then confirm its IP address by email (not on a device kept signed in), then set up the
// authenticator every sign-up starts with (or put it off for this sign-in, in the first days). Someone who must first
// let that organisation sign them in (sign-on.ts) does so from a session that owes nothing else: that step is last for
// them. Null when nothing's left.
export type PendingStep = "sign-on" | "second-factor" | "confirm-ip" | "set-up-authenticator";
export function pendingStep(viewer: Viewer | null, now = Date.now()): PendingStep | null {
  if (!viewer) return null;
  const signOn = viewer.signOnDue !== undefined && !viewer.admin;
  if (signOn && !viewer.signOnToLink) return "sign-on";
  if ((viewer.admin || viewer.twoFactor) && !viewer.secondFactor) return "second-factor";
  if (checksIp(viewer) && !viewer.ipConfirmed && !viewer.kept) return "confirm-ip";
  const putOff = viewer.authenticatorPutOff === true && mayPutOffAuthenticator(viewer.signedUpAt, now);
  if (!viewer.admin && viewer.authenticatorDue && !viewer.twoFactor && !putOff) return "set-up-authenticator";
  return signOn ? "sign-on" : null;
}
export const blocked = (viewer: Viewer | null): boolean => pendingStep(viewer) !== null;

// What `viewer` is on `team`, by name, or null when they've no part in it: the one test of whether they may know of it.
export function roleIn(viewer: Viewer | null, team: string): string | null {
  if (!viewer || blocked(viewer)) return null;
  if (viewer.admin) return "admin";
  const own = Object.hasOwn(viewer.teams, team) ? (viewer.teams[team] ?? null) : null;
  const given = viewer.given && Object.hasOwn(viewer.given.teams, team) ? viewer.given.teams[team] : undefined;
  return given && (!own || given.abilities.length > ROLE_ABILITIES[own].length) ? given.role : own;
}

// Which of the built-in roles theirs on `team` is nearest, by what it allows: for what a role only sets the start of
// (what they're emailed about, until they choose).
export function nearestRole(person: Owner, team: string): "admin" | TeamRole | null {
  if (person.admin) return "admin";
  const abilities = abilitiesOn(person, team);
  return abilities.includes("proposals:decide") ? "admin" : abilities.includes("team:board") ? "member" : abilities.length ? "contributor" : null;
}

// Whether `viewer` may do `ability`: on `team`, or anywhere for the abilities that aren't a team's (people:manage).
export function can(viewer: Viewer | null, ability: Ability, team?: string): boolean {
  if (!viewer || blocked(viewer)) return false;
  if (viewer.admin) return true;
  if (team === undefined) return false;
  return abilitiesOn(viewer, team).includes(ability);
}

// Whether `viewer` may do `ability` in the organisation `organisation`: the installation's admin in every one, anyone
// else only where a role there says so.
export function canIn(viewer: Viewer | null, ability: Ability, organisation: string): boolean {
  if (!viewer || blocked(viewer)) return false;
  if (viewer.admin) return true;
  const within = viewer.given?.organisations;
  return within !== undefined && Object.hasOwn(within, organisation) && (within[organisation]?.abilities.includes(ability) ?? false);
}

// Whether `viewer` may give someone in `organisation` the role `role`, or change someone who has it: only one that
// allows nothing they may not do there themselves, so nobody makes themselves more than they are.
export function mayGive(viewer: Viewer | null, organisation: Organisation, role: string | null): boolean {
  if (!viewer || !canIn(viewer, "people:manage", organisation.id)) return false;
  if (viewer.admin || role === null) return true;
  const theirs = roleGrant(organisation, organisation.people[viewer.userId] ?? "")?.abilities ?? [];
  // A role that's gone allows nothing, so anyone who manages people may put it right.
  return (roleGrant(organisation, role)?.abilities ?? []).every((ability) => theirs.includes(ability));
}

// Whether `viewer` is an admin of `organisation`, or of the installation: the only ones who change how its people sign in,
// since whoever controls that can come in as any of them.
export const isAdminOf = (viewer: Viewer | null, organisation: Organisation): boolean =>
  viewer !== null && !blocked(viewer) && (viewer.admin || organisation.people[viewer.userId] === ADMIN_ROLE);

// Whether giving someone the role `role` takes a code: one that may do more than a member of a team does.
export const roleTakesCode = (organisation: Organisation, role: string | null): boolean =>
  (roleGrant(organisation, role ?? "")?.abilities ?? []).some((ability) => !ROLE_ABILITIES.member.includes(ability));
// The rights a group holds; and whether changing it, or who's in it, takes a code.
export const heldBy = (organisation: Organisation, group: string): Right[] =>
  (Object.keys(organisation.rights) as Right[]).filter((right) => organisation.rights[right]?.groups.includes(group));
export const groupTakesCode = (organisation: Organisation, group: string): boolean =>
  heldBy(organisation, group).length > 0 || roleTakesCode(organisation, organisation.groups[group]?.role ?? null);

// Whether `viewer` may change or take out `person`, who may do no more there than they may themselves: by their role, their
// groups' roles, and the rights they hold.
export function mayChange(viewer: Viewer | null, organisation: Organisation, person: string): boolean {
  const theirs = Object.keys(organisation.groups).filter((id) => organisation.groups[id]?.people.includes(person));
  const rights = (Object.keys(organisation.rights) as Right[]).filter(
    (right) => organisation.rights[right]?.people.includes(person) || theirs.some((id) => heldBy(organisation, id).includes(right))
  );
  return (
    mayGive(viewer, organisation, organisation.people[person] ?? null) &&
    theirs.every((id) => mayGive(viewer, organisation, organisation.groups[id]?.role ?? null)) &&
    rights.every((right) => mayGiveRight(viewer, organisation, right))
  );
}

// Whether `viewer` may say who holds `right` in `organisation`: someone who may do as much there themselves.
export function mayGiveRight(viewer: Viewer | null, organisation: Organisation, right: Right): boolean {
  if (!viewer || !canIn(viewer, "organisation:manage", organisation.id)) return false;
  return viewer.admin || (roleGrant(organisation, organisation.people[viewer.userId] ?? "")?.abilities.includes(RIGHT_ABILITY[right]) ?? false);
}

// The organisations `viewer` has a page for, of those there are: any they may do something in.
export const visibleOrganisations = <O extends { id: string }>(viewer: Viewer | null, organisations: readonly O[]): O[] =>
  organisations.filter((o) => (Object.keys(ORGANISATION_ABILITIES) as Ability[]).some((ability) => canIn(viewer, ability, o.id)));

// The teams `viewer` sees, of those there are.
export const visibleTeams = (viewer: Viewer | null, teams: readonly string[]): string[] => teams.filter((team) => roleIn(viewer, team) !== null);

// The machines `viewer` sees and may unlink: every one with machines:all, otherwise those they linked themselves.
export function visibleMachines<M extends { userId: string }>(viewer: Viewer | null, machines: readonly M[]): M[] {
  if (!viewer || blocked(viewer)) return [];
  if (can(viewer, "machines:all")) return [...machines];
  return machines.filter((machine) => machine.userId === viewer.userId);
}

// Who may link a machine to their account: an admin, or a member of a team (a contributor runs no team's work). A
// machine whose person no longer may stops reporting.
export const mayLinkMachines = (person: Owner | null | undefined): boolean =>
  !!person &&
  (person.admin ||
    [...Object.keys(person.teams), ...Object.keys(person.given?.teams ?? {})].some((team) => abilitiesOn(person, team).includes("machines:link")));
type Owner = Pick<Viewer, "admin" | "teams" | "given">;

// Whether a machine's report says where `team` runs: its owner is an admin or one of the team's members. Anyone may
// link a machine, and its report names whichever teams it likes; only theirs say anything about a team.
export const runsTeam = (owner: Owner | undefined, team: string): boolean =>
  owner !== undefined && (owner.admin || abilitiesOn(owner, team).includes("machines:link"));

// Whether a linked machine may be asked something for `team` as one of its Macs: its owner runs the team. A member's link
// can say it is any of them, and the machine an ask names acts on it.
export const runsAs = (owner: Owner | undefined, team: string): boolean =>
  owner !== undefined && (owner.admin || abilitiesOn(owner, team).includes("team:control") || owner.given?.rights[team]?.run === true);

// Whether `viewer` sees a request: every one with requests:all, otherwise only one sent from their own stakeholder on
// that team (`own`, or null when they have none there).
export function canSeeRequest(viewer: Viewer | null, team: string, request: { from: string | null }, own: string | null): boolean {
  if (can(viewer, "requests:all", team)) return true;
  return can(viewer, "requests:send", team) && own !== null && request.from === own;
}

export interface Sender {
  id: string;
  name: string;
  email: string;
  role: string;
}
// How a request's sender shows to `viewer`: themselves as "you", to an admin by name and address, to anyone else by
// the role only (names and addresses stay with the operator, Article 8).
export function senderLabel(viewer: Viewer | null, team: string, sender: Sender | null, own: string | null): string {
  if (!sender) return "no stakeholder";
  if (own !== null && sender.id === own) return "you";
  if (can(viewer, "senders:names", team)) return `${sender.name} <${sender.email}> (${sender.role})`;
  return sender.role;
}

// The same, short enough for a card on the board: "you", the name to an admin, the role to anyone else; null when
// nobody is on record (the team's own work).
export function senderShort(viewer: Viewer | null, team: string, sender: Sender | null, own: string | null): string | null {
  if (!sender) return null;
  if (own !== null && sender.id === own) return "you";
  return can(viewer, "senders:names", team) ? sender.name : sender.role;
}

// --- What's accepted ----------------------------------------------------------------------------------------------

export const LIMITS = { title: 200, body: 20_000, note: 2_000, name: 120, label: 80, email: 254, requestsPerDay: 20 } as const;
export const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// The shapes of ids in a URL or a form, checked before any lookup.
export const TEAM_PARAM = /^[a-z][a-z0-9-]{0,62}$/;
export const TASK_ID = /^[1-9]\d{0,8}$/;
export const DECISION_ID = /^d[1-9]\d{0,8}$/;
export const REQUEST_ID = /^r[1-9]\d{0,8}$/;

export function requestProblem(title: string, body: string): string | null {
  if (!title.trim()) return "Give the request a title: what should be possible.";
  if (title.trim().length > LIMITS.title) return `Keep the title to ${LIMITS.title} characters; the rest goes in the description.`;
  if (body.length > LIMITS.body) return `Keep the description to ${LIMITS.body.toLocaleString("en")} characters.`;
  return null;
}

// What a task from the web may be. A suggestion is never a journey (those group the planner's tasks) or test plumbing.
export const SUGGESTED_KINDS: readonly Kind[] = ["feature", "bug", "ux", "chore", "research"];
export const isKind = (value: unknown, suggestion: boolean): value is Kind =>
  typeof value === "string" && (suggestion ? SUGGESTED_KINDS : KINDS).includes(value as Kind);
export const isSeverity = (value: unknown): value is Severity => typeof value === "string" && (SEVERITIES as readonly string[]).includes(value);
// "3, #5 7" as task ids, or null when one of them isn't an id.
export function taskIds(text: string): string[] | null {
  const ids = text
    .split(/[\s,]+/)
    .map((id) => id.replace(/^#/, ""))
    .filter(Boolean);
  return ids.every((id) => TASK_ID.test(id)) ? [...new Set(ids)] : null;
}
export const MAX_AFTER = 20;

export function taskProblem(
  { title, body, kind, severity, after }: { title: string; body: string; kind: string; severity: string; after: string },
  suggestion: boolean
): string | null {
  if (!title.trim()) return "Give the task a title: what should be true when it's done.";
  if (title.trim().length > LIMITS.title) return `Keep the title to ${LIMITS.title} characters; the rest goes in the description.`;
  if (!isKind(kind, suggestion)) return "Choose what kind of work it is.";
  if (severity && !isSeverity(severity)) return "Choose how bad it is: blocker, major or minor.";
  if (suggestion && (kind === "bug" || kind === "ux") && !severity) return "Say how bad it is: blocker, major or minor.";
  if (body.length > LIMITS.body) return `Keep the description to ${LIMITS.body.toLocaleString("en")} characters.`;
  if (suggestion && body.trim().length < 20) return "Say what happened or what's needed, and why, in a sentence or two.";
  const ids = taskIds(after);
  if (!ids) return "List the tasks it comes after by number: 3, 5.";
  if (ids.length > MAX_AFTER) return `It can come after at most ${MAX_AFTER} tasks.`;
  return null;
}

export const DECISIONS = ["approve", "reject", "research", "escalate"] as const;
export type DecisionKind = (typeof DECISIONS)[number];
export const isDecision = (value: unknown): value is DecisionKind => typeof value === "string" && (DECISIONS as readonly string[]).includes(value);

export function decisionProblem(decision: DecisionKind, text: string): string | null {
  if (text.length > LIMITS.note) return `Keep it to ${LIMITS.note.toLocaleString("en")} characters.`;
  if (decision === "approve") return null;
  if (!text.trim())
    return decision === "reject" ? "Say why it's rejected." : decision === "research" ? "Say what to find out." : "Say what has to be decided.";
  return null;
}

// Someone added to an organisation, by their address: what's wrong with it, or null.
export function personProblem({ email, name }: { email: string; name: string }): string | null {
  if (!EMAIL.test(email) || email.length > LIMITS.email) return "Give an email address (name@example.com).";
  if (!name.trim() || name.length > LIMITS.name) return `Give their name (up to ${LIMITS.name} characters).`;
  return null;
}

export function invitationProblem({
  email,
  name,
  team,
  role,
  label,
}: {
  email: string;
  name: string;
  team: string;
  role: string;
  label: string;
}): string | null {
  if (!EMAIL.test(email) || email.length > LIMITS.email) return "Give an email address (name@example.com).";
  if (!name.trim() || name.length > LIMITS.name) return `Give their name (up to ${LIMITS.name} characters).`;
  if (!TEAM_PARAM.test(team)) return "Choose a team.";
  if (!isTeamRole(role)) return "Choose member or contributor.";
  if (label.length > LIMITS.label) return `Keep their role for the agents to ${LIMITS.label} characters (customer, sales, support…).`;
  return null;
}
