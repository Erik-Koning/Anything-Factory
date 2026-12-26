// An organisation: the layer above teams (docs/plans/complete-factory.md, "Layers, and who wins"). It says which teams
// are its own, who belongs to it and in which groups, what its access roles allow, who holds each right the Constitution
// gives the operator, and the rules no team of its may loosen. One document each in the task store's `organisations`,
// written on the web app and read by the factory, which checks it again for itself.
//
// An installation with none behaves as one always did: every team in one implicit organisation, the operator holding
// every right. So does a team that's in no organisation.
//
// People are here by their account's id only, never a name or an address (Article 8): those stay in the web app's
// accounts. Pure: no store, no clock but what it's given.
import { lockProblem } from "../layers.ts";
import type { Control } from "./controls.ts";
import { type Approval, type Doc, nowIso, OPERATOR, Refused, type Status, type Task } from "./model.ts";

export type { Approval } from "./model.ts";

// The rights the Constitution gives the operator, each of which an organisation may give to named people or groups.
// `two`: whether it may ask for two different people. Stopping a team is none of them: it's never held back.
export const RIGHTS = {
  proposals: { title: "Approve proposals", says: "approving proposals, answering the team's questions and reviewing what it decided", two: true },
  direction: { title: "Set the direction", says: "deciding where the product goes next", two: true },
  rules: { title: "Change the rules", says: "changing a team's agreement, budget and subscriptions", two: true },
  allow: { title: "Allow a commit", says: "allowing a commit that checks less", two: true },
  secret: { title: "Store a secret", says: "storing a secret for a team", two: true },
  production: { title: "Release to production", says: "releasing to production", two: true },
  run: { title: "Run the teams", says: "resuming, restarting, upgrading and deleting a team", two: false },
} as const;
export type Right = keyof typeof RIGHTS;
// Checked like the others (rightRefusal), but nothing asks for it from the site yet: a release is put live at the team's
// own terminal, by its operator. Naming who holds it would promise what doesn't hold, so it's refused until something does.
export const NOT_YET: readonly Right[] = ["production"];
export const isRight = (value: unknown): value is Right => typeof value === "string" && Object.hasOwn(RIGHTS, value);

// Who holds a right: people by their account's id, and groups by theirs. `two`: it takes two different people.
// `anyone`: whoever may by their role, as if there were no rule but its two people. Without that, a rule nobody is left
// in is held by nobody: the last of them leaving never opens it to everyone.
// `since`: when who holds it last changed, and `earlier` who held it before that, from the first: what was approved
// under a rule is held to the rule of that day, whatever it says now. Both are `changed`'s to keep.
export interface RightRule {
  people: string[];
  groups: string[];
  anyone?: true;
  two: boolean;
  since: string;
  earlier?: EarlierRule[];
}
// A rule as it was, with the people its groups had then.
export interface EarlierRule {
  since: string;
  people: string[];
  anyone?: true;
  two: boolean;
}

// What a department may spend over its teams, in API-equivalent dollars; reaching one pauses its teams as a team's own
// budget would (lib/budget.ts).
export interface GroupBudget {
  daily: number | null;
  weekly: number | null;
  autoResume: boolean;
}

// People who belong together, and the teams that are theirs. With a role, its people have it on those teams. A group
// with teams is what the spend pages call a department.
export interface Group {
  name: string;
  people: string[];
  teams: string[];
  role: string | null;
  budget: GroupBudget | null;
}

// A named set of permissions (web/server/access.ts lists them).
export interface AccessRole {
  name: string;
  abilities: string[];
}

// A rule no team of the organisation may loosen (lib/layers.ts), and why, in the words the team's page shows.
export interface Lock {
  value: unknown;
  why: string;
}

export interface Organisation extends Doc {
  name: string;
  createdAt: string;
  updatedAt: string;
  teams: string[];
  // Each person's role on every team of the organisation, by their account's id: ADMIN_ROLE, or one of `roles`.
  people: Record<string, string>;
  groups: Record<string, Group>;
  roles: Record<string, AccessRole>;
  rights: Partial<Record<Right, RightRule>>;
  locks: Record<string, Lock>;
  // How long the audit trail is kept, in days; null keeps all of it.
  retention: { trailDays: number | null };
  // The web app's word for this version of it (lib/tasks/signed.ts), which a Mac that takes only signed asks looks for.
  proof?: string;
}

export const ADMIN_ROLE = "admin";
export const ORGANISATION_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const PERSON_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const TRAIL_DAYS = { least: 30, most: 3650 } as const;
export const ORGANISATION_LIMITS = { name: 80, why: 300, groups: 200, roles: 50, earlier: 100 } as const;

export const newOrganisation = (id: string, name: string, at = nowIso()): Organisation => ({
  id,
  version: 1,
  name: name.trim(),
  createdAt: at,
  updatedAt: at,
  teams: [],
  people: {},
  groups: {},
  roles: {},
  rights: {},
  locks: {},
  retention: { trailDays: null },
});

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const amount = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

// A document as it's stored, with whatever an earlier version left out filled in, and what can't be read left out.
export function organisationFrom(raw: unknown): Organisation | null {
  const doc = object(raw);
  if (typeof doc["id"] !== "string" || !ORGANISATION_ID.test(doc["id"])) return null;
  const at = typeof doc["createdAt"] === "string" ? doc["createdAt"] : new Date(0).toISOString();
  const rights: Organisation["rights"] = {};
  for (const [right, value] of Object.entries(object(doc["rights"]))) {
    const rule = object(value);
    const since = (value: unknown): string => (typeof value === "string" ? value : at);
    const anyone = (value: unknown): { anyone?: true } => (value === true ? { anyone: true } : {});
    const earlier = (Array.isArray(rule["earlier"]) ? rule["earlier"] : []).map(object);
    if (isRight(right))
      rights[right] = {
        people: strings(rule["people"]),
        groups: strings(rule["groups"]),
        ...anyone(rule["anyone"]),
        two: rule["two"] === true && RIGHTS[right].two,
        since: since(rule["since"]),
        ...(earlier.length
          ? { earlier: earlier.map((e) => ({ since: since(e["since"]), people: strings(e["people"]), ...anyone(e["anyone"]), two: e["two"] === true })) }
          : {}),
      };
  }
  const days = object(doc["retention"])["trailDays"];
  return {
    id: doc["id"],
    version: typeof doc["version"] === "number" ? doc["version"] : 1,
    name: typeof doc["name"] === "string" && doc["name"] ? doc["name"] : doc["id"],
    createdAt: at,
    updatedAt: typeof doc["updatedAt"] === "string" ? doc["updatedAt"] : at,
    teams: strings(doc["teams"]),
    people: Object.fromEntries(Object.entries(object(doc["people"])).filter((e): e is [string, string] => typeof e[1] === "string")),
    groups: Object.fromEntries(
      Object.entries(object(doc["groups"])).map(([id, value]) => {
        const group = object(value);
        const budget = object(group["budget"]);
        const daily = amount(budget["daily"]);
        const weekly = amount(budget["weekly"]);
        return [
          id,
          {
            name: typeof group["name"] === "string" ? group["name"] : id,
            people: strings(group["people"]),
            teams: strings(group["teams"]),
            role: typeof group["role"] === "string" ? group["role"] : null,
            budget: daily === null && weekly === null ? null : { daily, weekly, autoResume: budget["autoResume"] === true },
          },
        ];
      })
    ),
    roles: Object.fromEntries(
      Object.entries(object(doc["roles"])).map(([id, value]) => {
        const role = object(value);
        return [id, { name: typeof role["name"] === "string" ? role["name"] : id, abilities: strings(role["abilities"]) }];
      })
    ),
    rights,
    locks: Object.fromEntries(
      Object.entries(object(doc["locks"])).map(([setting, value]) => {
        const lock = object(value);
        return [setting, { value: lock["value"], why: typeof lock["why"] === "string" ? lock["why"] : "" }];
      })
    ),
    retention: { trailDays: typeof days === "number" && days >= TRAIL_DAYS.least ? days : null },
    ...(typeof doc["proof"] === "string" ? { proof: doc["proof"] } : {}),
  };
}

export interface Holders {
  people: Set<string>;
  // Only they, rather than whoever may by their role.
  named: boolean;
  two: boolean;
  since: string;
}

// Who holds `right`: null when the organisation says nothing of it, so the operator does, as ever.
export function holdersOf(organisation: Organisation | null, right: Right): Holders | null {
  const rule = organisation?.rights[right];
  if (!organisation || !rule) return null;
  const people = new Set([...rule.people, ...rule.groups.flatMap((id) => organisation.groups[id]?.people ?? [])]);
  return { people, named: !rule.anyone, two: rule.two, since: rule.since };
}
// Who held it at `at`, by the rule of that moment: null from before there was one.
function heldAt(organisation: Organisation | null, right: Right, at: string): Holders | null {
  const now = holdersOf(organisation, right);
  if (!now || at >= now.since) return now;
  const then = (organisation?.rights[right]?.earlier ?? []).findLast((e) => e.since <= at);
  return then ? { people: new Set(then.people), named: !then.anyone, two: then.two, since: then.since } : null;
}
// Whether fewer hold a right than its rule takes: until an admin names someone, it's shut.
export const shut = (organisation: Organisation, right: Right): boolean => {
  const holders = holdersOf(organisation, right);
  return holders !== null && holders.named && holders.people.size < (holders.two ? 2 : 1);
};

// Who that is, for a person to read: groups by name; people only by how many, since their names aren't kept here.
export function holderWords(organisation: Organisation, right: Right): string {
  const rule = organisation.rights[right];
  if (!rule || rule.anyone) return "the operator";
  if (!holdersOf(organisation, right)?.people.size) return "people who have all left";
  const groups = rule.groups.map((id) => organisation.groups[id]?.name ?? id);
  const people = rule.people.length;
  return [...groups, ...(people ? [people === 1 ? "one named person" : `${people} named people`] : [])].join(" and ");
}

// Why what `approvals` agreed to may not go ahead under the organisation's rules, or null when it may. `at`: when it
// was asked for; an ask from before the rule last changed was held to the rule of its day. The web app asks this
// before it writes anything, and the factory again before it acts (decide.ts, answer.ts, lib/control-trust.ts, a claim).
// `one`: this much of the right takes a single holder's yes even where the rest takes two: what starts no work and
// loosens nothing (rejecting a proposal, agreeing with what the team decided).
export function rightRefusal(
  organisation: Organisation | null,
  right: Right,
  approvals: readonly Approval[] | null | undefined,
  at: string,
  { one = false }: { one?: boolean } = {}
): string | null {
  const rule = heldAt(organisation, right, at);
  const two = rule?.two === true && !one;
  if (!organisation || !rule || (!rule.named && !two)) return null;
  const given = new Set((approvals ?? []).map((a) => a.person));
  const theirs = rule.named ? [...given].filter((person) => rule.people.has(person)) : [...given];
  const who = holderWords(organisation, right);
  const what = RIGHTS[right].says;
  if (!theirs.length)
    return rule.named
      ? shut(organisation, right) && !one
        ? `${organisation.name} gives ${what} to ${who}: it waits until an admin of ${organisation.name} names who holds it, on the web app`
        : `${organisation.name} gives ${what} to ${who}: it takes their yes on the web app`
      : `${organisation.name} asks for two people for ${what}: it's done on the web app`;
  if (two && theirs.length < 2) return `${organisation.name} asks for two different people for ${what}, and only one agreed`;
  return null;
}

// What an approval lets happen to a task.
export const WORKED_ON: readonly Status[] = ["approved", "building", "review"];
// Why the operator's approval on `task` doesn't stand under the organisation's rules, or null when it does (or when it
// was the team's own approver who gave it). One that says it's approved with no approval on it was moved there past the
// approving. lib/control-trust.ts asks this of each task a machine reads, and whatever starts work on one reads its answer
// (model.ts WITHHELD).
export function approvalRefusal(organisation: Organisation | null, task: Pick<Task, "id" | "kind" | "approval"> & { status?: Status }): string | null {
  const right = task.kind === "direction" ? "direction" : "proposals";
  if (!task.approval) {
    const rule = task.status && WORKED_ON.includes(task.status) ? holdersOf(organisation, right) : null;
    const why = rule && rightRefusal(organisation, right, undefined, rule.since);
    return why && `#${task.id} waits: it was never approved, and ${why}`;
  }
  if (task.approval.by !== OPERATOR) return null;
  const why = rightRefusal(organisation, right, task.approval.people, task.approval.at);
  return why && `#${task.id} waits: ${why}`;
}

// The right an ask to a team's lead takes, or null for one that takes none: stopping a team is never held back, and what
// the watchdog and the machines record is no one's ask.
export function needOf(control: Pick<Control, "kind" | "by" | "action" | "check" | "map">): { right: Right; one: boolean } | null {
  const web = control.by.startsWith("web:");
  if (control.by !== OPERATOR && !web) return null;
  switch (control.kind) {
    case "budget":
    case "agreement":
    case "subscriptions":
      return { right: "rules", one: false };
    case "review":
      return { right: "proposals", one: true };
    case "secret":
      return { right: "secret", one: false };
    case "resume":
      return { right: "run", one: true };
    // At its own terminal a Mac does these itself, and the ask is only its record of that.
    case "retire":
    case "restore":
    case "mac":
      return web ? { right: "run", one: true } : null;
    case "action":
      if (control.action === "allow") return { right: "allow", one: false };
      // A check that's the operator's is theirs to pass as a proposal is theirs to approve; sending work back starts none.
      if (control.action === "check") return { right: "proposals", one: control.check?.verdict === "issues" };
      // Who does each hand-off is a rule; trying a change on the team's history changes none.
      if (control.action === "map") return control.map?.only === "try" ? null : { right: "rules", one: false };
      return web && control.action !== "interrupt" ? { right: "run", one: true } : null;
    // Taking an ask back starts nothing, and only one the web app signed counts (lib/macs.ts asSigned): it asks whose word it
    // takes, and withdraws what was asked of a Mac that's unlinked or gone by itself.
    case "mac-withdrawn":
      return null;
    default:
      return null;
  }
}

// The organisation with `change` made, checked: what's wrong with it is thrown as a Refused, in words for whoever asked.
// A right whose holders changed (its people, its groups, or who's in one of those groups) says since when, and who held it
// before. A change that would leave a right with too few to use it is refused, but `byDirectory`: who has left has left,
// so there the right stays shut (`shut` says which are). One that was short already doesn't hold up other changes.
export function changed(
  organisation: Organisation,
  change: (draft: Organisation) => void,
  at = nowIso(),
  { byDirectory = false }: { byDirectory?: boolean } = {}
): Organisation {
  const next = structuredClone(organisation);
  change(next);
  delete next.proof;
  const short: Right[] = [];
  for (const right of Object.keys(next.rights) as Right[]) {
    const rule = next.rights[right] as RightRule;
    const was = organisation.rights[right];
    const holders = (o: Organisation): string => {
      const h = holdersOf(o, right);
      return JSON.stringify(h && [[...h.people].sort(), h.named, h.two]);
    };
    const same = was !== undefined && holders(organisation) === holders(next);
    const before = holdersOf(organisation, right);
    const earlier: EarlierRule[] = [
      ...(was?.earlier ?? []),
      ...(before && !same
        ? [{ since: before.since, people: [...before.people], ...(before.named ? {} : { anyone: true as const }), two: before.two }]
        : []),
    ];
    rule.since = same ? was.since : at;
    if (earlier.length) rule.earlier = earlier.slice(-ORGANISATION_LIMITS.earlier);
    else delete rule.earlier;
    if (shut(next, right) && !same && !byDirectory) short.push(right);
  }
  const problem = organisationProblem(next) ?? short.map((right) => shortWords(next, right))[0];
  if (problem) throw new Refused(problem);
  return { ...next, updatedAt: at };
}
const shortWords = (o: Organisation, right: Right): string =>
  o.rights[right]?.two
    ? `${RIGHTS[right].title} takes two people, and fewer than two hold it: name someone else for it first.`
    : `Nobody holds ${RIGHTS[right].title} then: name someone else for it first.`;

// What's wrong with an organisation as it stands, or null.
export function organisationProblem(o: Organisation): string | null {
  if (!ORGANISATION_ID.test(o.id)) return "Its short name is lowercase letters, digits and dashes, starting with a letter.";
  if (!o.name.trim() || o.name.length > ORGANISATION_LIMITS.name) return `Give it a name, up to ${ORGANISATION_LIMITS.name} characters.`;
  if (Object.keys(o.groups).length > ORGANISATION_LIMITS.groups) return `An organisation has at most ${ORGANISATION_LIMITS.groups} groups.`;
  if (Object.keys(o.roles).length > ORGANISATION_LIMITS.roles) return `An organisation has at most ${ORGANISATION_LIMITS.roles} roles of its own.`;
  const role = (id: string): boolean => hasRole(o, id);
  for (const [id, group] of Object.entries(o.groups)) {
    if (!ORGANISATION_ID.test(id)) return `${id} isn't a group's short name.`;
    if (!group.name.trim() || group.name.length > ORGANISATION_LIMITS.name) return `Give the group a name, up to ${ORGANISATION_LIMITS.name} characters.`;
    const outside = group.teams.filter((team) => !o.teams.includes(team));
    if (outside.length) return `${outside.join(", ")} isn't one of ${o.name}'s teams.`;
    if (group.role !== null && !role(group.role)) return `${o.name} has no role ${group.role}: choose another for ${group.name}.`;
    if (group.budget && !group.teams.length) return `Give ${group.name} its teams before a budget: it's what they spend.`;
  }
  for (const [id, own] of Object.entries(o.roles)) {
    if (!ORGANISATION_ID.test(id) || id === ADMIN_ROLE || BUILT_IN_ROLES.includes(id)) return `${id} can't be a role's short name.`;
    if (!own.name.trim() || own.name.length > ORGANISATION_LIMITS.name) return `Give the role a name, up to ${ORGANISATION_LIMITS.name} characters.`;
  }
  const lost = Object.values(o.people).find((id) => !role(id));
  if (lost !== undefined) return `Someone has the role ${lost}, which would be gone: give them another first.`;
  for (const [right, rule] of Object.entries(o.rights) as [Right, RightRule][]) {
    if (NOT_YET.includes(right)) return `${RIGHTS[right].title} is the operator's alone, at the team's own terminal: nobody can be named for it yet.`;
    const unknown = rule.groups.filter((id) => !Object.hasOwn(o.groups, id));
    if (unknown.length) return `${RIGHTS[right].title} is held by a group that's gone (${unknown.join(", ")}): choose who holds it first.`;
    if (rule.two && !RIGHTS[right].two) return `${RIGHTS[right].title} never waits for a second person.`;
    if (rule.anyone && (rule.people.length || rule.groups.length)) return `${RIGHTS[right].title}: name who holds it, or leave it to anyone who may.`;
  }
  for (const [setting, lock] of Object.entries(o.locks)) {
    const wrong = lockProblem(setting, lock.value);
    if (wrong) return wrong;
    if (!lock.why.trim() || lock.why.length > ORGANISATION_LIMITS.why)
      return `Say why ${setting} is locked, up to ${ORGANISATION_LIMITS.why} characters: its teams read it.`;
  }
  const days = o.retention.trailDays;
  if (days !== null && (!Number.isInteger(days) || days < TRAIL_DAYS.least || days > TRAIL_DAYS.most))
    return `The audit trail is kept from ${TRAIL_DAYS.least} to ${TRAIL_DAYS.most} days, or for good.`;
  return null;
}

// The roles every installation has, which no organisation may redefine (web/server/access.ts says what each allows).
export const BUILT_IN_ROLES: readonly string[] = ["member", "contributor"];
export const hasRole = (o: Pick<Organisation, "roles">, id: string): boolean =>
  id === ADMIN_ROLE || BUILT_IN_ROLES.includes(id) || Object.hasOwn(o.roles, id);

// The organisation a team is in, of those there are: null when it's in none.
export const organisationOf = (organisations: readonly Organisation[], team: string): Organisation | null =>
  organisations.find((o) => o.teams.includes(team)) ?? null;
