// The watchdog: one launchd job (ca.a6g.watchdog) that looks after every registered team every 5 minutes, and applies
// the operator's new pauses, resumes and budgets every minute between (lib/holds.ts). It uses no model. macOS doesn't let launchd jobs read ~/Documents, so it runs the installed copy in ~/.a6g and never
// touches a checkout (A6G_LAUNCHD tells it it's that job). It reads T3 Code (its CLI and database), Docker, each
// team's health URLs and its run folder, and sends anything that needs a checkout to the team's planner as a
// message. What needs the operator also goes through every channel they've connected (a6g connect,
// lib/channels.ts), and their replies go to the planner. Run from a terminal (a6g watchdog run, a6g start) it also
// clears finished worktrees. A run of every team ends by taking the web app's asks to start a project, if this machine
// starts them (a6g connect app --projects, lib/orders.ts), reporting this machine, its teams and how it is to the web
// app, if it's linked (a6g connect app, lib/fleet.ts, lib/machine-health.ts), and pinging the heartbeat, if one is
// connected (lib/heartbeat.ts). While T3 Code doesn't answer, a run goes no further than the report, which says so.
//
// Per team, in its run folder: watchdog.log, planner-thread, heartbeat/, outbox/, replies/, paused, hold.json,
// budget.json, controls-applied, complete, subscription.json (lib/steer.ts).
//
//   a6g watchdog install | remove | run [<team>]
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { answerCheckInByReply, relayAnswers } from "../answers.ts";
import { applyActions, interruptOnWorker, interruptTasks } from "../actions.ts";
import { leaves, stopLeaving } from "../leaving.ts";
import { applyMacAsks, takeMacAsks } from "../macs.ts";
import { applySecrets } from "../secret-set.ts";
import { macAskWords } from "../tasks/mac.ts";
import { machineSealKey } from "../seal-key.ts";
import { loadTeam } from "../config.ts";
import { applyReviews } from "../reviews.ts";
import { appSettings, cleaned, forgetLink, hasAppLink, readAppLink, sendReport, signedOnly } from "../app.ts";
import { type Channel, channels, failingSend, outboxMessage, recordSend, type Replies, type Reply } from "../channels.ts";
import { keepRules, rulesStale, tellRefused } from "../control-trust.ts";
import { firstLook, forgetTrusted, keepTrusted } from "../signed-asks.ts";
import { type Contact, contactInForce, DEFAULT_CONTACT, type MessageKind, messageKind, nextAllowed, recordSent, registeredContact } from "../contact.ts";
import { answers as dockerAnswers, DOCKER_APPS, startEngine } from "../docker.ts";
import { HEARTBEAT_FILE, heartbeatSettings, hostOf, ping } from "../heartbeat.ts";
import { doctorDue, machineHealth, noteT3, startDoctor } from "../machine-health.ts";
import { machineFacts, needsOf } from "../readiness.ts";
import { sweepTeamEnvs } from "../branch-env.ts";
import { budgetCheck, budgetedGroups, capsFor, capsNow, spentOut } from "../budget.ts";
import { findLoops, HELD, lastStep, loopLimitsOf, stopWords, type TaskLoop, teamStopWords, type TeamLoop } from "../loops.ts";
import {
  applyControls,
  clearNotes,
  holdNote,
  keepAgreement,
  keepReset,
  markApplied,
  pendingNotes,
  progressHold,
  queueNote,
  readHold,
  readLimits,
  writeLimits,
} from "../holds.ts";
import { PLANNER_TAG } from "../labels.ts";
import { keptOrganisation } from "../organisation.ts";
import { inForce } from "../layers.ts";
import { chatChannels } from "../connect/chat.ts";
import { kickConnections } from "../connect/run.ts";
import { type DispatchState, dispatchTrouble, kick, readDispatchState, requeue } from "../dispatcher.ts";
import { RELEASE } from "../release/faults.ts";
import { mindReleases } from "../release/promote.ts";
import { releases } from "../release/record.ts";
import { mindRehearsals, rehearsing } from "../release/rehearse.ts";
import { releasesOf } from "../release/standing.ts";
import { laneRefusal } from "../lanes.ts";
import { machineBusy } from "../load.ts";
import { mapView, noteMapVersion } from "../maps.ts";
import type { MapView } from "../tasks/map.ts";
import { machineProjects, projectsSetting, takeOrders, underHome } from "../orders.ts";
import { driver } from "../tasks/mongo.ts";
import { readUri, uriTrouble } from "../tasks/mongoUri.ts";
import { acquireSlot } from "../lock.ts";
import { A6G_HOME, entryOf, PACKAGE, readRegistry, type RegistryEntry, teamsDir } from "../paths.ts";
import { platform } from "../platform/index.ts";
import { operatorOnly } from "../session.ts";
import { type MachineNeed, type MachineReport, type MachineSubscription, type MachineTeam, ONLINE_MIN, REPORT_LIMITS } from "../fleet.ts";
import { plain } from "../untrusted.ts";
import { isThisMachine, machineId, machineName } from "../machine.ts";
import {
  type Control,
  describeHold,
  endsAtReset,
  holdOf,
  limitsOf,
  offSite,
  pauseControl,
  RESET,
  resumeControl,
  retiredOf,
  settledControl,
  warningControl,
} from "../tasks/controls.ts";
import { claimedUnnamed, FOUNDATION, journeyDue, nowIso, OPERATOR, type Task, waitsOnlyOnOperator, withEvent } from "../tasks/model.ts";
import { blendedWeek, byLogin, dayOf, describeSpend, type Spend, spendOf, weekOf } from "../tasks/spend.ts";
import { noteOutages, outageNews, outageOf, plannerTurns, talksSince } from "../outages.ts";
import {
  applySubscriptionControls,
  limitsHere,
  modelNow,
  readSteering,
  resetFor,
  spentHere,
  steer,
  steeringNote,
  subscriptionsView,
  waitRefusal,
} from "../steer.ts";
import {
  type SubscriptionAlert,
  accounts,
  describeWait,
  loginDirs,
  modelNotices,
  nearLimit,
  noteLimitHits,
  observeSubscriptions,
  paidByUse,
  subscriptionLimits,
  subscriptionsHere,
  subscriptionsReport,
  subscriptionState,
  weekFor,
} from "../subscriptions.ts";
import { collectUsage, toPublish, transcriptDirsByAccount } from "../usage.ts";
import { expireClaims } from "../tasks/ops.ts";
import { openStore, type Store, update } from "../tasks/store.ts";
import type { TeamState } from "../tasks/teams.ts";
import { countsNow, quietNow, waitingNow } from "../members.ts";
import { stuckNow } from "../stuck.ts";
import * as t3 from "../t3.ts";
import { actingAs, noteStart, tendTeamTrail } from "../trail.ts";
import { answers, die, hash, localTime, QUIET, readJson, which, writeFileAtomic, writeJson } from "../util.ts";
import { ideasHeld } from "../release.ts";
import { settleTeamWaits } from "../waits.ts";
import { leased, mayLead } from "../lead.ts";
import { releasedSince, releaseNow } from "../release-elsewhere.ts";
import { sayOnTeam } from "../on-team.ts";
import { keepLead, ownOf } from "../takeover.ts";
import { mindBackups } from "./backup.ts";

const LABEL = "ca.a6g.watchdog";
const GLOBAL_LOG = join(A6G_HOME, "watchdog.log");
// When the last full run started; the minute-by-minute runs between full ones apply controls only.
const FULL_RUN = join(A6G_HOME, ".stamp-full-run");
const FULL_EVERY_MIN = 4.5;
// How long a health address that didn't answer at once is given on its second ask (the first can take ~20 s).
const HEALTH_PATIENCE_MS = 45_000;
// How far back the team's sessions are read for how their turns ended (lib/outages.ts): past an hourly tick.
const TALKS_MIN = 90;
// Since when the operator has known that the planner's turns fail.
const PLANNER_FAILING = ".planner-failing";
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

const { notify } = platform;
const minutesSince = (path: string): number => (existsSync(path) ? (Date.now() - statSync(path).mtimeMs) / 60_000 : Number.POSITIVE_INFINITY);

// An alert through each connected channel too: the same one at most every 6 hours per channel (stamped in dir), so a
// night of waiting is a message and a reminder, not one an hour. A failed send is tried again with the next alert.
// Sent for a team, the operator can answer it. Returns what to log.
const RESEND_ALERT_MIN = 360;

// One send through a channel, recorded (lib/channels.ts) so the planner is told a channel works only while it does.
// A channel that throws counts as one that failed.
async function sendThrough(channel: Channel, subject: string, text: string, team?: string, id?: string): Promise<string | null> {
  let problem: string | null;
  try {
    problem = await channel.send(subject, text, team, id);
  } catch (error) {
    problem = (error as Error).message;
  }
  recordSend(channel.name, problem);
  return problem;
}

export async function alertChannels(reach: Channel[], dir: string, kind: string, subject: string, text: string, team?: string): Promise<string[]> {
  const said: string[] = [];
  for (const channel of reach) {
    const mark = join(dir, `.stamp-${channel.name}-${kind}`);
    if (minutesSince(mark) < RESEND_ALERT_MIN) continue;
    const problem = await sendThrough(channel, subject, `${text}\n\nSent by the Anything Factory watchdog on ${hostname()}.\n`, team);
    if (problem) said.push(`couldn't send the ${kind} alert by ${channel.name}: ${problem}`);
    else {
      writeFileSync(mark, "");
      said.push(`sent the ${kind} alert by ${channel.name}`);
    }
  }
  return said;
}

// Drafts in the planner's outbox: a notification on this Mac, and the message through each connected channel, once a
// draft has been left alone for a minute (so one written in steps goes whole). The team's contact setting says when
// (lib/contact.ts): in digest mode, ordinary drafts wait for the window and go as one message; "Urgent:" goes at once,
// one per window (another waits with the rest); "Done" always goes. A draft is released when it's due, which the Mac
// notification marks (with how it went), and only a release's first delivery counts against the window: a channel
// that failed sends it on its next run. One written before a channel was connected isn't sent by it; a failed send
// is tried again on later runs, for a day past its window, under an id that keeps a retry from arriving twice.
// The longest window a draft was held under, in minutes (a marker beside it, written while it waits); 0 for none.
const waitedUnder = (path: string): number => {
  try {
    return Number(readFileSync(`${path}.waited`, "utf8")) || 0;
  } catch {
    return 0;
  }
};

export async function sendOutbox(
  reach: Channel[],
  outbox: string,
  title: string,
  team: string,
  log: (text: string) => void,
  contact: Contact = DEFAULT_CONTACT,
  notifyMac: (text: string) => void = () => {}
): Promise<void> {
  const run = dirname(outbox);
  const now = Date.now();
  const digest = contact.mode === "digest" && contact.everyMin > 0;
  const open = (kind: MessageKind): boolean => nextAllowed(contact, run, kind, now) <= now;
  // A channel still owes this draft a send.
  const owes = (channel: Channel, path: string): boolean =>
    !existsSync(`${path}.sent-${channel.name}`) && statSync(path).mtimeMs >= Date.parse(channel.connectedAt);
  // The first urgent draft takes the window's one urgent message; any other goes with the ordinary ones.
  let urgentFree = open("urgent");
  const due: { draft: string; path: string; subject: string; text: string; as: MessageKind; delivered: boolean }[] = [];
  const unnotified: typeof due = [];
  for (const draft of readdirSync(outbox)
    .filter((f) => f.endsWith(".md"))
    .sort()) {
    const path = join(outbox, draft);
    const age = minutesSince(path);
    // Tried for a day past its window: the one in force, or a longer one it waited under before the operator
    // shortened it (the working agreement changes it while drafts wait), so a held draft goes rather than lapses.
    const window = digest ? contact.everyMin : 0;
    if (age < 1 || age > 1440 + Math.max(window, waitedUnder(path))) continue;
    const released = existsSync(`${path}.notified`);
    if (released && !reach.some((channel) => owes(channel, path))) continue;
    const { subject, text } = outboxMessage(title, draft, readFileSync(path, "utf8"));
    const kind = messageKind(subject);
    // Released: as it went (a marker from before this setting is empty, so its own kind). Otherwise, if it's due now.
    const marked = released ? readFileSync(`${path}.notified`, "utf8").trim() : "";
    const as: MessageKind | null = released
      ? marked === "done" || marked === "urgent" || marked === "normal"
        ? marked
        : kind
      : kind === "done"
        ? "done"
        : kind === "urgent" && urgentFree
          ? "urgent"
          : open("normal")
            ? "normal"
            : null;
    if (!as) {
      if (window > waitedUnder(path)) writeFileSync(`${path}.waited`, String(window));
      continue;
    }
    if (!released && as === "urgent") urgentFree = false;
    const item = { draft, path, subject, text, as, delivered: reach.some((channel) => existsSync(`${path}.sent-${channel.name}`)) };
    due.push(item);
    if (!released) unnotified.push(item);
  }

  // On this Mac, once for what's newly due: the only delivery when no channel is connected.
  if (unnotified.length) {
    notifyMac(
      unnotified.length === 1
        ? `The team has a message for you: ${basename(unnotified[0]?.draft ?? "", ".md")}. It's in ${outbox}.`
        : `The team has ${unnotified.length} messages for you. They're in ${outbox}.`
    );
    for (const { path, draft, as } of unnotified) {
      writeFileSync(`${path}.notified`, as);
      log(`notified about ${draft}`);
    }
  }

  const went = new Set<MessageKind>(reach.length ? [] : unnotified.map(({ as }) => as));
  for (const channel of reach) {
    const pending = due.filter(({ path }) => owes(channel, path));
    const together = digest ? pending.filter(({ as }) => as === "normal") : [];
    const sends = pending.filter((item) => !together.includes(item)).map((item) => [item]);
    if (together.length) sends.push(together);
    for (const items of sends) {
      const [first] = items;
      if (!first) continue;
      const one = items.length === 1;
      const subject = one
        ? first.subject
        : `${PLANNER_TAG} [${title}] ${items.length} messages: ${items.map((item) => strip(item.subject, title)).join("; ")}`;
      const text = one ? first.text : items.map((item, i) => `${i + 1}. ${strip(item.subject, title)}\n\n${item.text.trim()}`).join("\n\n---\n\n") + "\n";
      const names = items.map(({ draft }) => draft).join(", ");
      const problem = await sendThrough(
        channel,
        subject,
        text,
        team,
        one ? `${team}/${first.draft}` : `${team}/digest/${items.map(({ draft }) => draft).join("+")}`
      );
      if (problem) log(`couldn't send ${names} by ${channel.name}: ${problem}`);
      else {
        for (const { path } of items) writeFileSync(`${path}.sent-${channel.name}`, "");
        for (const { as, delivered } of items) if (!delivered) went.add(as);
        log(`sent ${names} by ${channel.name}`);
      }
    }
  }
  for (const kind of went) recordSent(run, kind);
}

// A subject without the labels the planner's messages carry.
const strip = (subject: string, title: string): string => subject.replace(PLANNER_TAG, "").replace(`[${title}]`, "").trim();

// A Mac notification, at most hourly, for each connected channel whose last send failed: otherwise the operator
// learns only from a log that the factory can't reach them.
function warnFailing(reach: Channel[], glog: (text: string) => void): void {
  for (const channel of reach) {
    const problem = failingSend(channel.name);
    const mark = join(A6G_HOME, `.stamp-failing-${channel.name}`);
    if (!problem || minutesSince(mark) < 60) continue;
    writeFileSync(mark, "");
    notify("Anything Factory", `Can't reach you by ${channel.name}: ${problem}. a6g connect ${channel.name} --test checks it.`);
    glog(`${channel.name} is failing: ${problem}`);
  }
}

// The operator's replies from the channels that take them, and those it read and passed over, which go into seen so
// they aren't read again.
async function readReplies(reach: Channel[], seen: Set<string>, glog: (text: string) => void): Promise<Reply[]> {
  const replies: Reply[] = [];
  for (const channel of reach) {
    if (!channel.replies) continue;
    let got: Replies;
    try {
      got = await channel.replies(seen);
    } catch (error) {
      got = { replies: [], ignored: [], problem: (error as Error).message };
    }
    const mark = join(A6G_HOME, `.stamp-replies-${channel.name}`);
    if (got.problem && minutesSince(mark) >= 60) {
      writeFileSync(mark, "");
      glog(`couldn't read the ${channel.name} replies: ${got.problem}`);
    }
    for (const { id, why } of got.ignored) {
      seen.add(id);
      glog(`passed over ${why}`);
    }
    replies.push(...got.replies);
  }
  const registered = (team: string): boolean => {
    try {
      return Boolean(readRegistry(team));
    } catch {
      return true; // a registry entry that doesn't read is the team loop's problem; the reply waits
    }
  };
  for (const reply of replies.filter((r) => !registered(r.team))) {
    seen.add(reply.id);
    glog(`passed over a ${reply.via} reply for ${reply.team}, which isn't a registered team`);
  }
  return replies.filter((reply) => !seen.has(reply.id));
}

// Each reply to the team's planner (tell sends a message to its thread), once: the marker in replies/ is written under
// the team's lock, so an overlapping run doesn't pass it on twice.
export function passReplies(
  replies: Reply[],
  run: string,
  tell: (text: string) => boolean,
  seen: Set<string>,
  log: (text: string) => void,
  // Replies recorded as the operator's answer on the design check-in already (lib/answers.ts), with its task.
  answered: ReadonlyMap<string, string> = new Map()
): void {
  for (const reply of replies) {
    const marker = join(run, "replies", reply.id);
    if (!existsSync(marker)) {
      const checkIn = answered.get(reply.id);
      const then = checkIn
        ? `The watchdog checked it came from them, and recorded it as their answer on the design check-in (#${checkIn}): don't note it again. Act on it as your rules say.`
        : "The watchdog checked it came from them. Record the answer on the question's ticket and act on it.";
      const text = `The operator answered by ${reply.via}, to "${reply.subject}":\n\n${reply.text}\n\n${then}`;
      if (!tell(text)) {
        log(`couldn't pass the operator's ${reply.via} reply to the planner; trying again next run`);
        continue;
      }
      mkdirSync(join(run, "replies"), { recursive: true });
      writeFileSync(marker, "");
      log(`passed the operator's ${reply.via} reply to "${reply.subject}" to the planner`);
    }
    seen.add(reply.id);
  }
}

export { answers };

// What keeps roles off their family's newest model (lib/subscriptions.ts modelNotices), each said once: those new at a
// reading go in one message, on this Mac and through each connected channel, and a6g doctor keeps listing them until
// they're put right. Resolves to what to log.
// What the operator should know of a subscription, once, here and through each channel: that it's signed out, or its
// sign-in ends within the week, since its teams stop until it's signed in again; that its usage couldn't be read for an
// hour; and that it's read again.
const SUBSCRIPTION_NEWS: Record<SubscriptionAlert["about"], { subject: string; many: (n: number) => string }> = {
  signin: { subject: "A subscription needs signing in", many: (n) => `${n} subscriptions need signing in: a6g subscriptions lists them` },
  unread: { subject: "A subscription's usage can't be read", many: (n) => `The usage of ${n} subscriptions can't be read: a6g subscriptions says why` },
  read: { subject: "A subscription's usage is read again", many: (n) => `The usage of ${n} subscriptions is read again` },
};
async function tellOfSubscriptions(reach: Channel[], every: SubscriptionAlert[], about: SubscriptionAlert["about"]): Promise<string[]> {
  const alerts = every.filter((alert) => alert.about === about);
  const mark = (key: string) => join(A6G_HOME, `.stamp-signin-${hash(key)}`);
  const fresh = alerts.filter((alert) => !existsSync(mark(alert.key)));
  if (!fresh.length) return [];
  const text = fresh.map((alert) => `${alert.text.charAt(0).toUpperCase()}${alert.text.slice(1)}.`).join("\n\n");
  notify("Anything Factory", fresh.length === 1 ? text : SUBSCRIPTION_NEWS[about].many(fresh.length));
  const said = await alertChannels(
    reach,
    A6G_HOME,
    `${about}-${hash(...fresh.map((alert) => alert.key))}`,
    `[Anything Factory] ${SUBSCRIPTION_NEWS[about].subject}`,
    text
  );
  for (const alert of fresh) writeFileSync(mark(alert.key), "");
  return said;
}

async function tellModelNotices(reach: Channel[]): Promise<string[]> {
  const mark = (key: string) => join(A6G_HOME, `.stamp-model-${hash(key)}`);
  const fresh = modelNotices().filter((notice) => !existsSync(mark(notice.key)));
  if (!fresh.length) return [];
  const text = fresh.map((notice) => `${notice.text}.`).join("\n\n");
  notify("Anything Factory", fresh.length === 1 ? text : `${fresh.length} things keep roles off the newest models: a6g doctor lists them`);
  const kind = `models-${hash(...fresh.map((notice) => notice.key))}`;
  const said = await alertChannels(reach, A6G_HOME, kind, "[Anything Factory] Your teams aren't on the newest models", text);
  for (const notice of fresh) writeFileSync(mark(notice.key), "");
  return [...fresh.map((notice) => notice.text), ...said];
}

// The team's lock in its run folder (which launchd can read): one watcher at a time, up to a minute's wait. The same
// slot as lib/lock.ts's, so a dead holder's lock is taken over safely, and a holder releases only its own.
const acquireRun = (run: string): Promise<(() => void) | null> => acquireSlot([join(run, ".watch.lock")], { waitMin: 1, holder: "watchdog" });

// A planner busy with a turn (lib/t3.ts).
export const BUSY = t3.BUSY;

// Whether T3 Code answers, restarting it when it hasn't for two checks a minute or more apart: one slow answer
// isn't a crash, and a restart interrupts every member of every team.
async function t3Answers(glog: (text: string) => void, reach: Channel[]): Promise<boolean> {
  const unanswered = join(A6G_HOME, ".stamp-t3-unanswered");
  if (await t3.serverUp()) {
    rmSync(unanswered, { force: true });
    noteT3(true);
    return true;
  }
  // Since when it hasn't, for the web app (lib/machine-health.ts): no team on this machine runs meanwhile.
  noteT3(false);
  const since = minutesSince(unanswered);
  if (since < 1) return false;
  if (since > 15) {
    writeFileSync(unanswered, "");
    glog("T3 Code isn't answering; the watchdog restarts it if it still isn't at its next check");
    return false;
  }
  glog(`T3 Code hasn't answered for ${Math.round(since)} min; restarting its service`);
  t3.restartService();
  for (let waited = 0; waited < 30_000; waited += 2000) {
    await new Promise((done) => setTimeout(done, 2000));
    if (await t3.serverUp()) {
      rmSync(unanswered, { force: true });
      noteT3(true);
      return true;
    }
  }
  const mark = join(A6G_HOME, ".stamp-t3-down");
  if (minutesSince(mark) >= 60) {
    writeFileSync(mark, "");
    const text = `T3 Code won't start, so every team is stopped. See ${GLOBAL_LOG}.`;
    notify("Anything Factory", text);
    for (const said of await alertChannels(reach, A6G_HOME, "t3-down", "[Anything Factory] T3 Code won't start", text)) glog(said);
  }
  return false;
}

// Watches every team, or only one. `before` runs for that team inside its lock, ahead of the watch; a sentence it
// returns stops it there. Resolves to why the watch didn't happen, or null.
export async function watchOnce(only?: string, before?: (entry: RegistryEntry) => string | null): Promise<string | null> {
  mkdirSync(A6G_HOME, { recursive: true });
  const glog = (text: string) => appendFileSync(GLOBAL_LOG, `${stamp()} ${text}\n`);
  // Nothing about the channels stops the watchdog's own work: a bad settings file means no channels this run.
  let reach: Channel[] = [];
  try {
    reach = channels();
  } catch (error) {
    glog(`couldn't read how the operator is connected: ${(error as Error).message}`);
  }
  if (!(await t3Answers(glog, reach))) {
    // The web app hears of it all the same: a machine that went quiet would say nothing of why.
    if (!only) await reportThisMachine(glog);
    return "T3 Code isn't answering (see ~/.a6g/watchdog.log)";
  }
  // The subscriptions' usage, every quarter hour, or every five minutes while one is near a limit (lib/subscriptions.ts):
  // what a budget in shares of one is measured by, and what keeps each team's roles on an open one (lib/steer.ts).
  const subscriptionsRead = join(A6G_HOME, ".stamp-subscriptions");
  let near = false;
  try {
    near = nearLimit(
      subscriptionState(),
      subscriptionLimits(),
      accounts().map((a) => a.name)
    );
  } catch {}
  if (!only && minutesSince(subscriptionsRead) >= (near ? 5 : 15)) {
    writeFileSync(subscriptionsRead, "");
    try {
      const alerts: SubscriptionAlert[] = [];
      for (const line of observeSubscriptions(new Date(), alerts)) glog(line);
      for (const about of ["signin", "unread", "read"] as const) for (const line of await tellOfSubscriptions(reach, alerts, about)) glog(line);
    } catch (error) {
      glog(`couldn't read the subscriptions' usage: ${(error as Error).message.split("\n")[0]}`);
    }
    try {
      for (const line of await tellModelNotices(reach)) glog(line);
    } catch (error) {
      glog(`couldn't compare the roles' models with those in use: ${(error as Error).message.split("\n")[0]}`);
    }
  }
  // Ids of replies already passed on or passed over; only those Resend still lists matter, so the newest few hundred.
  const seenFile = join(A6G_HOME, "replies-seen.json");
  let seen = new Set<string>();
  try {
    seen = new Set(readJson<string[]>(seenFile, []));
  } catch {}
  const replies = await readReplies(reach, seen, glog);
  const names = only
    ? [only]
    : existsSync(teamsDir)
      ? readdirSync(teamsDir)
          .filter((f) => f.endsWith(".json"))
          .map((f) => f.replace(/\.json$/, ""))
      : [];
  let skipped: string | null = null;
  // The teams at once: one whose checks wait (a health address that's slow to answer, a store that times out, on a
  // loaded machine) doesn't hold up the others' ticks and controls. What they share is changed only in synchronous
  // steps (lib/steer.ts, the replies' seen set), which never interleave.
  await Promise.all(
    names.map(async (name) => {
      const entry = readRegistry(name);
      if (!entry) return;
      // One watcher per team at a time: launchd's run and a6g start can overlap, and both would start a planner.
      mkdirSync(entry.run, { recursive: true });
      const release = await acquireRun(entry.run);
      if (!release) {
        glog(`${name}: another watchdog run is busy with it; skipped`);
        skipped = "another watchdog run is busy with the team; try again in a minute";
        return;
      }
      try {
        skipped = before?.(entry) ?? null;
        if (!skipped)
          await watchTeam(
            entry,
            reach,
            replies.filter((reply) => reply.team === name),
            seen
          );
      } catch (error) {
        glog(`watching ${name} failed: ${(error as Error).message}`);
      } finally {
        release();
      }
    })
  );
  if (reach.some((channel) => channel.replies)) writeJson(seenFile, [...seen].slice(-500));
  warnFailing(reach, glog);
  if (!only) {
    await takeProjectAsks(reach, glog);
    await reportThisMachine(glog);
    await beat(glog);
  }
  return skipped;
}

// The web app's asks to start a project on this machine (lib/orders.ts), once its operator said it takes them (a6g
// connect app --projects): one picked up is started in a process of its own, and the operator hears of it through
// this machine's own channels, with how to stop it. Every run looks, the minute-by-minute ones too, one at a time (two
// runs that overlap would pick the same ask up twice). A failure to read them is logged at most hourly.
async function takeProjectAsks(reach: Channel[], glog: (text: string) => void): Promise<void> {
  if (!projectsSetting()) return;
  const release = await acquireSlot([join(A6G_HOME, ".orders.lock")], { waitMin: 0, holder: "watchdog" });
  if (!release) return;
  try {
    await takeAsksHeld(reach, glog);
  } finally {
    release();
  }
}
async function takeAsksHeld(reach: Channel[], glog: (text: string) => void): Promise<void> {
  const mark = join(A6G_HOME, ".stamp-asks-unread");
  const failed = (text: string): void => {
    if (minutesSince(mark) < 60) return;
    writeFileSync(mark, "");
    glog(text);
  };
  try {
    if (!projectsSetting()) return;
    const uri = readUri();
    if (!uri)
      return failed(uriTrouble() ?? "this machine starts projects for the web app, but isn't connected to MongoDB, where it asks: a6g connect mongo");
    const { MongoClient } = await driver();
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000, appName: "a6g" });
    await client.connect();
    try {
      await takeOrders({
        client,
        log: glog,
        tell: async (team, ask, repo) => {
          const text = `The web app asked ${machineName()} to start a project: ${plain(ask.title)} (${team}), on ${underHome(repo)}. It's being set up now; a6g projects shows how it goes.\n\nIf you didn't ask for it: a6g connect app --no-projects stops this machine taking more, a6g pause ${team} stops the team once it's registered, and change your web app password.`;
          notify(`A project is starting: ${plain(ask.title)}`, `The web app asked for it. a6g projects shows how it goes.`);
          for (const line of await alertChannels(
            reach,
            A6G_HOME,
            `start-${team}`,
            `[Anything Factory] Starting ${plain(ask.title)}, asked from the web app`,
            text
          ))
            glog(line);
        },
      });
      await takeMacAsks({
        client,
        log: glog,
        tell: async (team, ask) => {
          const text = `The web app asked ${macAskWords(ask)} (${team}). a6g projects shows how it goes.\n\nIf you didn't ask for it: a6g connect app --no-projects stops this machine taking more, and change your web app password.`;
          notify(`The web app asked ${macAskWords(ask)}`, `${team}. a6g projects shows how it goes.`);
          for (const line of await alertChannels(reach, A6G_HOME, `mac-${team}`, `[Anything Factory] ${team}: asked from the web app`, text)) glog(line);
        },
      });
      rmSync(mark, { force: true });
    } finally {
      await client.close();
    }
  } catch (error) {
    failed(`couldn't read the web app's asks of this machine: ${cleaned((error as Error).message.replace(/mongodb(\+srv)?:\/\/\S+/g, "(MongoDB)"))}`);
  }
}

// This machine, every team registered on it and how it is (lib/fleet.ts), as a full run sees them. A title goes as one
// plain line the app takes (team.json's has no limit): one that's too long or holds a newline mustn't stop the whole
// report.
// `needs` is how it stands for starting a project (machineNeeds), asked for by whoever sends the report.
export function machineReport(needs?: MachineNeed[]): MachineReport {
  const teams: MachineTeam[] = [];
  // The teams whose Docker engine matters now: those not paused or finished.
  const working: RegistryEntry[] = [];
  // The roles of each team led here, by the subscription each runs on now (none: this Mac's own login).
  const on: Record<string, MachineSubscription["teams"]> = {};
  const own = accounts().find((a) => a.configDir === null)?.name ?? null;
  for (const entry of registered()) {
    if (entry.worker) continue;
    for (const [role, sub] of Object.entries(subscriptionsOf(entry)?.roles ?? {})) {
      const name = sub ?? own;
      if (!name) continue;
      const list = (on[name] ??= []);
      const team = list.find((t) => t.team === entry.name) ?? list[list.push({ team: entry.name, roles: [] }) - 1];
      team?.roles.push(role);
    }
  }
  for (const entry of registered()) {
    const { state, planner, members } = teamState(entry, entry.run);
    if (state !== "paused" && state !== "complete") working.push(entry);
    const title = plain(entry.title).replace(/\s+/g, " ").trim();
    teams.push({
      name: entry.name,
      title: title.length > REPORT_LIMITS.text ? `${title.slice(0, REPORT_LIMITS.text - 1)}…` : title,
      part: entry.worker ? "worker" : "lead",
      store: entry.tasks?.store ?? null,
      home: underHome(entry.home),
      factory: entry.version,
      state,
      planner,
      members,
    });
  }
  // What it offers to start for the app, when its operator said it starts projects (lib/orders.ts); null says this
  // version could and hasn't been told to.
  let projects: MachineReport["projects"] = null;
  try {
    projects = machineProjects();
  } catch {}
  // Its subscriptions, for the app's Subscriptions page: none said rather than a report that fails.
  let subscriptions: MachineSubscription[] = [];
  try {
    subscriptions = subscriptionsReport(on);
  } catch {}
  // How it is (lib/machine-health.ts): a report that can't say still goes, without it.
  let health: MachineReport["health"];
  try {
    health = machineHealth({ teams: working, watchdog: { installed: watchdogLoaded(), lastRun: lastFullRun() } });
    if (needs) health.needs = needs;
  } catch {}
  // The key the app seals the operator's secrets to (lib/seal-key.ts), on a Mac that leads a team the app shows: made
  // in the Keychain the first time.
  let sealKey: MachineReport["sealKey"] = null;
  if (teams.some((t) => t.part === "lead" && t.store === "mongo"))
    try {
      sealKey = machineSealKey();
    } catch {}
  return { name: machineName(), factory: PACKAGE.version, teams, projects, subscriptions, sealKey, ...(health ? { health } : {}) };
}

// What this machine needs before it can start a project, each and how it stands (lib/readiness.ts); undefined when that
// couldn't be told, which a report goes without.
export async function machineNeeds(lastRun = lastFullRun()): Promise<MachineNeed[] | undefined> {
  try {
    return needsOf(await machineFacts({ installed: watchdogLoaded(), lastRun }));
  } catch {
    return undefined;
  }
}

// When the watchdog's last full run began, or null when it hasn't run one.
export function lastFullRun(): string | null {
  try {
    return new Date(statSync(FULL_RUN).mtimeMs).toISOString();
  } catch {
    return null;
  }
}

const registered = (): RegistryEntry[] =>
  existsSync(teamsDir)
    ? readdirSync(teamsDir)
        .filter((f) => f.endsWith(".json"))
        .flatMap((f) => readRegistry(f.replace(/\.json$/, "")) ?? [])
    : [];

// The report, when this machine is linked to the web app (lib/app.ts). A failing report is logged at most hourly; one
// the app refuses because it no longer knows the token (unlinked there, or quiet too long) ends the link here too. A
// new token the app answers with is kept before anything else. Doctor, when it's due its hourly look, is started first,
// as a process of its own: the report carries what it found last (lib/machine-health.ts).
async function reportThisMachine(glog: (text: string) => void): Promise<void> {
  const mark = join(A6G_HOME, ".stamp-machine-unreported");
  const failed = (text: string): void => {
    if (minutesSince(mark) < 60) return;
    writeFileSync(mark, "");
    glog(text);
  };
  try {
    if (!appSettings() && !hasAppLink()) return;
    const link = readAppLink();
    if (!link) return failed(`this machine's link to the web app isn't in the ${platform.vault} any more: a6g connect app links it again`);
    try {
      if (doctorDue()) startDoctor();
    } catch (error) {
      // At most hourly: it's marked started before it starts.
      glog(`couldn't start a6g doctor for the web app: ${cleaned((error as Error).message)}`);
    }
    const sent = await sendReport(link, machineReport(await machineNeeds()));
    if (sent.ok) {
      if (sent.note) failed(sent.note);
      else rmSync(mark, { force: true });
      return;
    }
    if (!sent.unlinked) return failed(`couldn't report this machine to the web app: ${sent.problem}`);
    forgetLink();
    glog(
      "the web app no longer knows this machine (unlinked there, or quiet too long), so it stops reporting: a6g connect app links it again" +
        (signedOnly() ? ". It takes only signed asks, so until then nothing asked there reaches its teams" : "")
    );
  } catch (error) {
    failed(`couldn't report this machine to the web app: ${cleaned((error as Error).message)}`);
  }
}

// The heartbeat (lib/heartbeat.ts), last, so a ping says a whole run got through; a run that watches one team (a6g
// start) doesn't ping. A failing ping is logged at most hourly: the service's own alert is what tells the operator.
async function beat(glog: (text: string) => void): Promise<void> {
  let settings: ReturnType<typeof heartbeatSettings> = null;
  try {
    settings = heartbeatSettings();
  } catch (error) {
    glog(`couldn't read ${HEARTBEAT_FILE}: ${(error as Error).message}`);
    return;
  }
  if (!settings) return;
  const problem = await ping(settings.url);
  const mark = join(A6G_HOME, ".stamp-heartbeat-failing");
  if (!problem) rmSync(mark, { force: true });
  else if (minutesSince(mark) >= 60) {
    writeFileSync(mark, "");
    glog(`couldn't ping the heartbeat at ${hostOf(settings.url)}: ${problem}`);
  }
}

// Whether the operator decides every proposal of the team in `home` (team.json approval.mode, as the factory reads it).
function operatorDecides(home: string): boolean {
  try {
    return loadTeam(home, { strict: false }).approval.mode === "operator";
  } catch {
    return false;
  }
}

// The settings the team's organisation holds it to, for the web app: each with the looser value of its own file, or null.
function heldSettings(home: string): Record<string, unknown> {
  try {
    const locked = Object.entries(inForce(loadTeam(home, { strict: false }).layers)).filter(([, s]) => s.lock);
    return Object.fromEntries(locked.map(([setting, s]) => [setting, s.refused.find((r) => r.by.name === "team")?.value ?? null]));
  } catch {
    return {};
  }
}

async function watchTeam(registered: RegistryEntry, reach: Channel[], replies: Reply[], seen: Set<string>): Promise<void> {
  const { run, title } = registered;
  const w: Partial<RegistryEntry["watchdog"]> = registered.watchdog ?? {};
  const log = (text: string) => appendFileSync(join(run, "watchdog.log"), `${stamp()} ${text}\n`);
  // true when <name> hasn't fired within <minutes>, and marks it fired.
  const oncePer = (name: string, minutes: number): boolean => {
    const mark = join(run, `.stamp-${name}`);
    if (minutesSince(mark) < minutes) return false;
    writeFileSync(mark, "");
    return true;
  };
  // What needs the operator: on this Mac, and through each channel they've connected.
  const alert = async (kind: string, text: string): Promise<void> => {
    notify(title, text);
    for (const said of await alertChannels(
      reach,
      run,
      kind,
      `[${title}] ${text}`,
      `${text}\n\na6g status ${registered.name} shows the team.`,
      registered.name
    ))
      log(said);
  };
  mkdirSync(join(run, "heartbeat"), { recursive: true });
  mkdirSync(join(run, "outbox"), { recursive: true });
  // The branches' own environments that are done with, however far this gets for the team.
  const sweep = async (): Promise<void> => {
    try {
      // One that can't be taken down (its engine is off, on a paused team) is tried each minute, and said once an hour.
      for (const said of await sweepTeamEnvs(registered)) if (/ is down: /.test(said) || oncePer(`branch-envs-${hash(said).slice(0, 12)}`, 60)) log(said);
    } catch (error) {
      if (oncePer("branch-envs", 60)) log(`couldn't look at the branches' environments: ${(error as Error).message}`);
    }
  };
  // Where several machines may lead, whether this one does now (lib/takeover.ts). One that only stands by does no more.
  const entry = await keepLead(registered, { log, alert, once: oncePer });
  if (!entry) return sweep();
  // What was chosen for this machine by itself, before what it says of itself.
  if (entry.worker) await applyOnWorker(entry, log);
  // That it runs the team, for the other machines there (lib/on-team.ts).
  await sayOnTeam(entry, { log, alert, once: oncePer });
  if (entry.worker && entry.standsBy === "waits") {
    // What it led before may still be finishing here: what that used counts, and its worktrees are tidied.
    await trackUsage(entry, (text) => oncePer("usage-untracked", 60) && log(text), log);
    pruneWorktrees(entry);
    await sweep();
    return trimLog(run);
  }
  // The team in one file, on its schedule (lib/commands/backup.ts), whether it's paused or not.
  await mindBackups(entry, { log, alert, once: oncePer });
  // The operator's new pauses, resumes and budgets first (lib/holds.ts), so the rest of the run sees them.
  await applyTeamControls(entry, log, (text) => oncePer("controls-unread", 60) && log(text));
  // What the team used since the last run, from this machine's transcripts, and what it has spent.
  const spend = await trackUsage(entry, (text) => oncePer("usage-untracked", 60) && log(text), log);
  // The budget, against it (lib/budget.ts): a warning, a pause, or a new day's resume, applied at once.
  if (spend) await enforceBudget(entry, spend, log, alert);
  // Spending that goes nowhere (lib/loops.ts): a task that costs without moving forward is stopped and raised to the
  // operator; a team that spends with nothing moving is paused.
  if (spend) await stopLoops(entry, log, alert);
  // Each role on an open subscription (lib/steer.ts): members move at once, the planner once it's free, and a role
  // none is open to waits.
  let plannerMoved = false;
  try {
    const steered = steer(entry);
    if (!steered) {
      if (oncePer("steer-unread", 60)) log("couldn't read T3 Code's settings to keep the team on open subscriptions");
    } else {
      for (const line of steered.said) log(line);
      plannerMoved = steered.plannerMoved;
      if (steered.tell) await alert(steered.tell.key, steered.tell.text);
    }
  } catch (error) {
    if (oncePer("steer-failed", 60)) log(`couldn't keep the team on open subscriptions: ${(error as Error).message.split("\n")[0]}`);
  }
  // A pause the operator asked to end at the usage limit's reset: resumed once that has passed, now the roles' waits
  // are as the readings say.
  await liftAtReset(entry, log, alert);
  // Where the team stands, for the web app (lib/tasks/teams.ts): the lead reports it every run, paused or not.
  if (entry.tasks?.store === "mongo" && !entry.worker) await reportState(entry, run, (text) => oncePer("state-unreported", 60) && log(text));
  // Its audit trail, where it keeps one (lib/trail.ts).
  await tendTeamTrail(entry, { log, say: async (kind, text) => void (oncePer(kind, 60) && (await alert(kind, text))) });
  if (existsSync(join(run, "paused"))) return sweep();
  if (!entry.worker) requeueCutOff(entry, log);

  // Claude out of reach on a subscription (lib/outages.ts): what holds starts on it, and the operator's word when it
  // lasts and when it's over. The dispatcher looks too, just before it starts anyone.
  const talks = talksSince(entry, Date.now() - TALKS_MIN * 60_000);
  for (const line of noteOutages(entry, talks)) log(line);
  for (const { key, text } of outageNews(run)) {
    if (!oncePer(key, 7 * 1440)) continue;
    log(text);
    await alert(key, text);
  }

  // Claims whose lease ran out go back to approved, for another member (lib/tasks/ops.ts); and what's waiting, which
  // wakes an idle cycles team or a finished one.
  let arrived = "";
  let graph: Task[] | null = null;
  // Stakeholders' requests nobody has looked at yet: the planner's to sort, so the team isn't only waiting on the operator.
  let unsorted = 0;
  if (entry.tasks)
    try {
      const store = await openStore({ name: entry.name, tasks: entry.tasks }, run);
      try {
        const expired = await expireClaims(store, Date.now(), run);
        if (expired.length) log(`returned tasks whose claims ran out: ${expired.map((id) => `#${id}`).join(" ")}`);
        // What arrived or changed since the team went idle or finished (the newer mark), so the same waiting work (what
        // was there when it finished, among it) doesn't wake it every run.
        const marks = ["idle", "complete"].map((flag) => join(run, flag)).filter((file) => existsSync(file));
        const since = marks.length ? new Date(Math.max(...marks.map((file) => statSync(file).mtimeMs))).toISOString() : "";
        // A finished team wakes only for work from outside it, the operator's or a stakeholder's: what its own members or
        // its planner's nightly re-check write waits for that tick.
        const finished = existsSync(join(run, "complete"));
        const fromOutside = (t: Task): boolean => [OPERATOR, "stakeholder", RELEASE].includes(t.history.at(-1)?.by ?? t.by);
        const fresh = (await store.requests.all()).filter((r) => r.status === "new");
        unsorted = fresh.length;
        const requests = fresh.filter((r) => r.updatedAt > since).length;
        // Anything the planner acts on: a finding or proposal, approved work, a hand-in to review, and a journey whose
        // last task just finished (it's due its verification).
        const all = await store.tasks.all();
        graph = all;
        const tasks = all.filter(
          (t) =>
            t.updatedAt > since &&
            (!finished || fromOutside(t)) &&
            (["triage", "proposed", "approved", "review"].includes(t.status) ||
              ((t.status === "done" || t.status === "rejected") && all.some((j) => j.id === t.parent && journeyDue(j, all))))
        ).length;
        arrived = [
          requests ? `${requests} new feature request${requests === 1 ? "" : "s"}` : "",
          tasks ? `${tasks} task${tasks === 1 ? "" : "s"} to triage, approve, build, review or verify` : "",
        ]
          .filter(Boolean)
          .join(" and ");
      } finally {
        await store.close();
      }
    } catch (error) {
      if (oncePer("tasks-unreadable", 60)) log(`couldn't read the task graph: ${(error as Error).message}`);
    }

  // A worker machine has no planner: the watchdog starts its builders while approved work is free. A stop that
  // interrupts the team's work reaches the builders here too (lib/actions.ts).
  if (entry.worker) {
    try {
      await interruptWorkers(entry, log);
    } catch (error) {
      if (oncePer("worker-interrupt-failed", 60)) log(`couldn't interrupt this machine's builders: ${(error as Error).message}`);
    }
    try {
      await fillWorkerSlots(entry, log);
    } catch (error) {
      if (oncePer("worker-failed", 60)) log(`couldn't fill the worker's slots: ${(error as Error).message}`);
    }
    pruneWorktrees(entry);
    await sweep();
    trimLog(run);
    return;
  }

  // The team's own engine (lib/docker.ts), and that one started: another one would take its ports and hold a second
  // copy of its containers.
  if (entry.needsDocker && !dockerAnswers(entry.docker)) {
    log(startEngine(entry.docker));
    return;
  }

  const threadFile = join(run, "planner-thread");
  const plannerTitle = `${title} · planner`;
  // A planner no subscription is open to gets no new thread and no tick until one opens (lib/steer.ts).
  const plannerWait = readSteering(run)?.waiting["planner"] ?? null;
  const startPlanner = async (why: string): Promise<void> => {
    if (plannerWait) {
      if (oncePer("planner-waits", 60)) log(`no planner started (${why}): it waits for a subscription, ${describeWait(plannerWait)}`);
      return;
    }
    // Retired this run to move it to another subscription: T3 Code reads the instance's new login before the next one.
    if (plannerMoved) return log("the planner starts on its new subscription at the next run");
    // A planner started by an earlier run whose id never came back (a slow CLI): adopt it, never start a second. Only
    // a thread on the planner's instance with the planner's title, and only when the database could be read.
    const retiredFile = join(run, "planner-thread.retired");
    const retired = existsSync(retiredFile) ? readFileSync(retiredFile, "utf8").split(/\s+/) : [];
    const live = t3.liveThreadsOn(entry.project, entry.plannerInstance, plannerTitle, 180);
    if (live === null) return log(`couldn't read T3 Code's database to look for a planner an earlier run started, so none was started (${why})`);
    const orphan = live.find((id) => !retired.includes(id));
    if (orphan) {
      writeFileSync(threadFile, `${orphan}\n`);
      return log(`adopted planner thread ${orphan}, which an earlier run started (${why})`);
    }
    // Its own model, or Opus while the subscription it runs on has used up Fable's own limit (lib/steer.ts).
    const { id, error } = t3.threadStart(entry.project, entry.startPrompt, {
      instance: entry.plannerInstance,
      model: modelNow(run, "planner", entry.models?.["planner"] ?? entry.model),
      title: plannerTitle,
    });
    if (id) {
      noteStart(entry, run, { role: "planner", thread: id });
      writeFileSync(threadFile, `${id}\n`);
      log(`started planner thread ${id} (${why})`);
    } else {
      log(`couldn't start a planner thread: ${error ?? "no id"}`);
      if (oncePer("planner-failed", 60)) await alert("planner-failed", "The team couldn't start its planner. See its watchdog log.");
    }
  };
  const planner = existsSync(threadFile) ? readFileSync(threadFile, "utf8").trim() : "";
  // A retired planner in a turn again (a late message reached it, or a person wrote to it) runs the team beside the
  // new one, starting members and queueing merges of its own. T3 Code can't stop a thread, so it's told to stand down,
  // at most every half hour; one in the middle of a turn reads that as its next.
  const retiredList = join(run, "planner-thread.retired");
  const retiredIds = new Set(existsSync(retiredList) ? readFileSync(retiredList, "utf8").split(/\s+/).filter(Boolean) : []);
  if (retiredIds.size)
    for (const id of t3.activeThreadsOn(entry.project, entry.plannerInstance, plannerTitle, RETIRED_WOKEN_MIN) ?? []) {
      if (id === planner || !retiredIds.has(id)) continue;
      const woken = t3.threadShow(id);
      if (!woken || woken.archived || !t3.midTurn(woken) || !oncePer(`stand-down-${id.replace(/[^a-z0-9]+/gi, "-")}`, 30)) continue;
      log(`retired planner ${id} is at work again: ${t3.threadSend(id, standDown(planner)) ? "told to stand down" : "it couldn't be told to stand down"}`);
    }
  if (!planner) return startPlanner("none recorded");
  const thread = t3.threadShow(planner);
  if (!thread || thread.archived) {
    // Only T3's database decides a planner is gone; a failed or slow CLI read leaves it alone until next time.
    if (t3.threadExists(planner) !== false) return log(`couldn't read planner ${planner}, but it isn't gone; leaving it`);
    return startPlanner(`previous thread ${planner} is gone or archived`);
  }
  const status = thread.status ?? "unknown";
  const pending = thread.pendingRequestCount ?? 0;
  // A planner that starts and then fails every turn looks idle, and the team does nothing. (While it waits for a
  // subscription, or Claude can't be reached on it, the operator hears of that instead.)
  const failing = join(run, PLANNER_FAILING);
  const turns = plannerTurns(t3.runsOf(planner), talks);
  if (turns === "well") {
    if (existsSync(failing)) {
      const since = readFileSync(failing, "utf8").trim();
      rmSync(failing);
      log("the planner's turns go through again");
      await alert(`planner-works-${hash(since).slice(0, 12)}`, "The team's planner works again: its latest turn went through.");
    }
  } else if (turns && !existsSync(failing) && !plannerWait && !outageOf(run, "planner", readSteering(run)?.roles)) {
    writeFileSync(failing, `${turns.since}\n`);
    const text = `The planner's last ${turns.times} turns, since ${localTime(new Date(turns.since)).slice(11, 16)}, all failed${turns.why ? ` ("${turns.why.replace(/[.\s]+$/, "")}")` : ""}, so the team does nothing that needs it. Its thread in T3 Code says more. If the error doesn't pass by itself, a6g rotate ${entry.name} starts a fresh planner.`;
    log(text);
    await alert(`planner-failing-${hash(turns.since).slice(0, 12)}`, text);
  }
  // A reply to the design check-in's message is the operator's answer on the task itself (lib/answers.ts).
  const answered = await answerCheckInByReply(entry, replies, log);
  passReplies(replies, run, (text) => tellPlanner(run, planner, text), seen, log, answered);
  // What the planner should have heard and couldn't (a resume's note while there was no planner, or T3 Code was down).
  const notes = pendingNotes(run);
  let delivered = 0;
  // Kept while it waits for a subscription: a turn it can't run would lose them.
  while (!plannerWait && delivered < notes.length && t3.threadSend(planner, notes[delivered] ?? "")) delivered++;
  if (delivered) {
    clearNotes(run, delivered);
    log(`passed ${delivered} held message${delivered === 1 ? "" : "s"} on to the planner`);
  }
  // Tasks waiting on others that can move now (closed, back to work, back to the planner).
  await settleTeamWaits(entry, log, (text) => oncePer("waits-unsettled", 60) && log(text));
  // The operator's answers from the web app, so the planner acts on them now rather than at its next wake.
  await relayAnswers(
    entry,
    (text) => tellPlanner(run, planner, text),
    log,
    (text) => oncePer("answers-unread", 60) && log(text)
  );

  // The environment: only the planner can restart it (it lives in the checkout), so tell it. A development server that
  // has sat idle can take a while over its first request (it builds the route again): one that doesn't answer is
  // asked once more, given longer, before it's said to be down and the planner is woken to start it.
  let envNote = "";
  for (const target of entry.health ?? []) {
    if (!(await answers(target)) && !(await answers(target, HEALTH_PATIENCE_MS)))
      envNote = ` The team's environment is down (${target.replace(/^any:/, "")} isn't answering): run a6g env up before anything else.`;
  }
  if (envNote && oncePer("env-down-log", 30)) log("the team's environment is down");

  // The planner's own activity: its heartbeats and its thread's last update. Busy members don't count.
  const beats = readdirSync(join(run, "heartbeat"))
    .filter((f) => f.startsWith("planner-"))
    .map((f) => minutesSince(join(run, "heartbeat", f)));
  const updated = thread.updatedAt ? (Date.now() - Date.parse(thread.updatedAt)) / 60_000 : Number.POSITIVE_INFINITY;
  const quiet = Math.round(Math.min(updated, ...beats));
  const members = countsNow(run, planner);
  // A graceful hold: once nothing it lets finish can move, the team pauses and the operator gets the report.
  const progressed = graph
    ? progressHold(
        run,
        graph,
        members.reduce((n, r) => n + r.n, 0),
        () => {
          const spent = readJson<Spend | null>(join(run, "spend.json"), null);
          return spent ? [describeSpend(spent, readLimits(run))] : [];
        }
      )
    : null;
  if (progressed?.settled) {
    const { hold } = progressed;
    log(`the hold after ${describeHold(hold)} settled: the team is paused until the operator resumes it`);
    // In the store too, as a pause now: claims on every machine see the team stopped, not only this one's guard.
    try {
      const store = await openStore({ name: entry.name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> }, run);
      try {
        markApplied(run, [(await store.controls.create(settledControl(entry.name, hold))).id]);
      } finally {
        await store.close();
      }
    } catch (error) {
      log(`couldn't record the settled pause in the task graph: ${(error as Error).message.split("\n")[0]}`);
    }
    notify(title, "The team has paused: the work you let finish is merged. The report is on the web app and in your email.");
    for (const said of await alertChannels(
      reach,
      run,
      `hold-${hold.control}`,
      `[${title}] Paused after ${describeHold(hold)}`,
      hold.report ?? "",
      entry.name
    ))
      log(said);
    if (entry.tasks?.store === "mongo") await reportState(entry, run, (text) => oncePer("state-unreported", 60) && log(text));
    return;
  }
  // A member waiting on a person is named for that, with how long, and not as quiet (lib/t3.ts waitingChildren).
  const waitingMembers = waitingNow(run, planner, MEMBER_WAITS_MIN);
  const quietMembers = quietNow(run, planner, w.stuckAfterMin ?? 45).filter((title) => !waitingMembers.some((member) => member.title === title));
  // One T3 Code left queued with nothing running (lib/t3.ts stalled) is ticked like an idle one: a message starts its
  // next turn, and nothing else will.
  const stalledQueue = t3.stalled(thread);
  const standing = stalledQueue ? "queued with nothing running" : status;
  log(
    `planner ${standing} (quiet ${quiet} min); members ${members.map((r) => `${r.instance}:${r.n}`).join(" ") || "none"}${quietMembers.length ? `; quiet members: ${quietMembers.join("; ")}` : ""}${waitingMembers.length ? `; members waiting on a person: ${waitingMembers.map((member) => `${member.title} (${member.min} min)`).join("; ")}` : ""}`
  );

  // The planner's rules leave to code what the map gives it. While code can't do it, the planner does, and the operator is
  // told what's wrong: nobody would otherwise start a review or a merge, or say so.
  const trouble = dispatchTrouble(run);
  const troubled = join(run, DISPATCH_TROUBLE);
  if (!trouble) rmSync(troubled, { force: true });
  else if (!existsSync(troubled)) writeFileSync(troubled, "");
  else if (minutesSince(troubled) >= TROUBLED_MIN && oncePer("dispatch-trouble", 240)) {
    log(`code isn't doing its hand-offs: ${trouble}`);
    tellPlanner(
      run,
      planner,
      `Code isn't doing the hand-offs this team's map gives it (${trouble}). Until it does again, they're yours, as they are for a team with no map: start the reviews, queue the merges and start the builders that are due. The operator has been told.`
    );
    await alert(
      "dispatch",
      `Code has stopped doing this team's hand-offs: ${trouble}. The planner was told to do them until it's put right. a6g dispatch ${entry.name} says more.`
    );
  }

  // A foundation that waits for the operator's word on its design leaves the team nothing to build, and their answer
  // reaches the planner within a minute by itself (lib/answers.ts): the tick slows to an hour, so waiting costs little.
  const awaitsDesign =
    graph !== null &&
    members.every((r) => r.n === 0) &&
    graph.some((t) => t.kind === "design" && t.status === "question") &&
    !graph.some((t) => FOUNDATION.includes(t.kind) && ["approved", "building", "review"].includes(t.status));
  // The same once everything open waits on the operator, their answers to its questions and, where they decide every
  // proposal, their decisions on its proposals: both reach the planner within a minute by themselves (lib/answers.ts).
  const awaitsOperator = graph !== null && unsorted === 0 && members.every((r) => r.n === 0) && waitsOnlyOnOperator(graph, operatorDecides(entry.home));
  // How often one that waits on the operator alone is ticked: hourly, or once a day where the map asks for quiet ticks and
  // nothing at all is the planner's.
  const alone = quietState(run)?.planner.length === 0 ? 1440 : Math.max(60, w.tickEveryMin ?? 10);
  const often = alone === 1440 ? "daily" : "hourly";
  // The machine, which other teams share, past what it can run (lib/load.ts): the guard starts no member then, so a tick
  // says so rather than have the planner try one role after another, and a routine one isn't sent while its own members
  // are at work (their reports wake it).
  const busy = machineBusy();
  const busyNote = busy
    ? ` This Mac is too busy to start members now (${busy}): start none this wake; merge, triage and answer what waits, then end your turn.`
    : "";
  const tickText = (extra = "") =>
    `tick (${new Date().toLocaleString("sv-SE").slice(0, 16)}${extra}).${envNote}${busyNote}${holdNote(run)}${steeringNote(run)}`;
  if (BUSY.includes(status) && !stalledQueue) {
    if (quiet >= (w.stuckAfterMin ?? 45) && oncePer("stuck", 60)) {
      log(`planner ${planner} has been ${status} with nothing happening for ${quiet} min`);
      await alert("stuck", `The planner looks stuck (${quiet} min without activity). Open T3 Code to look.`);
    }
    if (envNote && oncePer("env-down", 30) && t3.threadSend(planner, tickText())) log("queued an environment-down note");
  } else if (status === "waiting" || pending > 0) {
    if (oncePer("waiting", 60)) {
      log("planner waiting on a person");
      await alert("waiting", "The planner is waiting for an answer in T3 Code.");
    }
  } else if (plannerWait) {
    if (oncePer("planner-waits", 60)) log(`no tick: the planner waits for a subscription, ${describeWait(plannerWait)}`);
  } else if (existsSync(join(run, "idle"))) {
    // An idle cycles team: woken by new work, else ticked like a finished one.
    if (arrived) {
      rmSync(join(run, "idle"), { force: true });
      if (t3.threadSend(planner, tickText(`, new work: ${arrived}`))) log(`woke the idle planner: ${arrived}`);
    } else if (oncePer("tick", w.doneTickEveryMin ?? 1440) && t3.threadSend(planner, tickText(", nightly: the team is idle; check for new work")))
      log("nightly tick (idle)");
  } else if (existsSync(join(run, "complete"))) {
    // Work added after the finish (a task from the operator, a request) lifts the mark: the team is at work again until
    // the planner finishes again (a6g complete). Otherwise it's ticked nightly.
    if (arrived) {
      rmSync(join(run, "complete"), { force: true });
      const said = `, new work since the work was marked complete: ${arrived}. The work isn't marked complete any more: take this through, and once the finish line holds again, run a6g complete (a new Done report only if this round built something)`;
      if (t3.threadSend(planner, tickText(said))) log(`woke the finished planner: ${arrived}`);
    } else if (
      oncePer("tick", w.doneTickEveryMin ?? 1440) &&
      t3.threadSend(planner, tickText(", nightly: the work is complete; re-check the finish line and report only if something broke"))
    )
      log("nightly tick");
  } else if (awaitsDesign) {
    if (
      ((envNote && oncePer("env-down", 30)) || oncePer("tick", alone)) &&
      t3.threadSend(planner, tickText(`, ${often}: the team waits for the operator's word on the design`))
    )
      log(`${often} tick (the design check-in waits for the operator)`);
  } else if (awaitsOperator) {
    if (
      ((envNote && oncePer("env-down", 30)) || oncePer("tick", alone)) &&
      t3.threadSend(planner, tickText(`, ${often}: everything open waits for the operator's answers or decisions`))
    )
      log(`${often} tick (everything open waits for the operator)`);
  } else if (busy && !envNote && !quietState(run) && members.some((r) => r.n > 0)) {
    // (Where code starts the members they report to nobody, and a quiet tick is only for what waits.)
    if (oncePer("busy-no-tick", 30)) log(`no tick: ${platform.here} is busy (${busy}) and members are at work; their reports wake the planner`);
  } else if (envNote ? oncePer("env-down", 30) || oncePer("tick", w.tickEveryMin ?? 10) : oncePer("tick", tickWait(run, w.tickEveryMin ?? 10))) {
    const waits = quietState(run);
    const sent = t3.threadSend(planner, tickText(waits?.planner.length ? `, yours to do: ${waits.planner.slice(0, 12).join("; ")}` : ""));
    if (sent && waits) writeFileSync(join(run, TICKED), hash(waits.planner));
    log(sent ? `tick (planner was ${standing})` : "couldn't send a tick");
  }
  if (quietMembers.length && oncePer("stuck-members", 60)) notify(title, `Members quiet for ${w.stuckAfterMin ?? 45}+ min: ${quietMembers.join("; ")}`);
  // A member's request for a person is the planner's to clear: it's told once the request has waited MEMBER_WAITS_MIN,
  // and again every MEMBER_WAITS_AGAIN_MIN while it lasts. The operator hears of one that outlasts that.
  for (const member of waitingMembers) {
    if (!oncePer(`member-waits-${hash(member.thread).slice(0, 12)}`, MEMBER_WAITS_AGAIN_MIN)) continue;
    const told = tellPlanner(run, planner, memberWaits(member));
    log(`${told ? "told the planner" : "couldn't tell the planner"} that ${member.title} waits on a person (${member.min} min)`);
  }
  const waitingLong = waitingMembers.filter((member) => member.min >= MEMBER_WAITS_ALERT_MIN);
  if (waitingLong.length && oncePer("members-waiting", 60))
    await alert(
      "members-waiting",
      `Members waiting ${MEMBER_WAITS_ALERT_MIN}+ min for a person in T3 Code: ${waitingLong.map((member) => member.title).join("; ")}. The planner was told to interrupt and restart them; you can answer the request in T3 Code yourself.`
    );

  pruneWorktrees(entry);
  await sweep();

  noteMap(entry);
  kick(entry.name);
  kickConnections(entry.name);
  // The planner's outbox: a notification on this Mac, and the message itself through each connected channel, as often
  // as the team's contact setting allows.
  await sendOutbox(
    [...reach, ...chatChannels(entry.name)],
    join(run, "outbox"),
    title,
    entry.name,
    log,
    contactInForce(run, registeredContact(entry.contact)),
    (text) => notify(title, text)
  );
  trimLog(run);
}

// A team whose map asks for quiet ticks (lib/dispatcher.ts), whoever does its hand-offs: its planner is ticked for what
// waits for it, as soon as that changes, and hourly otherwise. Null for any other team, and while the
// dispatcher's last look is old or failed: then it's ticked as every team is.
const TICKED = ".ticked-for";
const QUIET_FRESH_MIN = 15;
const QUIET_TICK_MIN = 60;
// Since when code hasn't been doing its hand-offs, and how long before the planner and the operator are told: a look
// that fails once is made again within a minute.
const DISPATCH_TROUBLE = ".dispatch-trouble";
const TROUBLED_MIN = 10;
const quietState = (run: string): DispatchState | null => {
  const state = readDispatchState(run);
  return state?.quiet && !state.error && Date.now() - Date.parse(state.at) < QUIET_FRESH_MIN * 60_000 ? state : null;
};
function tickWait(run: string, every: number): number {
  const state = quietState(run);
  if (!state) return every;
  const last = existsSync(join(run, TICKED)) ? readFileSync(join(run, TICKED), "utf8") : "";
  return state.planner.length && hash(state.planner) !== last ? every : Math.max(every, QUIET_TICK_MIN);
}

// How lately something must have happened in a retired planner's thread for the watchdog to look whether it's at work.
const RETIRED_WOKEN_MIN = 15;
// What a retired planner found at work is told. `now` is the team's planner, "" while a fresh one is still to start.
const standDown = (now: string): string =>
  `This planner thread was retired when the team's planner was restarted${now ? `: ${now} is its planner now` : ""}. A late message woke this one. Stand down: start no members, queue no merges, change no tasks or documents, write nothing to the log, and message nobody. The members you started report into the task graph, where the team's planner picks their work up; when one's report reaches you, end your turn without acting on it.`;

// A member's request for a person (lib/t3.ts waitingChildren): how long it waits before the planner is told, how often
// the planner is told again while it lasts, and how long before the operator hears too.
const MEMBER_WAITS_MIN = 5;
const MEMBER_WAITS_AGAIN_MIN = 30;
const MEMBER_WAITS_ALERT_MIN = 30;
// What the planner is told of one (plugin/agents/planner.md, "member waits").
export const memberWaits = ({ title, thread, kind, min }: t3.WaitingMember): string =>
  kind === "user_input"
    ? `member waits: "${title}" (thread ${thread}) asked a question in T3 Code ${min} min ago, where nobody answers a member, so it never ends by itself and holds its place. Read what it asked (t3_pending_request_read), interrupt it (t3_thread_interrupt), and start its task again with the answer in the brief; if the answer is the operator's, ask them on the task instead.`
    : `member waits: "${title}" (thread ${thread}) has waited ${min} min for a person to approve a command in T3 Code. Claude Code stopped to ask before running it, and nobody answers a member's request, so it never ends by itself and holds its place. Interrupt it (t3_thread_interrupt), read what it stopped at (t3_thread_read), and start its task again, telling the new member what to do differently: a script carried inside the command is the usual cause, so it saves the script to a file and runs the file, and changes code with the edit tool.`;

// A message for the planner: sent, or kept for it while it waits for a subscription (lib/steer.ts), since a turn it
// can't run would lose it; the watchdog passes kept ones on once it can work. Resolves to whether it was taken.
function tellPlanner(run: string, planner: string, text: string): boolean {
  if (!readSteering(run)?.waiting["planner"]) return t3.threadSend(planner, text);
  queueNote(run, text);
  return true;
}

// The team's watchdog log, kept to its last 2,000 lines once it passes 5,000.
function trimLog(run: string): void {
  const logFile = join(run, "watchdog.log");
  if (!existsSync(logFile)) return;
  const lines = readFileSync(logFile, "utf8").split("\n");
  if (lines.length > 5000) writeFileSync(logFile, lines.slice(-2000).join("\n"));
}

// The operator's controls the run folder hasn't applied yet (lib/holds.ts), passed on to the planner: a resume or a
// graceful pause wakes it; a pause "now" only reaches one in the middle of a turn. A team whose tickets live on a
// GitHub board has no controls (a6g pause still pauses it). Resolves to whether any was applied.
export async function applyTeamControls(entry: RegistryEntry, log: (text: string) => void, problem: (text: string) => void): Promise<boolean> {
  if (!entry.tasks) return false;
  if (entry.worker) {
    // While another machine leads, asks are made and approvals given that this one never sees: made the lead again by
    // team.json, it takes them as it finds them, and taking over by itself, only what's signed (lib/takeover.ts).
    forgetTrusted(entry.run);
    return false;
  }
  let controls: Control[];
  // The operator's reviews of decisions are written onto their records while the store is open (lib/reviews.ts); one
  // that can't be written now waits for the next run, and never keeps a pause from applying.
  let reviews: Awaited<ReturnType<typeof applyReviews>> = { log: [], tell: [] };
  let applied: ReturnType<typeof applyControls>;
  // The operator's actions (lib/actions.ts), each started as a job of its own; one that can't start now waits for the
  // next run.
  let acted: string[] = [];
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      // The team's organisation, kept where the guard and the settings read it (lib/organisation.ts), and the asks that
      // aren't acted on, said once each (lib/control-trust.ts).
      const standing = await keepRules(store, entry.run);
      if (standing) log(standing);
      const at = new Date().toISOString();
      const sifted = await store.sifted?.();
      controls = sifted?.kept ?? (await store.controls.all());
      for (const line of sifted ? await tellRefused(entry.run, entry.name, store, sifted.refused, sifted.gone) : []) log(line);
      const trusts = sifted && keepTrusted(entry.name, entry.run, controls, firstLook(entry.run) ? await store.tasks.all() : [], at);
      if (trusts) log(trusts);
      try {
        reviews = await applyReviews(entry.run, store, controls);
      } catch (error) {
        problem(`couldn't write the operator's reviews onto the decisions: ${(error as Error).message.split("\n")[0]}`);
      }
      // The pauses before the actions: deleting a team pauses it now, then takes it off this Mac.
      // Whether the team has a council is read from its roles' models, which the registry keeps.
      applied = applyControls(entry.run, controls, {
        technical: entry.operator?.technical !== false,
        council: Boolean(entry.models?.["councillor"]),
      });
      try {
        acted = await applyActions(entry, store, controls, machineName());
      } catch (error) {
        problem(`couldn't start the operator's actions: ${(error as Error).message.split("\n")[0]}`);
      }
      // The secrets they set on the web app, each stored by a job of its own (lib/secret-set.ts).
      try {
        acted.push(...(await applySecrets(entry, store, controls, machineName())));
      } catch (error) {
        problem(`couldn't start storing the secrets the operator set: ${(error as Error).message.split("\n")[0]}`);
      }
      // Another Mac asked to build for the team, which needs its rules to name this one as its lead (lib/macs.ts).
      try {
        acted.push(...applyMacAsks(entry, controls));
      } catch (error) {
        problem(`couldn't see to another Mac's joining the team: ${(error as Error).message.split("\n")[0]}`);
      }
    } finally {
      await store.close();
    }
  } catch (error) {
    problem(`couldn't read the operator's controls: ${(error as Error).message.split("\n")[0]}`);
    return false;
  }
  // The run folder's copy of the agreement in force, put right every pass: a folder made anew, or a version from
  // before it was kept, catches up within a minute.
  keepAgreement(entry.run, controls);
  // The subscriptions the operator chose on the web app: written where a6g subscriptions use writes them, and the
  // roles moved at once (lib/steer.ts). One that can't be applied never keeps a pause from applying.
  let moved: string[] = [];
  try {
    moved = applySubscriptionControls(entry, controls);
  } catch (error) {
    problem(`couldn't set the team's subscriptions: ${(error as Error).message.split("\n")[0]}`);
  }
  for (const line of [...applied.log, ...moved, ...reviews.log, ...acted]) log(line);
  // A pause asked to end at the usage limit's reset: when that is, kept at once, so a6g pause and the web app can say.
  try {
    const kept = readHold(entry.run)?.until === "reset" ? keepReset(entry.run, resetFor(entry)) : null;
    if (kept?.said) log(kept.said);
  } catch (error) {
    problem(`couldn't work out when the team's usage limit resets: ${(error as Error).message.split("\n")[0]}`);
  }
  const file = join(entry.run, "planner-thread");
  const planner = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const busy = planner ? BUSY.includes(t3.threadShow(planner)?.status ?? "") : false;
  // A planner that waits for a subscription gets them once it can work (lib/steer.ts), unless it's mid-turn anyway.
  const waits = Boolean(readSteering(entry.run)?.waiting["planner"]);
  // Paused, as these controls leave it: what asks for work (a new agreement, an overturned decision) waits for the resume.
  const paused = existsSync(join(entry.run, "paused"));
  // What was kept for the planner goes first, in the order it was kept, so nothing older arrives after what's told now
  // (an agreement kept through a pause, then changed again once the team was resumed).
  if (!paused && planner && !waits) {
    const held = pendingNotes(entry.run);
    let sent = 0;
    while (sent < held.length && t3.threadSend(planner, held[sent] ?? "")) sent++;
    if (sent) {
      clearNotes(entry.run, sent);
      log(`passed ${sent} held message${sent === 1 ? "" : "s"} on to the planner`);
    }
  }
  for (const { text, wake, keep } of [...applied.tell, ...reviews.tell]) {
    if (keep && paused && !busy) {
      queueNote(entry.run, text);
      log("the team is paused: the planner hears of it once it's resumed");
      continue;
    }
    if (!wake && !busy) continue;
    if (planner && (busy || !waits) && t3.threadSend(planner, text)) continue;
    // Kept for when there's a planner to take it (the watchdog passes it on); a pause now matters only mid-turn.
    if (wake) queueNote(entry.run, text);
    log(
      waits
        ? "the planner waits for a subscription: the operator's control waits for it"
        : planner
          ? "couldn't pass the operator's control on to the planner yet; it waits for the next run"
          : "no planner yet: the control waits for one"
    );
  }
  return applied.log.length + moved.length + reviews.log.length + acted.length > 0;
}

// The same on a worker, which takes only what's addressed to it: the subscriptions the team runs on there. Resolves to
// whether there was any.
async function applyOnWorker(entry: RegistryEntry, log: (text: string) => void): Promise<boolean> {
  // Without a link to the web app it has no address to be asked at.
  if (!entry.tasks || !appSettings()) return false;
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    let controls: Control[];
    try {
      controls = await store.controls.all();
    } finally {
      await store.close();
    }
    const said = applySubscriptionControls(entry, controls);
    for (const line of said) log(line);
    return said.length > 0;
  } catch {
    // The full run says when the store can't be reached.
    return false;
  }
}

// A release under way whose job is gone (lib/release/promote.ts), and a rehearsal's backup: on a paused team too, since
// people are using it, and on a machine that no longer leads, since it's from here that it went live. What goes wrong
// here keeps nothing else from its turn, the lead's lease first of all.
// A plain worker that led once only takes away what a rehearsal of its own left, which no other machine knows of.
function mindReleaseHere(entry: RegistryEntry, log: (text: string) => void): void {
  try {
    if (!releases(entry.home).length && !rehearsing(entry.home)) return;
    const ground = { home: entry.home, run: entry.run, team: loadTeam(entry.home, { strict: false }) };
    for (const said of [...(builds(entry) ? [] : mindReleases(ground)), ...mindRehearsals(ground)]) log(said);
  } catch (error) {
    log(`release: what's under way couldn't be looked after: ${(error as Error).message}`);
  }
}

const builds = (entry: RegistryEntry): boolean => Boolean(entry.worker) && !entry.standsBy;

// Merges a login session's end cut off (lib/dispatcher.ts requeue), unless the team is paused: they wait for its resume.
function requeueCutOff(entry: RegistryEntry, log: (text: string) => void): void {
  if (existsSync(join(entry.run, "paused"))) return;
  try {
    requeue(entry, loadTeam(entry.home, { strict: false }), log);
  } catch (error) {
    log(`merges cut off by a login session's end couldn't be queued again: ${(error as Error).message}`);
  }
}

// Between full runs, every minute: only the operator's new controls and answers, so a pause, a resume or an answer from
// the web app reaches the team within a minute, not at the next full run. A team another run is busy with waits for it.
// And the web app's asks to start a project, so one is picked up within a minute too.
async function applyControlsOnce(): Promise<void> {
  const glog = (text: string) => appendFileSync(GLOBAL_LOG, `${stamp()} ${text}\n`);
  let reach: Channel[] = [];
  try {
    reach = channels();
  } catch {}
  await takeProjectAsks(reach, glog);
  const names = existsSync(teamsDir) ? readdirSync(teamsDir).filter((f) => f.endsWith(".json")) : [];
  for (const name of names.map((f) => f.replace(/\.json$/, ""))) {
    const registered = readRegistry(name);
    if (!registered?.tasks || !existsSync(registered.run) || (builds(registered) && !rehearsing(registered.home) && !appSettings())) continue;
    const release = await acquireSlot([join(registered.run, ".watch.lock")], { waitMin: 0, holder: "watchdog" });
    if (!release) continue;
    try {
      const log = (text: string) => appendFileSync(join(registered.run, "watchdog.log"), `${stamp()} ${text}\n`);
      const alert = async (kind: string, text: string): Promise<void> => {
        notify(registered.title, text);
        for (const said of await alertChannels(reach, registered.run, kind, `[${registered.title}] ${text}`, text, name)) log(said);
      };
      // Before who leads is looked at: a store that can't be reached, or another machine's lead, changes nothing in it.
      mindReleaseHere(registered, log);
      const onWorker = async (worker: RegistryEntry): Promise<void> => {
        if (await applyOnWorker(worker, log)) await sayOnTeam(worker, { log, alert, once: () => false });
      };
      if (builds(registered)) {
        await onWorker(registered);
        continue;
      }
      const entry = await keepLead(registered, { log, alert, once: () => false });
      if (!entry?.tasks) continue;
      if (entry.worker) {
        await onWorker(entry);
        continue;
      }
      const asked = await applyTeamControls(entry, log, () => {});
      // Which release people have, at once: the next lead knows of it only from here.
      if (entry.tasks.store === "mongo" && (asked || releasedSince(entry, statSync(FULL_RUN).mtimeMs))) await reportState(entry, entry.run, () => {});
      const file = join(entry.run, "planner-thread");
      const planner = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
      if (!existsSync(join(entry.run, "paused"))) await settleTeamWaits(entry, log, () => {});
      if (planner && !existsSync(join(entry.run, "paused")))
        await relayAnswers(
          entry,
          (text) => tellPlanner(entry.run, planner, text),
          log,
          () => {}
        );
      requeueCutOff(entry, log);
      // The hand-offs the team's map gives code (lib/dispatcher.ts): a job of its own, so a minute's run stays short.
      kick(name);
      // And its connections to other tools (lib/connect/run.ts), where it has any.
      kickConnections(name);
    } finally {
      release();
    }
  }
}

// What the team used since the last run (lib/usage.ts): this machine's new transcript lines, counted and published to
// the store; then, on the lead, what every machine has spent, kept in the run folder (spend.json) for the state report
// and the budget. Resolves to that, or null on a worker or when the store can't be read.
async function trackUsage(entry: RegistryEntry, problem: (text: string) => void, log: (text: string) => void = () => {}): Promise<Spend | null> {
  try {
    const worktrees = t3.worktreesDir(entry.home);
    // Requests Claude turned away at a limit, as the transcripts say: noted at once, so the roles move to the model's
    // fallback, or to another subscription, in this run's steering (lib/steer.ts), not after the next /usage report.
    const hits: Parameters<typeof noteLimitHits>[0] = [];
    // Every subscription's transcripts, each request counted for the one it ran on (lib/subscriptions.ts).
    const days = collectUsage({
      run: entry.run,
      team: entry.name,
      machine: machineName(),
      dirs: transcriptDirsByAccount(entry.home, worktrees, loginDirs()),
      home: entry.home,
      worktrees,
      limited: (account, hit) => {
        if (account) hits.push({ account, family: hit.family, resetsAt: hit.resetsAt, at: hit.at });
      },
    });
    for (const line of noteLimitHits(hits)) log(line);
    // What it spent is kept in the task graph's store: a team without one only had its limits read.
    if (!entry.tasks) return null;
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      const subs = subscriptionState();
      const here = subscriptionsHere(subs);
      if (days.length) await store.usage.publish(toPublish(days, here));
      // A worker applies none of the operator's controls, but keeps the team's budget for its limits on each
      // subscription (lib/steer.ts); only the lead holds the team to it.
      if (entry.worker) {
        writeLimits(entry.run, limitsHere(limitsOf(await store.controls.all()), (await store.team())?.status?.subscriptions));
        await keepRules(store, entry.run);
      }
      const now = new Date();
      const limits = readLimits(entry.run);
      const from = limits ? [dayOf(new Date(limits.since)), weekOf(now)].sort()[0] : "0000-00-00";
      const id = machineId();
      const every = byLogin(await store.usage.since(from ?? "0000-00-00"), here, (day) =>
        day.id === undefined ? isThisMachine(day.machine, entry.name) : day.id === id
      );
      const counted = spendOf(every.days, now, limits?.since ?? null);
      // Each subscription's week in dollars, and the team's: a budget in shares counts each subscription's spend
      // against that one's week. One that isn't here has the week of a machine that has it.
      const weekThere = (name: string): number | null => (Object.hasOwn(every.weeks, name) ? (every.weeks[name] ?? null) : weekFor(subs, name));
      const accountsSpent = Object.fromEntries(
        Object.entries(counted.accounts ?? {}).map(([name, spent]) => [name, { ...spent, subscriptionWeek: weekThere(name) }])
      );
      const weeks = Object.fromEntries(Object.entries(accountsSpent).map(([name, spent]) => [name, spent.subscriptionWeek]));
      const spend = {
        ...counted,
        accounts: accountsSpent,
        subscriptionWeek: blendedWeek(accountsSpent, weeks) ?? subs.week,
        subscriptions: Object.values(subs.readings).map(({ account, percent, resetsAt }) => ({ account, percent, resetsAt })),
      };
      // A worker keeps it too, for the team's budget on each subscription (lib/steer.ts); only the lead holds the team
      // to its budget.
      writeJson(join(entry.run, "spend.json"), spend);
      if (entry.worker) return null;
      return spend;
    } finally {
      await store.close();
    }
  } catch (error) {
    problem(`couldn't count what the team used: ${(error as Error).message.split("\n")[0]}`);
    return null;
  }
}

// The team's budget against what it spent (lib/budget.ts): each warning once per limit and period, and a pause or resume
// recorded as a control by "budget" and applied at once, the operator told why.
async function enforceBudget(
  entry: RegistryEntry,
  spend: Spend,
  log: (text: string) => void,
  alert: (kind: string, text: string) => Promise<void>
): Promise<void> {
  const limits = readLimits(entry.run);
  if (!entry.tasks || entry.worker) return;
  // What its organisation lets it spend too; a pause one of those made may end though there's no limit left.
  const organisation = keptOrganisation(entry.name, entry.run);
  const capped = capsFor(organisation, spend).length > 0 || budgetedGroups(organisation, entry.name).length > 0;
  if (!limits && !capped && readHold(entry.run)?.by !== "budget") return;
  let made: Control | null = null;
  let move: ReturnType<typeof budgetCheck>;
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      const caps = await capsNow(store, organisation, entry.name, spend);
      move = budgetCheck(entry.name, limits, spend, await store.controls.all(), await store.tasks.all(), existsSync(join(entry.run, "paused")), caps);
      if (move.control) made = await store.controls.create(move.control);
    } finally {
      await store.close();
    }
  } catch (error) {
    log(`couldn't check the budget: ${(error as Error).message.split("\n")[0]}`);
    return;
  }
  // Each warning once: on this Mac and through its channels, and in the team's store, where the web app emails it to
  // those who chose to hear of the budget (lib/tasks/controls.ts warningControl).
  const fresh: { key: string; text: string }[] = [];
  for (const { key, text: usual } of move.warn) {
    const text =
      key === "budget-unmeasured" && paidByUse(entry.name)
        ? "The team's budget is in shares of a subscription, and everything it runs on is paid by use, with no week to take a share of: nothing holds its spending until you give the budget in dollars (a6g budget)."
        : usual;
    const mark = join(entry.run, `.${key.replace(/[^\w-]/g, "-")}`);
    if (existsSync(mark)) continue;
    writeFileSync(mark, "");
    log(text);
    await alert(key, text);
    fresh.push({ key, text });
  }
  if (fresh.length)
    try {
      const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
      try {
        for (const { key, text } of fresh) await store.controls.create(warningControl(entry.name, text, key));
      } finally {
        await store.close();
      }
    } catch (error) {
      log(`couldn't record the budget's warning for the web app: ${(error as Error).message.split("\n")[0]}`);
    }
  if (made && move.why) {
    await applyTeamControls(entry, log, log);
    await alert(`budget-${made.id}`, move.why);
  }
}

// How far back what a task spent since it last moved forward is read: a task that last moved before then is held to what
// it spent since, which only makes a stop later, never sooner.
const LOOP_DAYS = 7;

// One task stopped for spending that went nowhere: raised to the operator as a question by "watchdog", its claim let go.
// Resolves to the checkout it was claimed in (null for none), or undefined when it moved on, or was raised, between the
// read and now (a new hand-in, a review passed): then there's nothing to stop.
async function stopTask(store: Store, loop: TaskLoop): Promise<string | null | undefined> {
  const words = stopWords(loop);
  let worktree: string | null | undefined;
  await update(store.tasks, loop.task, (t) => {
    if (!HELD.has(t.status) || lastStep(t).at !== loop.since) return t;
    worktree = t.claim?.worktree ?? null;
    const at = nowIso();
    return withEvent(
      {
        ...t,
        status: "question",
        claim: null,
        wait: null,
        ask: { ...words, builds: "a", drops: "b", by: "watchdog", at },
        notes: [...t.notes, { at, by: "watchdog", text: `${t.status} → question: ${words.reason}` }],
      },
      "watchdog",
      `${t.status} → question: stopped, ${loop.spent.toFixed(2)} dollars without moving forward`,
      { from: t.status, to: "question" }
    );
  });
  return worktree;
}

// Spending that goes nowhere, stopped (lib/loops.ts), on the lead of a team that isn't paused: each task found is raised
// to the operator as a question by "watchdog", its claim let go so no member keeps it, the planner told to leave it.
// Their answer that tries it again approves it back to work at once, the one that drops it rejects it (answer.ts). A team
// found is paused now by "loops". The operator is told either way.
async function stopLoops(entry: RegistryEntry, log: (text: string) => void, alert: (kind: string, text: string) => Promise<void>): Promise<void> {
  if (!entry.tasks || entry.worker || existsSync(join(entry.run, "paused"))) return;
  const limits = loopLimitsOf(readLimits(entry.run));
  if (limits.task === null && limits.team === null) return;
  const stopped: TaskLoop[] = [];
  // The checkout each stopped task was claimed in, so its member there is interrupted.
  const claimed = new Map<string, string | null>();
  let team: TeamLoop | null = null;
  let paused: Control | null = null;
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      const [tasks, days, controls] = await Promise.all([
        store.tasks.all(),
        store.usage.since(dayOf(new Date(Date.now() - LOOP_DAYS * 86_400_000))),
        store.controls.all(),
      ]);
      const resumedAt = controls.findLast((c) => c.kind === "resume")?.at ?? null;
      const found = findLoops({ tasks, days, limits, resumedAt });
      for (const loop of found.tasks) {
        const worktree = await stopTask(store, loop);
        if (worktree === undefined) continue;
        stopped.push(loop);
        claimed.set(loop.task, worktree);
      }
      // A team's stall is the operator's to look into once: none while a task it just stopped is theirs to answer.
      if (found.team && !stopped.length) {
        team = found.team;
        paused = await store.controls.create(pauseControl(tasks, entry.name, { scope: "now", by: "loops", note: teamStopWords(found.team) }));
      }
    } finally {
      await store.close();
    }
  } catch (error) {
    log(`couldn't check for spending that goes nowhere: ${(error as Error).message.split("\n")[0]}`);
    return;
  }
  // Whoever is still at work on a stopped task is interrupted now, rather than let it finish a turn that goes nowhere.
  const interrupted = await interruptTasks(
    entry,
    stopped.map((loop) => ({ id: loop.task, worktree: claimed.get(loop.task) ?? null })),
    "The watchdog stopped this task: it kept costing without moving forward."
  ).catch((error: Error) => `couldn't interrupt a stopped task's member: ${error.message.split("\n")[0]}`);
  if (interrupted) log(interrupted);
  for (const loop of stopped) {
    const { headline } = stopWords(loop);
    log(`stopped #${loop.task}: $${loop.spent.toFixed(2)} since it last moved forward (${loop.signs.join(", ")})`);
    queueNote(
      entry.run,
      `The watchdog stopped #${loop.task}: it cost $${loop.spent.toFixed(2)} since it last moved forward, and was ${loop.signs.join(", ")}. It's raised to the operator as a question; start no member on it and don't move it until they answer (trying it again sends it back to approved by itself). A member at work on it was interrupted; its claim is gone, so nothing it did can be handed in.`
    );
    await alert(`loop-${loop.task}-${loop.since}`, headline);
  }
  if (paused && team) {
    await applyTeamControls(entry, log, log);
    await alert(`loops-${paused.id}`, teamStopWords(team));
  }
}

// A pause the operator asked to end at the usage limit's reset (lib/holds.ts keepReset): once the reset has passed, a
// resume recorded as a control by "reset" and applied at once, the operator told. The store has the last word on
// whether the pause still ends then: a pause or a resume asked for in this minute isn't overridden.
async function liftAtReset(entry: RegistryEntry, log: (text: string) => void, alert: (kind: string, text: string) => Promise<void>): Promise<void> {
  if (!entry.tasks || entry.worker || readHold(entry.run)?.until !== "reset") return;
  let made: Control | null = null;
  try {
    const kept = keepReset(entry.run, resetFor(entry));
    if (kept?.said) log(kept.said);
    if (!kept?.due) return;
    const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
    try {
      if (endsAtReset(await store.controls.all()))
        made = await store.controls.create(resumeControl(entry.name, RESET, "its usage limit reset, and the operator's pause was to end then"));
    } finally {
      await store.close();
    }
  } catch (error) {
    log(`couldn't resume the team at its usage limit's reset: ${(error as Error).message.split("\n")[0]}`);
    return;
  }
  if (!made) return;
  await applyTeamControls(entry, log, log);
  await alert(`reset-${made.id}`, "The team's usage limit reset, so it starts again: you asked for that when you paused it.");
}

// The web app's view of a Mongo team, now (a6g pause, resume and budget call it after applying a control).
export async function reportTeamState(entry: RegistryEntry): Promise<void> {
  if (entry.tasks?.store === "mongo" && !entry.worker) await reportState(entry, entry.run, () => {});
}

// What the team's rules say of the machines it runs on (tasks/teams.ts MachinesRules), as its lead has them.
function machinesRules({ home, tasks }: RegistryEntry): NonNullable<TeamState["machines"]> {
  let pushes = false;
  try {
    pushes = Boolean(loadTeam(home, { strict: false }).push);
  } catch {}
  return { lead: machineName(), named: Boolean(tasks?.lead), may: mayLead(tasks), pushes };
}

// Where a team stands on this machine: on its lead, the planner and the members it started; on a worker, the members
// its watchdog started that are still at work.
function teamState(entry: RegistryEntry, run: string): TeamState {
  const flag = (name: string): boolean => existsSync(join(run, name));
  const file = join(run, "planner-thread");
  const planner = !entry.worker && existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const prefix = `a6g-${entry.name}-`;
  const pending = readHold(run);
  const hold = pending && !pending.settledAt && pending.scope !== "now";
  const members: Record<string, number> = {};
  if (planner) for (const { instance, n } of countsNow(run, planner)) members[instance.startsWith(prefix) ? instance.slice(prefix.length) : instance] = n;
  if (entry.worker)
    for (const [role, threads] of Object.entries(readJson<WorkerThreads>(join(run, "worker-threads.json"), {})))
      members[role] = threads.filter(({ id }) => workerBusy(id)).length;
  return {
    state: flag("paused") ? "paused" : hold ? "pausing" : flag("complete") ? "complete" : flag("idle") ? "idle" : "active",
    hold: pending,
    spend: readJson<Spend | null>(join(run, "spend.json"), null),
    planner: planner ? (t3.threadShow(planner)?.status ?? null) : null,
    members,
    // The lead applies the operator's choice of subscriptions, so it's the one that says what there is to choose; and
    // it ends a pause asked to end at the usage limit's reset.
    ...(entry.worker
      ? {}
      : {
          subscriptions: subscriptionsOf(entry),
          untilReset: true,
          machines: machinesRules(entry),
          held: heldSettings(entry.home),
          map: mapOfTeam(entry),
          ...(signedOnly() ? { signedOnly: true } : {}),
          ...releaseOfTeam(entry),
          ...(leased(entry.tasks) ? { own: ownOf(entry.name, run) } : {}),
          ...(rulesStale(entry.run) ? { rulesStale: rulesStale(entry.run) as string } : {}),
        }),
    at: new Date().toISOString(),
  };
}

// The team's subscriptions for its state (lib/steer.ts), or null when they can't be read: a state without them still
// goes.
function subscriptionsOf(entry: RegistryEntry): NonNullable<TeamState["subscriptions"]> | null {
  try {
    return subscriptionsView(entry);
  } catch {
    return null;
  }
}

// Which release people have, and from which machine, on a team whose lead may change; the same way.
function releaseOfTeam(entry: RegistryEntry): Pick<TeamState, "release"> {
  try {
    const release = releaseNow(entry);
    return release ? { release } : {};
  } catch {
    return {};
  }
}

// The version of its map a team has now, kept whoever changed the file (lib/maps.ts).
function noteMap(entry: RegistryEntry): void {
  try {
    noteMapVersion(entry.home, entry.run, loadTeam(entry.home, { strict: false }));
  } catch {
    // A file that can't be read was never in force; a6g check and the dispatcher say what's wrong with it.
  }
}

// The team's map of hand-offs, the same way.
function mapOfTeam(entry: RegistryEntry): MapView | null {
  try {
    return mapView(entry.home, entry.run, loadTeam(entry.home, { strict: false }));
  } catch {
    return null;
  }
}

// The lead's report of where the team stands; `log` says when Mongo didn't take it (at most hourly).
async function reportState(entry: RegistryEntry, run: string, log: (text: string) => void): Promise<void> {
  const state = teamState(entry, run);
  try {
    const store = await openStore({ name: entry.name, tasks: entry.tasks as NonNullable<RegistryEntry["tasks"]> }, run);
    try {
      const releases = entry.worker ? null : await releasesOf(entry, (id) => store.tasks.get(id)).catch(() => null);
      const stuck = await stuckNow(entry).catch(() => null);
      await store.report({ ...state, ...(releases ? { releases } : {}), ...(stuck ? { stuck } : {}) });
    } finally {
      await store.close();
    }
  } catch (error) {
    log(`couldn't report the team's state to Mongo: ${(error as Error).message.split("\n")[0]}`);
  }
}

// A worker machine: for each role it runs, as many members as its limit leaves room for and approved tasks it could
// claim, each in a worktree of the integration branch, told to claim (the claim makes its branch from the remote).
// T3 Code counts only the members a planner starts, so the watchdog keeps the threads it starts (worker-threads.json)
// and counts those still busy; and it starts at most one member per slot each half hour, so members that end without
// claiming anything aren't started again every five minutes.
export const WORKER_PROMPT =
  "Claim a task from the team's task graph and build it: run a6g task claim first, then work as your role's instructions say, and hand it in with a6g task submit.";
const WORKER_WINDOW_MIN = 30;
type WorkerThreads = Record<string, { id: string; at: string }[]>;
const workerBusy = t3.threadAtWork;
async function interruptWorkers(entry: RegistryEntry, log: (text: string) => void): Promise<void> {
  if (!entry.tasks) return;
  const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
  let controls: Control[];
  try {
    // What the team's organisation holds it to holds here too.
    await keepRules(store, entry.run);
    controls = await store.controls.all();
  } finally {
    await store.close();
  }
  const said = await interruptOnWorker(entry, controls);
  if (said) log(said);
}

async function fillWorkerSlots(entry: RegistryEntry, log: (text: string) => void): Promise<void> {
  if (!entry.tasks || !entry.limits) return;
  // It's leaving the team (lib/commands/macs.ts): those at work finish, and nobody new starts. A machine that takes no asks
  // any more, unlinked from the web app since, isn't told whether that still stands, so it goes on building.
  const leavingMark = join(entry.run, ".worker-leaving");
  if (leaves(entry.run) && !projectsSetting()) {
    stopLeaving(entry.run);
    log(
      `isn't leaving ${entry.name} any more: this machine takes no asks from a web app now, so members start here again. To take it off: a6g unregister ${entry.name}`
    );
  }
  if (leaves(entry.run)) {
    if (!existsSync(leavingMark))
      log(
        `starts nobody here: it was asked on the web app to leave ${entry.name}. How that goes is in a6g projects, and on the team's page, where it can be kept on the team`
      );
    return writeFileSync(leavingMark, "");
  }
  rmSync(leavingMark, { force: true });
  const file = join(entry.run, "worker-threads.json");
  const started = readJson<WorkerThreads>(file, {});
  const store = await openStore({ name: entry.name, tasks: entry.tasks }, entry.run);
  let all: Awaited<ReturnType<typeof store.tasks.all>>;
  let hold: ReturnType<typeof holdOf> = null;
  let spent: ReturnType<typeof spentOut> = null;
  let off = false;
  try {
    all = await store.tasks.all();
    const controls = await store.controls.all();
    // Taken off its lead (a6g unregister there) or deleted on the web app: nobody would review or merge what's built here.
    const retired = retiredOf(controls);
    off = retired !== null && offSite({ status: (await store.team())?.status ?? null }, retired) !== null;
    hold = holdOf(controls);
    // What the team has spent, as this run counted it just now (trackUsage): the lead that would pause it may be off.
    const spend = readJson<Spend | null>(join(entry.run, "spend.json"), null);
    if (spend) {
      const caps = await capsNow(store, keptOrganisation(entry.name, entry.run), entry.name, spend);
      spent = spentOut(entry.name, readLimits(entry.run), spend, controls, all, caps);
    }
  } finally {
    await store.close();
  }
  const offMark = join(entry.run, ".worker-off");
  if (off) {
    if (!existsSync(offMark))
      log(
        `starts nobody here: ${entry.name} was taken off its lead, so nobody would review or merge the work. a6g register on the machine that's to lead it puts it back; a6g unregister ${entry.name} here takes this one off it too`
      );
    return writeFileSync(offMark, "");
  }
  rmSync(offMark, { force: true });
  if (spent) {
    const mark = join(entry.run, `.worker-${spent.period.replace(/[^\w-]/g, "-")}`);
    if (!existsSync(mark))
      log(
        `starts nobody here: ${spent.said}. The pause is the lead's to make; builders start here again once there's room in the budget, or you resume the team past it`
      );
    return writeFileSync(mark, "");
  }
  // What the team may spend on this machine alone: the others go on.
  const here = spentHere(entry.run);
  if (here) {
    const mark = join(entry.run, `.worker-here-${here.period.replace(/[^\w-]/g, "-")}`);
    if (!existsSync(mark)) log(`starts nobody here until ${here.until}: ${here.said}`);
    return writeFileSync(mark, "");
  }
  const skip = (() => {
    try {
      const team = loadTeam(entry.home, { strict: false });
      const ideas = ideasHeld(entry.home, team, all);
      return (t: Task, role: string): boolean => Boolean(ideas?.holds(t)) || laneRefusal(team, role, t) !== null;
    } catch {
      return undefined;
    }
  })();
  // What holds the dispatcher's starts on the lead holds them here: no subscription open to the role on this machine, or
  // Claude out of reach on it (lib/steer.ts), and this machine past what it can run (lib/load.ts). Asked before each one,
  // since the one before it counts.
  const own = (role: string): string => entry.models?.[role] ?? entry.model;
  const busy = join(entry.run, ".worker-busy");
  const isHeld = (role: string): boolean => {
    if (waitRefusal(entry.run, role, own(role))) return true;
    const why = machineBusy();
    if (why && !existsSync(busy)) log(`starts nobody here: ${platform.here} is too busy (${why}); builders start again by themselves once there's room`);
    if (why) writeFileSync(busy, "");
    else rmSync(busy, { force: true });
    return why !== null;
  };
  for (const role of Object.keys(entry.limits)) {
    const recent = (started[role] ?? []).filter(({ at }) => Date.now() - Date.parse(at) < WORKER_WINDOW_MIN * 60_000);
    const running = (started[role] ?? []).filter(({ id }) => workerBusy(id));
    const limit = entry.limits[role] ?? 0;
    const claimable = all.filter((t) => !skip?.(t, role) && claimedUnnamed(t, role, all, hold)).length;
    const n = Math.min(limit - running.length, limit - recent.length, claimable);
    const kept = [...new Map([...running, ...recent].map((thread) => [thread.id, thread])).values()];
    for (let i = 0; i < n; i++) {
      if (isHeld(role)) break;
      const { id, error } = t3.threadStart(entry.project, WORKER_PROMPT, {
        instance: `a6g-${entry.name}-${role}`,
        model: modelNow(entry.run, role, own(role)),
        title: `${entry.title} · ${role} (${machineName()})`,
        worktree: entry.branch ?? "HEAD",
      });
      if (id) {
        noteStart(entry, entry.run, { role, thread: id });
        kept.push({ id, at: new Date().toISOString() });
      }
      log(
        id
          ? `started a ${role} (${id}) for the ${claimable} approved task${claimable === 1 ? "" : "s"} it could claim`
          : `couldn't start a ${role}: ${error ?? "no id"}`
      );
    }
    started[role] = kept;
  }
  writeJson(file, started);
}

// How long the worktrees of interrupted, failed or cancelled members are kept.
const STOPPED_KEEP_MIN = 7 * 1440;

// Worktrees of members done with them: each holds a copy of node_modules and build output. Removed only when git
// shows nothing in them to lose (no change, no untracked file, no commit on no branch), by git itself, which refuses
// one with changes. Kept: any a member still uses, one with a marker in keep/, and those of interrupted, failed or
// cancelled members for a week (T3 can resume them). At most hourly, from the watchdog and from the merge queue:
// under launchd a checkout in ~/Documents can't be read, but the merge queue runs where the planner does.
export function pruneWorktrees(entry: RegistryEntry): void {
  const { run } = entry;
  const log = (text: string) => appendFileSync(join(run, "watchdog.log"), `${stamp()} ${text}\n`);
  const oncePer = (name: string, minutes: number): boolean => {
    const mark = join(run, `.stamp-${name}`);
    if (minutesSince(mark) < minutes) return false;
    writeFileSync(mark, "");
    return true;
  };
  if (!entry.worktreesDir || existsSync(join(run, "paused"))) return;
  // The launchd job doesn't reach into a checkout: in ~/Documents that would ask macOS for access to the folder on
  // node's behalf. The merge queue and the operator's own commands prune instead.
  if (process.env.A6G_LAUNCHD) return;
  // Nor does any other process that can't read the checkout; it leaves the turn to one that can.
  if (spawnSync("git", ["-C", entry.home, "rev-parse", "--git-dir"], { stdio: "ignore" }).status !== 0) return;
  if (!oncePer("prune", 60)) return;
  let freed = 0;
  const kept: string[] = [];
  const merged: string[] = [];
  const branch = branchOf(entry);
  for (const { name, path, marked } of finishedHere(entry)) {
    if (marked) continue;
    const work = workIn(path, branch);
    if (work === MERGED) merged.push(name);
    else if (work) kept.push(`${name}: ${work}`);
    else if (removeWorktree(entry, path)) freed++;
    else kept.push(`${name}: git worktree remove refused`);
  }
  if (freed) log(`removed ${freed} finished worktrees`);
  const ended = endLeftRunning(entry);
  if (ended.length) log(`ended ${ended.length} programs still running from worktrees that are gone: ${[...new Set(ended)].join(", ")}`);
  if (kept.length && oncePer("prune-kept", 1440)) log(`kept ${kept.length} finished worktrees that may hold work: ${kept.join("; ")}`);
  noteKept(run, { kept, merged });
  if (merged.length && oncePer("prune-merged", 1440)) log(mergedWords(entry, merged));
}

// Programs a finished member left running (a site it served, a test's server) from a worktree that's gone since: nobody can
// use one, and one kept a processor core busy for nine hours. Only what was itself started from such a folder, by the
// program's own path or the script node was given: never what merely names it (an editor, a shell). Their names.
export function endLeftRunning({ worktreesDir }: Pick<RegistryEntry, "worktreesDir">): string[] {
  if (!worktreesDir) return [];
  const listed = spawnSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const ended: string[] = [];
  for (const line of (listed.stdout ?? "").split("\n")) {
    const [, pid, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
    if (!pid || !command || Number(pid) === process.pid) continue;
    const from = startedFrom(command);
    if (!from.startsWith(`${worktreesDir}/`)) continue;
    const name = from.slice(worktreesDir.length + 1).split("/")[0];
    if (!name || existsSync(join(worktreesDir, name))) continue;
    try {
      process.kill(Number(pid), "SIGTERM");
      ended.push(basename(from));
    } catch {}
  }
  return ended;
}
// What a process runs: its program, or for node the script it was given.
export function startedFrom(command: string): string {
  const [program = "", ...words] = command.split(/\s+/);
  return basename(program) === "node" ? (words.find((word) => !word.startsWith("-")) ?? "") : program;
}

// A team's integration branch, for whoever can read its checkout: its registry entry's, or its own settings' where that
// was written before every entry had it.
export function branchOf({ branch, home }: Pick<RegistryEntry, "branch" | "home">): string | undefined {
  try {
    return branch ?? loadTeam(home, { strict: false }).branch;
  } catch {
    return undefined;
  }
}

// The worktrees of the team's finished members that are still there, and whether somebody marked one to be kept
// (<run>/keep/<its name>).
export interface FinishedWorktree {
  name: string;
  path: string;
  marked: boolean;
}
export function finishedHere(entry: RegistryEntry): FinishedWorktree[] {
  const after = entry.watchdog?.pruneAfterMin ?? 60;
  return t3
    .finishedWorktrees(entry.project, entry.name, { completedAfterMin: after, stoppedAfterMin: Math.max(after, STOPPED_KEEP_MIN) })
    .filter((path) => path.startsWith(`${entry.worktreesDir}/`) && existsSync(path))
    .map((path) => ({ name: basename(path), path, marked: existsSync(join(entry.run, "keep", basename(path))) }));
}
// By git itself, which refuses one with changes or untracked files.
export const removeWorktree = ({ home }: Pick<RegistryEntry, "home">, path: string): boolean =>
  spawnSync("git", [...QUIET, "-C", home, "-c", "status.showUntrackedFiles=all", "worktree", "remove", path], { stdio: "ignore" }).status === 0;
// For a6g status and a6g doctor: nothing deletes these by itself, so the operator has to see them.
export const noteKept = (run: string, { kept, merged }: { kept: string[]; merged: string[] }): void =>
  writeFileAtomic(join(run, "worktrees-kept.json"), `${JSON.stringify({ at: new Date().toISOString(), kept, merged }, null, 2)}\n`);
const mergedWords = (entry: RegistryEntry, merged: string[]): string =>
  `${merged.length} finished worktrees hold only work that's merged into ${branchOf(entry) ?? "the integration branch"}, so nothing is lost by removing them (a6g clean ${entry.name} --remove does): ${merged.join("; ")}`;

// The worktrees the last prune kept because they may hold work ("t3-1a2b: uncommitted or untracked files").
export const keptWorktrees = (run: string): string[] => lastPrune(run, "kept");
// Those it kept though their work is merged, said in a line, or null when there are none.
export function mergedWorktrees(entry: RegistryEntry): string | null {
  const merged = lastPrune(entry.run, "merged");
  return merged.length ? mergedWords(entry, merged) : null;
}
function lastPrune(run: string, which: "kept" | "merged"): string[] {
  try {
    const list = (JSON.parse(readFileSync(join(run, "worktrees-kept.json"), "utf8")) as Record<string, unknown>)[which];
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

// Whether all that a commit holds is on a branch already, under whatever ids (rebased, cherry-picked, or squashed into
// one): merging it would change nothing, or each of its commits is there by what it does, where the branch has changed
// the same lines since. False whenever that can't be shown.
export function mergedByContent(dir: string, commit: string, branch: string): boolean {
  const git = (...args: string[]): string | null => {
    const out = spawnSync("git", [...QUIET, "-C", dir, ...args], { encoding: "utf8" });
    return out.status === 0 ? out.stdout.trim() : null;
  };
  const tree = git("rev-parse", "--verify", "--quiet", `${branch}^{tree}`);
  if (tree === null) return false;
  if (git("merge-tree", "--write-tree", branch, commit) === tree) return true;
  // What a merge commit itself changed has no patch to compare.
  if (git("rev-list", "--count", "--merges", `${branch}..${commit}`) !== "0") return false;
  return (
    git("cherry", branch, commit)
      ?.split("\n")
      .every((line) => line.startsWith("- ")) ?? false
  );
}

// What a finished member's worktree still holds that removing it would lose, or null when there's nothing. MERGED: its
// commits are on no branch, and the integration branch has all they hold.
export const MERGED = "merged";
export function workIn(path: string, branch: string | undefined): string | null {
  // A member's files: git starts nothing that's among them.
  // Untracked files count whatever the repository's or the user's git settings say (status.showUntrackedFiles=no).
  const status = spawnSync("git", [...QUIET, "-C", path, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"], {
    encoding: "utf8",
  });
  if (status.status !== 0) return "git couldn't read it";
  if (status.stdout.trim()) return "uncommitted or untracked files";
  if (spawnSync("git", [...QUIET, "-C", path, "symbolic-ref", "-q", "HEAD"], { stdio: "ignore" }).status !== 0) {
    const refs = spawnSync("git", [...QUIET, "-C", path, "for-each-ref", "--contains", "HEAD", "--count=1", "refs/heads", "refs/remotes"], {
      encoding: "utf8",
    });
    if (refs.status === 0 && !refs.stdout.trim() && branch && mergedByContent(path, "HEAD", branch)) return MERGED;
    if (refs.status !== 0 || !refs.stdout.trim()) return "commits on a detached HEAD that no branch has";
  }
  return null;
}

// The job runs the installed current version from ~/.a6g, which launchd can read.
export function ensureWatchdog(): void {
  if (!watchdogInstalled()) install();
}
// A container has no scheduler: a loop of its own runs the watchdog there and says so (deploy/lead/run.sh), and nothing is
// installed. Whether it still does is read from its last run.
const looped = (): boolean => process.env.A6G_WATCHDOG === "loop";
export const watchdogInstalled = (): boolean => looped() || platform.schedules.installed(LABEL);

// The node that runs this, by a path that outlives an upgrade of it (Homebrew's /opt/homebrew/bin/node, not its
// versioned Cellar path, which brew upgrade removes), when one leads to the same binary.
function stableNode(): string {
  const same = (path: string | null): boolean => {
    try {
      return path !== null && realpathSync(path) === realpathSync(process.execPath);
    } catch {
      return false;
    }
  };
  return [which("node"), ...platform.nodePaths].find(same) ?? process.execPath;
}

function install(): void {
  if (looped()) return console.info("a6g: this container's own loop runs the watchdog (A6G_WATCHDOG=loop), so nothing is installed");
  const node = stableNode();
  const entry = entryOf(join(A6G_HOME, "current"));
  if (!existsSync(entry)) die(`no installed version at ${dirname(dirname(entry))}; run a6g self-install first`);
  const path = [
    dirname(node),
    dirname(which("t3") ?? join(homedir(), ".local/bin/t3")),
    join(homedir(), ".local/bin"),
    ...DOCKER_APPS.map(({ bin }) => bin),
    ...platform.binFolders,
  ];
  const problem = platform.schedules.install({
    label: LABEL,
    command: [node, entry, "watchdog", "run"],
    cwd: A6G_HOME,
    // A6G_LAUNCHD, whoever runs the job: it's how a run knows it's the scheduled one.
    env: {
      PATH: [...new Set(path)].join(":"),
      A6G_HOME,
      NODE_COMPILE_CACHE: join(A6G_HOME, "current", ".cache"),
      A6G_NODE_CACHE: "1",
      A6G_LAUNCHD: "1",
    },
    everySeconds: 60,
    log: join(A6G_HOME, `watchdog.${platform.schedules.name}.log`),
  });
  if (problem) die(problem);
  console.info(`a6g: watchdog installed (${LABEL}, every minute for controls and every 5 for the rest, runs ${entry})`);
}

export const watchdogLoaded = (): boolean =>
  looped() ? Date.now() - Date.parse(lastFullRun() ?? "1970-01-01") < ONLINE_MIN * 60_000 : platform.schedules.loaded(LABEL);

export async function watchdog(argv: string[]): Promise<number> {
  switch (argv[0] ?? "run") {
    case "install":
      operatorOnly("watchdog install");
      install();
      return 0;
    case "remove":
      operatorOnly("watchdog remove");
      platform.schedules.remove(LABEL);
      console.info("a6g: watchdog removed");
      return 0;
    case "run":
      actingAs("watchdog");
      // launchd runs this every minute: the operator's controls and answers every time, and the full run every five. The
      // controls and answers go first on a full run too: launchd starts no run while one is still going, so when full
      // runs are slow (a database that carries little, a health check that waits) each one follows the last with no
      // minute between, and an answer would wait for its turn late in one. Run from a terminal, it's always the full
      // run.
      if (!argv[1] && process.env["A6G_LAUNCHD"] === "1") {
        await applyControlsOnce();
        if (minutesSince(FULL_RUN) < FULL_EVERY_MIN) return 0;
      }
      if (!argv[1]) writeFileSync(FULL_RUN, "");
      await watchOnce(argv[1]);
      return 0;
    default:
      die("usage: a6g watchdog install | remove | run [<team>]");
  }
}
