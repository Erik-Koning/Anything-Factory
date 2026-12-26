// The notifier. While the app runs (instrumentation.ts starts it), every NOTIFY_EVERY_SECONDS and one container at a time
// (a lease in the accounts database), it reads each team's graph and controls for what's happened since it last looked
// (events.ts), the asks that wait for a second person's yes, the asks to start a project, and the linked machines' latest reports, queues an email for each person and
// event their settings ask for (notifications.ts), sends what goes at once, and each person's daily digest once its hour
// has come. A queued email's id is the person and the event, so each goes once however often the graph is read; a team,
// or a machine, it sees for the first time has no news yet. So it's also what notices a machine that has gone quiet:
// nothing comes from a machine that's off, and this runs whether or not anyone asks for a page.
//
// It reads only what it needs: the tasks changed since it last looked (every change to a task writes its updatedAt,
// lib/tasks/model.ts withEvent), and the tasks waiting on someone only when a digest that reminds of them is due.
// Reading every team's every task each minute moved megabytes a minute from the database, more than its link allows.
import { randomUUID } from "node:crypto";
import { toReview } from "../../lib/tasks/decisions.ts";
import type { Task } from "../../lib/tasks/model.ts";
import { accessOf, can, decides, hears, holds, nearestRole, runsTeam, type Viewer, visibleMachines } from "./access.ts";
import { isAdminRole } from "./auth.ts";
import { config } from "./config.ts";
import { authDb, graphDb } from "./db.ts";
import type { AskWaiting } from "./approvals.ts";
import {
  approvalEvent,
  AUDIENCE,
  budgetEvents,
  eventsOf,
  macEvents,
  machineNews,
  type MachineMark,
  startEvent,
  stateEvent,
  type TeamEvent,
} from "./events.ts";
import { allTeams, storeFor } from "./factory.ts";
import { inbox } from "./inbox.ts";
import { downOf } from "./machine-health.ts";
import { linkedMachines } from "./machines.ts";
import { sendMail } from "./mail.ts";
import {
  allSavedPrefs,
  digestMail,
  digestMoment,
  type Mode,
  modeFor,
  nowMail,
  type Prefs,
  prefsOr,
  type StillWaiting,
  type ToReview,
  widestRole,
} from "./notifications.ts";
import { type Organisation, organisationsNow } from "./organisations.ts";
import { type Membership, memberships } from "./people.ts";
import { startsChangedSince } from "./starts.ts";

// Events are read again this far back, for a graph written late or a clock that's off; the queue's ids keep each once.
const OVERLAP_MS = 30 * 60_000;
// A container holds the lease this long past its last run; another takes over once it lapses.
const LEASE_MS = 3 * 60_000;
// An email that fails this often is given up on.
const ATTEMPTS = 5;
const KEEP_DAYS = 30;

export interface Queued extends Omit<TeamEvent, "id"> {
  _id: string;
  userId: string;
  eventId: string;
  mode: Exclude<Mode, "off">;
  createdAt: Date;
  sentAt: Date | null;
  attempts: number;
  error: string | null;
}
interface Mark {
  _id: string;
  holder?: string;
  until?: Date;
  // A team's cursor: when the notifier first saw it (nothing before is news) and how far it has read.
  from?: string;
  through?: string;
  state?: string | null;
  at?: Date;
  error?: string | null;
  // A machine's: since when it has been down, and whether that was said (events.ts machineNews).
  machine?: MachineMark;
}

export const queue = () => authDb().collection<Queued>("notification_queue");
const marks = () => authDb().collection<Mark>("notifier");
const holder = randomUUID();

export async function ensureIndexes(): Promise<void> {
  await queue().createIndex({ mode: 1, sentAt: 1, at: 1 });
  await queue().createIndex({ userId: 1, sentAt: 1 });
  await queue().createIndex({ createdAt: 1 }, { expireAfterSeconds: KEEP_DAYS * 86_400 });
}

const duplicate = (error: unknown): boolean => (error as { code?: number }).code === 11000;

// A team's tasks as the graph's own collection holds them (lib/tasks/mongo.ts), read by what's asked: those changed
// since `since` (ISO, as updatedAt is written), or those in `statuses`.
const tasksWhere = async (team: string, filter: Record<string, unknown>): Promise<Task[]> =>
  (await graphDb()
    .collection("tasks")
    .find({ team, ...filter }, { projection: { _id: 0 } })
    .toArray()) as unknown as Task[];
export const tasksChangedSince = (team: string, since: string): Promise<Task[]> => tasksWhere(team, { updatedAt: { $gte: since } });
// What can wait on the operator (lib/tasks/answer.ts waitsOnOperator): a question, or blocked work raised to them; and one
// of the team's own checks that's theirs to give (lib/tasks/your-checks.ts).
const waitingOn = (team: string): Promise<Task[]> =>
  tasksWhere(team, { $or: [{ status: { $in: ["question", "blocked"] } }, { "yourChecks.0": { $exists: true } }] });

// The lease: this container's, renewed, unless another holds one that hasn't lapsed.
async function lease(now: Date): Promise<boolean> {
  try {
    const got = await marks().findOneAndUpdate(
      { _id: "lease", $or: [{ until: { $lt: now } }, { holder }] },
      { $set: { holder, until: new Date(now.getTime() + LEASE_MS) } },
      { upsert: true, returnDocument: "after" }
    );
    return got?.holder === holder;
  } catch (error) {
    if (duplicate(error)) return false;
    throw error;
  }
}

interface Person {
  userId: string;
  email: string;
  name: string;
  admin: boolean;
}

// Everyone who signs in and isn't banned, from the accounts (Better Auth's user collection).
async function people(): Promise<Person[]> {
  const rows = await authDb()
    .collection<{ _id: unknown; email: string; name: string; role?: string; banned?: boolean }>("user")
    .find({ banned: { $ne: true } }, { projection: { email: 1, name: 1, role: 1 } })
    .toArray();
  return rows.map((r) => ({ userId: String(r._id), email: r.email, name: r.name, admin: isAdminRole(r.role) }));
}

// The person as the access rules see them, signed in fully: what they could open in the app is what they hear about.
const viewerOf = (person: Person, rows: Membership[], above: Organisation[]): Viewer => ({
  userId: person.userId,
  admin: person.admin,
  secondFactor: true,
  twoFactor: true,
  ipConfirmed: true,
  ipCheck: true,
  authenticatorDue: false,
  ...accessOf(
    person.userId,
    rows.filter((m) => m.userId === person.userId),
    above
  ),
});

export interface Run {
  skipped: boolean;
  queued: number;
  sent: number;
  digests: number;
}

export async function notifyOnce(now = new Date()): Promise<Run> {
  if (!(await lease(now))) return { skipped: true, queued: 0, sent: 0, digests: 0 };
  const settings = config();
  const [teams, everyone, rows, saved, above] = await Promise.all([allTeams(), people(), memberships(), allSavedPrefs(), organisationsNow()]);
  const titles = new Map(teams.map((t) => [t.name, t.title || t.name]));
  const viewers = new Map(everyone.map((p) => [p.userId, viewerOf(p, rows, above)]));
  // How many of each team's flagged calls nobody has reviewed yet, for the digest's reminder.
  const unreviewed = new Map<string, number>();
  let queued = 0;
  for (const team of teams) {
    const store = storeFor(team.name);
    const cursorId = `team:${team.name}`;
    const state = team.status?.state ?? null;
    const [cursor, decisions, controls] = await Promise.all([marks().findOne({ _id: cursorId }), store.decisions.all(), store.controls.all()]);
    unreviewed.set(team.name, toReview(decisions, controls).length);
    if (!cursor?.through) {
      await marks().updateOne({ _id: cursorId }, { $set: { from: now.toISOString(), through: now.toISOString(), state } }, { upsert: true });
      continue;
    }
    const since = [new Date(Date.parse(cursor.through) - OVERLAP_MS).toISOString(), cursor.from ?? ""].sort().at(-1) ?? cursor.through;
    const [tasks, requests, stakeholders] = await Promise.all([tasksChangedSince(team.name, since), store.requests.all(), store.stakeholders.all()]);
    const changed = stateEvent(team.name, titles.get(team.name) ?? team.name, team.status, cursor.state ?? null);
    const events = [
      ...eventsOf(team.name, tasks, requests, since, decisions),
      ...budgetEvents(team.name, titles.get(team.name) ?? team.name, controls, since),
      ...macEvents(team.name, titles.get(team.name) ?? team.name, controls, since, now.getTime()),
      ...(changed ? [changed] : []),
    ];
    const owners = new Map(stakeholders.map((s) => [s.id, s.userId ?? null]));
    const docs: Queued[] = [];
    for (const person of everyone) {
      const viewer = viewers.get(person.userId);
      const role = viewer ? nearestRole(viewer, team.name) : null;
      if (!viewer || !role) continue;
      const mine = saved.get(person.userId) ?? null;
      if (mine?.muted.includes(team.name)) continue;
      for (const { id, ...event } of events) {
        if (!hears(viewer, AUDIENCE[event.kind], team.name)) continue;
        // One that's for whoever asked goes to nobody else.
        if (event.to !== undefined && (!event.to || owners.get(event.to) !== person.userId)) continue;
        const mode = modeFor(mine, event.kind, role);
        if (mode === "off") continue;
        docs.push(queuedOf(person.userId, { id, ...event }, mode, now));
      }
    }
    queued += await insertNew(docs);
    await marks().updateOne({ _id: cursorId }, { $set: { through: now.toISOString(), state } });
  }
  queued += await queueApprovals(now, everyone, viewers, saved, above);
  queued += await queueStarts(now, everyone, viewers, saved);
  queued += await queueMachines(now, everyone, viewers, saved);
  const sent = await sendNow(now, everyone, titles, settings.baseURL);
  // What waits on someone, read once a run and only when a digest that reminds of it is due.
  const waiting = new Map<string, Promise<Task[]>>();
  const waitingFor = (team: string): Promise<Task[]> => {
    let tasks = waiting.get(team);
    if (!tasks) waiting.set(team, (tasks = waitingOn(team)));
    return tasks;
  };
  const digests = await sendDigests(
    now,
    everyone,
    viewers,
    saved,
    teams.map((t) => t.name),
    waitingFor,
    unreviewed,
    titles,
    settings
  );
  return { skipped: false, queued, sent, digests };
}

const queuedOf = (userId: string, { id, ...event }: TeamEvent, mode: Queued["mode"], now: Date): Queued => ({
  ...event,
  _id: `${userId}|${id}`,
  userId,
  eventId: id,
  mode,
  createdAt: now,
  sentAt: null,
  attempts: 0,
  error: null,
});

// The asks that take a second person's yes (approvals.ts), where an organisation asks for two: one that waits, for those who
// may answer it; one refused or run out, for whoever asked. As their settings say, and the first look has no news.
async function queueApprovals(
  now: Date,
  everyone: Person[],
  viewers: ReadonlyMap<string, Viewer>,
  saved: ReadonlyMap<string, Prefs>,
  above: Organisation[]
): Promise<number> {
  if (!above.length) return 0;
  const cursor = await marks().findOne({ _id: "approvals" });
  if (!cursor?.through) {
    await marks().updateOne({ _id: "approvals" }, { $set: { from: now.toISOString(), through: now.toISOString() } }, { upsert: true });
    return 0;
  }
  const since = [new Date(Date.parse(cursor.through) - OVERLAP_MS).toISOString(), cursor.from ?? ""].sort().at(-1) ?? cursor.through;
  const from = new Date(since);
  // Never its form, which may hold a sealed secret.
  const asks = await authDb()
    .collection<Omit<AskWaiting, "id"> & { _id: string }>("approvals")
    .find({ $or: [{ at: { $gte: from } }, { settledAt: { $gte: from } }, { expiresAt: { $gte: from } }] }, { projection: { fields: 0, detail: 0 } })
    .toArray();
  const names = new Map(everyone.map((p) => [p.userId, p.name || p.email]));
  const docs: Queued[] = [];
  for (const { _id, ...ask } of asks) {
    const news = approvalEvent({ id: _id, ...ask }, names.get(ask.by) ?? "Someone", since, now.getTime());
    if (!news) continue;
    for (const person of everyone) {
      const viewer = viewers.get(person.userId);
      const role = viewer ? nearestRole(viewer, ask.team) : null;
      const own = ask.by === person.userId;
      if (!viewer || !role || (news.to === "asker" ? !own : own || !holds(viewer, ask.right, ask.team))) continue;
      const mine = saved.get(person.userId) ?? null;
      const mode = modeFor(mine, "approval", role);
      if (mode !== "off" && !mine?.muted.includes(ask.team)) docs.push(queuedOf(person.userId, news.event, mode, now));
    }
  }
  const queued = await insertNew(docs);
  await marks().updateOne({ _id: "approvals" }, { $set: { through: now.toISOString() } });
  return queued;
}

// The asks to start a project that ended without a team since the last look (events.ts startEvent), for the admin who
// asked, as their settings say. The first look has no news, as a team's doesn't.
async function queueStarts(now: Date, everyone: Person[], viewers: ReadonlyMap<string, Viewer>, saved: ReadonlyMap<string, Prefs>): Promise<number> {
  const cursor = await marks().findOne({ _id: "starts" });
  if (!cursor?.through) {
    await marks().updateOne({ _id: "starts" }, { $set: { from: now.toISOString(), through: now.toISOString() } }, { upsert: true });
    return 0;
  }
  const since = [new Date(Date.parse(cursor.through) - OVERLAP_MS).toISOString(), cursor.from ?? ""].sort().at(-1) ?? cursor.through;
  const docs: Queued[] = [];
  for (const start of await startsChangedSince(since, now.getTime())) {
    const event = startEvent(start.team, start, since);
    if (!event?.to) continue;
    const owners = new Map((await storeFor(start.team).stakeholders.all()).map((s) => [s.id, s.userId ?? null]));
    for (const person of everyone) {
      const viewer = viewers.get(person.userId);
      if (!viewer || !can(viewer, AUDIENCE.start, start.team) || owners.get(event.to) !== person.userId) continue;
      const mode = modeFor(saved.get(person.userId) ?? null, "start", widestRole(viewer));
      if (mode !== "off") docs.push(queuedOf(person.userId, event, mode, now));
    }
  }
  const queued = await insertNew(docs);
  await marks().updateOne({ _id: "starts" }, { $set: { through: now.toISOString() } });
  return queued;
}

// The linked machines that stopped looking after the teams they run, and those back since (events.ts machineNews,
// machine-health.ts downOf): for those who see each on the Machines page, its own person and admins, as their settings
// say. A machine speaks only for the teams its person runs (access.ts runsTeam), and one whose person is gone, for none.
async function queueMachines(now: Date, everyone: Person[], viewers: ReadonlyMap<string, Viewer>, saved: ReadonlyMap<string, Prefs>): Promise<number> {
  const [machines, kept] = await Promise.all([
    linkedMachines({}, now),
    marks()
      .find({ _id: { $regex: "^machine:" } })
      .toArray(),
  ]);
  const before = new Map(kept.map((mark) => [mark._id, mark.machine ?? null]));
  const docs: Queued[] = [];
  const marked: { _id: string; machine: MachineMark }[] = [];
  for (const machine of machines) {
    const owner = viewers.get(machine.userId);
    const mac = { ...machine, teams: machine.teams.filter((team) => runsTeam(owner, team.name)) };
    const last = before.get(`machine:${machine.id}`) ?? null;
    const { event, after } = machineNews(mac, downOf(mac, now.getTime()), last, now.getTime());
    if (JSON.stringify(after) !== JSON.stringify(last)) marked.push({ _id: `machine:${machine.id}`, machine: after });
    if (!event) continue;
    for (const person of everyone) {
      const viewer = viewers.get(person.userId);
      if (!viewer || !visibleMachines(viewer, [machine]).length) continue;
      const mode = modeFor(saved.get(person.userId) ?? null, "machine", widestRole(viewer));
      if (mode !== "off") docs.push(queuedOf(person.userId, event, mode, now));
    }
  }
  // Queued first, then marked as said: an email that wasn't queued is news again next time.
  const queued = await insertNew(docs);
  for (const { _id, machine } of marked) await marks().updateOne({ _id }, { $set: { machine } }, { upsert: true });
  // A machine no longer linked has nothing more to say.
  await marks().deleteMany({ _id: { $regex: "^machine:", $nin: machines.map((machine) => `machine:${machine.id}`) } });
  return queued;
}

// Queues what isn't queued yet; resolves to how many were new.
async function insertNew(docs: Queued[]): Promise<number> {
  if (!docs.length) return 0;
  try {
    return (await queue().insertMany(docs, { ordered: false })).insertedCount;
  } catch (error) {
    const result = error as { code?: number; insertedCount?: number; writeErrors?: { code?: number }[] };
    const errors = Array.isArray(result.writeErrors) ? result.writeErrors : [];
    if (duplicate(error) || (errors.length && errors.every((e) => e.code === 11000))) return result.insertedCount ?? 0;
    throw error;
  }
}

const eventOf = (q: Queued): TeamEvent => ({
  id: q.eventId,
  kind: q.kind,
  team: q.team,
  at: q.at,
  title: q.title,
  detail: q.detail,
  path: q.path,
  ...(q.machine ? { machine: q.machine } : {}),
});

// What goes at once: one email per person, with everything new for them since the last run.
async function sendNow(now: Date, everyone: Person[], titles: ReadonlyMap<string, string>, base: string): Promise<number> {
  const due = await queue()
    .find({ mode: "now", sentAt: null, attempts: { $lt: ATTEMPTS } })
    .sort({ at: 1 })
    .limit(1000)
    .toArray();
  const byPerson = new Map(everyone.map((p) => [p.userId, p]));
  const groups = new Map<string, Queued[]>();
  for (const q of due) groups.set(q.userId, [...(groups.get(q.userId) ?? []), q]);
  let sent = 0;
  for (const [userId, items] of groups) {
    const ids = items.map((q) => q._id);
    const person = byPerson.get(userId);
    if (!person) {
      await queue().updateMany({ _id: { $in: ids } }, { $set: { sentAt: now, error: "nobody to send it to: the account is gone or banned" } });
      continue;
    }
    try {
      await sendMail({ to: person.email, ...nowMail(items.map(eventOf), titles, base) });
      await queue().updateMany({ _id: { $in: ids } }, { $set: { sentAt: now, error: null } });
      sent++;
    } catch (error) {
      await queue().updateMany({ _id: { $in: ids } }, { $inc: { attempts: 1 }, $set: { error: (error as Error).message.slice(0, 300) } });
      console.error(`[notify] couldn't email ${userId}: ${(error as Error).message}`);
    }
  }
  return sent;
}

// Each person's daily digest, once its hour has come in their time zone: what queued for it, and (when they asked)
// what still waits on them. Nothing to say, no email; a failed send waits for tomorrow's, with the same items.
async function sendDigests(
  now: Date,
  everyone: Person[],
  viewers: ReadonlyMap<string, Viewer>,
  saved: ReadonlyMap<string, Prefs>,
  teams: readonly string[],
  waitingFor: (team: string) => Promise<Task[]>,
  unreviewed: ReadonlyMap<string, number>,
  titles: ReadonlyMap<string, string>,
  settings: { baseURL: string; notifyTimeZone: string }
): Promise<number> {
  let sent = 0;
  for (const person of everyone) {
    const viewer = viewers.get(person.userId);
    if (!viewer) continue;
    const prefs = prefsOr(saved.get(person.userId) ?? null, person.userId, widestRole(viewer), settings.notifyTimeZone);
    const moment = digestMoment(now, prefs.timeZone, prefs.digestHour);
    if (now < moment) continue;
    const markId = `digest:${person.userId}`;
    const mark = await marks().findOne({ _id: markId });
    if (mark?.at && mark.at >= moment) continue;
    const items = await queue()
      .find({ userId: person.userId, mode: "digest", sentAt: null, attempts: { $lt: ATTEMPTS } })
      .sort({ at: 1 })
      .toArray();
    const waiting: StillWaiting[] = prefs.reminder
      ? (
          await Promise.all(
            teams
              .filter((team) => decides(viewer, team) && !prefs.muted.includes(team))
              .map(async (team) => {
                const box = inbox(await waitingFor(team), { now: now.getTime() });
                return {
                  team,
                  items: [
                    ...[...box.questions, ...box.blocked].map((w) => ({ id: w.task.id, title: w.task.title, status: w.task.status, since: w.since })),
                    ...box.checks.map(({ task, check }) => ({ id: task.id, title: `${check.title}: ${task.title}`, status: "check", since: check.at })),
                  ],
                };
              })
          )
        ).filter((w) => w.items.length)
      : [];
    // And the calls the team made for them that they haven't reviewed, on the teams where they review.
    const reviews: ToReview[] = prefs.reminder
      ? [...unreviewed]
          .filter(([team, count]) => count > 0 && decides(viewer, team) && !prefs.muted.includes(team))
          .map(([team, count]) => ({ team, count }))
      : [];
    if (items.length || waiting.length || reviews.length) {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: prefs.timeZone, weekday: "long", month: "long", day: "numeric" }).format(now);
      const ids = items.map((q) => q._id);
      try {
        await sendMail({ to: person.email, ...digestMail(items.map(eventOf), waiting, titles, settings.baseURL, day, reviews) });
        if (ids.length) await queue().updateMany({ _id: { $in: ids } }, { $set: { sentAt: now, error: null } });
        sent++;
      } catch (error) {
        if (ids.length)
          await queue().updateMany({ _id: { $in: ids } }, { $inc: { attempts: 1 }, $set: { error: (error as Error).message.slice(0, 300) } });
        console.error(`[notify] couldn't send ${person.userId} their digest: ${(error as Error).message}`);
      }
    }
    await marks().updateOne({ _id: markId }, { $set: { at: now } }, { upsert: true });
  }
  return sent;
}

// When a person was last emailed, and how many emails wait (for the settings page).
export async function deliveryOf(userId: string): Promise<{ lastSent: Date | null; waiting: number; failing: string | null }> {
  const [last, waiting, failing] = await Promise.all([
    queue()
      .find({ userId, sentAt: { $ne: null } })
      .sort({ sentAt: -1 })
      .limit(1)
      .next(),
    queue().countDocuments({ userId, sentAt: null, attempts: { $lt: ATTEMPTS } }),
    queue().findOne({ userId, sentAt: null, error: { $ne: null } }),
  ]);
  return { lastSent: last?.sentAt ?? null, waiting, failing: failing?.error ?? null };
}

// Started once per server (instrumentation.ts): a run every NOTIFY_EVERY_SECONDS, never two at once.
const runner = globalThis as typeof globalThis & { a6gNotifier?: ReturnType<typeof setInterval> };
export function startNotifier(): void {
  if (runner.a6gNotifier) return;
  let every: number;
  try {
    every = config().notifyEverySeconds;
  } catch (error) {
    console.error(`[notify] not started: ${(error as Error).message}`);
    return;
  }
  if (!every) return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const done = await notifyOnce();
      if (done.sent || done.digests)
        console.info(`[notify] sent ${done.sent} email${done.sent === 1 ? "" : "s"} and ${done.digests} digest${done.digests === 1 ? "" : "s"}`);
    } catch (error) {
      console.error(`[notify] ${(error as Error).message}`);
    } finally {
      running = false;
    }
  };
  runner.a6gNotifier = setInterval(run, every * 1000);
  runner.a6gNotifier.unref?.();
  setTimeout(run, Math.min(every, 5) * 1000).unref?.();
}
