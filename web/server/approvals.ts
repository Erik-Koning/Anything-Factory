// Asks that take a second person's yes. Where a team's organisation asks for two people for something (approving a
// proposal, allowing a commit, storing a secret, changing the rules: lib/tasks/organisation.ts RIGHTS), the first
// person's form is kept here, as they sent it and without their code, until someone else who holds the right agrees to
// exactly that, with a code of their own, on the Approvals page, which shows them all of it. Then it runs as the first
// would have run it, carrying both people's yes, which the factory checks again.
//
// Kept with the accounts, not the task graphs: agents never see it. A secret's form holds only what the browser sealed
// to the team's Mac, and is dropped as soon as it's settled or runs out.
import "server-only";
import { randomBytes } from "node:crypto";
import { Refused } from "../../lib/tasks/model.ts";
import { type Approval, holdersOf, holderWords, type Right, RIGHTS } from "../../lib/tasks/organisation.ts";
import { SEALED_MINUTES } from "../../lib/tasks/sealed.ts";
import { digest } from "../../lib/tasks/trail.ts";
import { type Ability, can, holds } from "./access.ts";
import { accessOfAccount, accountsOf } from "./accounts.ts";
import { authDb } from "./db.ts";
import { organisationOfTeam, organisations } from "./organisations.ts";
import { checkCode } from "./step-up.ts";
import { authHeaders, type Person, record } from "./viewer.ts";

// How long an ask waits for its second person: a day, or for a sealed secret, what leaves its Mac time to take it.
const APPROVAL_HOURS = 24;
const SECRET_MINUTES = SEALED_MINUTES - 15;

export interface AskWaiting {
  id: string;
  team: string;
  right: Right;
  // The server action it runs, by name (app/approvals/actions.ts), and its form.
  action: string;
  fields: [string, string][] | null;
  // What's asked, in words: a line, and each thing it does, with what the person wrote.
  says: string;
  detail: string | null;
  // The task it's about, to read whole.
  task?: string | null;
  by: string;
  at: Date;
  expiresAt: Date;
  state: "waiting" | "given" | "refused" | "withdrawn";
  // Who settled it, and when.
  second: string | null;
  settledAt: Date | null;
}
type Stored = Omit<AskWaiting, "id"> & { _id: string; purgeAt: Date; of?: string | null };

const collection = () => authDb().collection<Stored>("approvals");
let indexed: Promise<unknown> | null = null;
const ensureIndexes = (): Promise<unknown> =>
  (indexed ??= collection()
    .createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 })
    .catch((error: unknown) => console.warn("approvals: index not made:", (error as Error).message)));

// Thrown in place of going ahead: it's asked, and waits for a second person.
export class Waits extends Error {}

// A form's own fields, as they're kept and compared: never the code, nor what React adds.
const fieldsOf = (form: FormData): [string, string][] =>
  [...form.entries()].filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && !["code", "approval"].includes(entry[0]) && !entry[0].startsWith("$ACTION")
  );

const DAY_MS = 86_400_000;

// Whose yes `viewer`'s ask carries to the factory: nothing where the team's organisation says nothing of the right (the
// operator's, as ever); theirs alone where one is enough (`one`: this much of the right takes one, as the factory's own
// check has it); and theirs with the first person's where it takes two. The first person's ask is kept and Waits is
// thrown. Call it last, once all else about the ask holds. `coded`: their code was checked already. `says` and `detail`
// say everything the ask does as things stand now, since they're what the second person agrees to, and `of` is what else it
// stands on as the first person read it: where any is otherwise by then, it's asked for again.
export async function yesTo(
  viewer: Person,
  team: string,
  right: Right,
  ask: { action: string; form: FormData; says: string; detail?: string | null; task?: string; of?: unknown; one?: boolean; coded?: boolean }
): Promise<Approval[]> {
  const organisation = await organisationOfTeam(team);
  const rule = holdersOf(organisation, right);
  if (!organisation || !rule || (!rule.named && !rule.two)) return [];
  const now = new Date();
  const mine = { person: viewer.userId, at: now.toISOString() };
  if (!rule.two || ask.one) return [mine];
  const fields = fieldsOf(ask.form);
  const detail = ask.detail?.trim() || null;
  const of = ask.of === undefined ? null : digest(ask.of);
  const id = ask.form.get("approval");
  if (typeof id !== "string" || !id) {
    void ensureIndexes();
    const waiting = await collection().findOne({ team, action: ask.action, by: viewer.userId, state: "waiting", expiresAt: { $gt: now }, fields });
    if (waiting) throw new Refused("You asked for that already: it waits for a second person under Approvals.");
    const lasts = right === "secret" ? SECRET_MINUTES * 60_000 : APPROVAL_HOURS * 3_600_000;
    const made = randomBytes(12).toString("base64url");
    await collection().insertOne({
      _id: made,
      team,
      right,
      action: ask.action,
      fields,
      says: ask.says,
      detail,
      task: ask.task ?? null,
      of,
      by: viewer.userId,
      at: now,
      expiresAt: new Date(now.getTime() + lasts),
      purgeAt: new Date(now.getTime() + 30 * DAY_MS),
      state: "waiting",
      second: null,
      settledAt: null,
    });
    await record(viewer, { action: "approval.asked", outcome: "ok", team, target: ask.says, trail: inTrail({ id: made, right, task: ask.task }) });
    const who = rule.named ? `someone else from ${holderWords(organisation, right)}` : "someone else who may";
    throw new Waits(
      `Asked: ${ask.says}. ${organisation.name} asks for two people, so it goes ahead once ${who} agrees under Approvals, within ${right === "secret" ? `${SECRET_MINUTES} minutes` : "a day"}.`
    );
  }
  const waiting = await collection().findOne({ _id: id });
  if (!waiting || waiting.state !== "waiting" || waiting.expiresAt <= now) throw new Refused("That was settled already, or ran out: ask for it again.");
  if (waiting.by === viewer.userId) throw new Refused("It takes someone else's yes: this one is your own ask.");
  if (waiting.team !== team || waiting.right !== right || waiting.action !== ask.action || JSON.stringify(waiting.fields) !== JSON.stringify(fields))
    throw new Refused("That isn't what was asked for: agree to it from the Approvals page.");
  if (waiting.says !== ask.says || waiting.detail !== detail || (waiting.of ?? null) !== of)
    throw new Refused("What it would do has changed since it was asked for: refuse it, and ask for it again as things stand now.");
  if (!(await stillHolds(waiting.by, right, team))) throw new Refused("Whoever asked for it doesn't hold that right any more: ask for it again.");
  if (!ask.coded) {
    const code = ask.form.get("code");
    const wrong = await checkCode(viewer.userId, typeof code === "string" ? code.replace(/\s+/g, "") : "", await authHeaders());
    if (wrong) throw new Refused(wrong);
  }
  const { modifiedCount } = await collection().updateOne(
    { _id: id, state: "waiting" },
    { $set: { state: "given", second: viewer.userId, settledAt: now, fields: null } }
  );
  if (!modifiedCount) throw new Refused("Someone settled that a moment ago.");
  settledBy.add(ask.form);
  await record(viewer, { action: "approval.given", outcome: "ok", team, target: waiting.says, trail: inTrail({ ...waiting, id }) });
  return [{ person: waiting.by, at: waiting.at.toISOString() }, mine];
}

// Whether the first person could still ask it: their account and what it may do, as they are now.
async function stillHolds(userId: string, right: Right, team: string): Promise<boolean> {
  const person = await accessOfAccount(userId, await organisations());
  return person !== null && holds(person, right, team);
}
// Whether what's agreed to in `form` runs as someone who may do `ability` on `team`: whoever asked for it. The rest of the
// ask is still yesTo's to check.
export async function askerCan(form: FormData, ability: Ability, team: string): Promise<boolean> {
  const id = form.get("approval");
  const ask = typeof id === "string" && id ? await collection().findOne({ _id: id, team, state: "waiting" }) : null;
  const person = ask && (await accessOfAccount(ask.by, await organisations()));
  return person ? can(person, ability, team) : false;
}

const asRow = ({ _id, purgeAt: _purge, of: _of, ...doc }: Stored): AskWaiting => ({ id: _id, ...doc });

// The asks that wait on `viewer`, or that they made themselves and still wait; oldest first.
export async function asksFor(viewer: Person): Promise<AskWaiting[]> {
  if (!(await organisations()).some((o) => Object.values(o.rights).some((rule) => rule.two))) return [];
  const rows = await collection()
    .find({ state: "waiting", expiresAt: { $gt: new Date() } })
    .sort({ at: 1 })
    .toArray();
  return rows.map(asRow).filter((ask) => holds(viewer, ask.right, ask.team));
}

// How an ask ended, for whoever asked for it and whoever could have answered: "expired" when its time ran out first.
export interface AskSettled extends Omit<AskWaiting, "state" | "fields"> {
  state: "given" | "refused" | "withdrawn" | "expired";
}
// Those of the last 30 days, which is as long as they're kept; the newest first.
export async function settledFor(viewer: Person): Promise<AskSettled[]> {
  if (!(await organisations()).length) return [];
  const now = new Date();
  const rows = await collection()
    .find({ $or: [{ state: { $ne: "waiting" } }, { expiresAt: { $lte: now } }], purgeAt: { $gt: now } }, { projection: { fields: 0 } })
    .sort({ at: -1 })
    .limit(500)
    .toArray();
  return rows
    .map(asRow)
    .filter((ask) => holds(viewer, ask.right, ask.team) || (ask.by === viewer.userId && can(viewer, "team:overview", ask.team)))
    .slice(0, 50)
    .map(({ state, fields: _dropped, ...ask }) => ({ ...ask, state: state === "waiting" ? "expired" : state }));
}

export async function askWaiting(viewer: Person, id: string): Promise<AskWaiting> {
  const ask = (await asksFor(viewer)).find((a) => a.id === id);
  if (!ask) throw new Refused("That was settled already, or ran out: ask for it again.");
  return ask;
}

// The ask's form again, for its action to run with the second person's code.
export function formOf(ask: AskWaiting, code: string): FormData {
  const form = new FormData();
  for (const [key, value] of ask.fields ?? []) form.append(key, value);
  form.set("approval", ask.id);
  form.set("code", code);
  return form;
}

// The forms whose own yes settled their ask. Two people may agree at once: only one of them did.
const settledBy = new WeakSet<FormData>();
// What an action says when it doesn't know whether it was done.
export const WENT_WRONG = "Something went wrong; try again.";
// Put back to waiting: the yes in `form` settled the ask, and what was asked was then refused. Not where it may have been
// done all the same: it would run twice on one person's word. Resolves to whether it waits again.
export async function reopen(ask: AskWaiting, form: FormData, error: string): Promise<boolean> {
  if (!settledBy.has(form) || error === WENT_WRONG) return false;
  const { modifiedCount } = await collection().updateOne(
    { _id: ask.id, state: "given" },
    { $set: { state: "waiting", second: null, settledAt: null, fields: ask.fields } }
  );
  return modifiedCount === 1;
}
export const settled = (form: FormData): boolean => settledBy.has(form);

// Someone else who holds the right refuses it, or the one who asked takes it back: either way it's never run.
export async function dropAsk(viewer: Person, ask: AskWaiting): Promise<void> {
  const own = ask.by === viewer.userId;
  const { modifiedCount } = await collection().updateOne(
    { _id: ask.id, state: "waiting" },
    { $set: { state: own ? "withdrawn" : "refused", second: viewer.userId, settledAt: new Date(), fields: null } }
  );
  if (!modifiedCount) throw new Refused("Someone settled that a moment ago.");
  const did = own ? "taken back" : "refused";
  await record(viewer, { action: "approval.dropped", outcome: "ok", team: ask.team, target: ask.says, detail: did, trail: `${did}: ${inTrail(ask)}` });
}
// An ask as the audit trail has it: what it's asked under, the task it's about, and its own id, the same from the first yes
// to the last word on it.
const inTrail = ({ id, right, task }: Pick<AskWaiting, "id" | "right"> & { task?: string | null | undefined }): string =>
  `${RIGHTS[right].title}${task ? `, task ${task}` : ""}, ask ${id}`;

// Who asked, and who settled it, by name, for the page.
export const askers = async (asks: readonly Pick<AskWaiting, "by" | "second">[]): Promise<Map<string, string>> =>
  new Map([...(await accountsOf(asks.flatMap((a) => (a.second ? [a.by, a.second] : [a.by]))))].map(([id, a]) => [id, a.name || a.email]));
