// A machine that takes only signed asks (a6g connect app --signed, at its own terminal). The store its teams' asks are in
// takes writes from more than the web app: each machine that runs the team's work holds its credentials. So the lead
// then acts on an ask only if the web app proves it asked (lib/tasks/signed.ts proven), or it was made on this machine;
// pauses and budgets are held to it as much as a deletion. Until the operator says so, asks are taken as ever, and only
// the few that always needed a signature are held to one (lib/commands/act.ts, lib/secret-set.ts). An approval is held to
// the same, whoever it says gave it, and so is each version of the team's organisation (lib/organisation.ts).
//
// What a team's asks were when this machine looked at them is kept in its run folder, which no agent may write, an ask a
// line: those there when signing was asked for are taken as they stand, one that's changed since isn't the ask it was,
// a copy of a signed one under another number isn't another ask, and a pause or a budget that has gone from the store
// since holds as if it hadn't.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { controlKey, signedOnly } from "./app.ts";
import { A6G_HOME, readRegistry } from "./paths.ts";
import type { Control } from "./tasks/controls.ts";
import type { Task } from "./tasks/model.ts";
import { approvalPart, approvalProvenBy, provenBy, signatureMark } from "./tasks/signed.ts";
import { digest } from "./tasks/trail.ts";
import { readJson, writeJson } from "./util.ts";

// The asks that make a machine do something. The rest are a machine's own word, or only the web app reads them.
const ACTS: ReadonlySet<Control["kind"]> = new Set(["pause", "resume", "budget", "agreement", "review", "subscriptions", "action", "secret"]);
// Asks are numbered as they're made, on clocks that differ a little: one that says it's older than this, against one
// numbered before it, was kept back or copied.
const LATE_MS = 10 * 60_000;
// Those that hold until another is asked for, which is what taking one out of the store would undo. An action is done
// once, and one taken out has been done or was never seen.
const STANDS: ReadonlySet<Control["kind"]> = new Set(["pause", "resume", "budget", "agreement", "review", "subscriptions"]);
// Stopping work is never turned away for when it was asked: a clock that's wrong mustn't keep a team running.
const stops = (c: Pick<Control, "kind" | "action">): boolean => c.kind === "pause" || c.action === "interrupt";

interface Known {
  // Each ask's hash as it was, by its number, the number each proof came with, and those that stand, whole.
  hashes: Map<string, string>;
  proofs: Map<string, string>;
  asks: Control[];
  // When the watchdog last read the team's asks.
  looked: string | null;
}
export interface Trust {
  key: string | null;
  // Null until the watchdog's first look since signing was asked for: they're taken as they stand then.
  known: Known | null;
  // The approvals taken as they stood at that look, and those given on this machine since, each by its hash; null until
  // that look.
  approvals: ReadonlySet<string> | null;
}

const trustedFile = (run: string): string => join(run, "controls-trusted.jsonl");
// Those made on this machine, kept apart: the watchdog's first look may be under way as one is made.
const madeFile = (run: string): string => join(run, "controls-made.jsonl");
const lookedFile = (run: string): string => join(run, "controls-looked.json");
const approvedFile = (run: string): string => join(run, "approvals-trusted.jsonl");
const approvedHereFile = (run: string): string => join(run, "approvals-made.jsonl");
const hashOf = ({ version: _version, ...ask }: Control): string => digest(ask);
const lineOf = (control: Control): string =>
  `${JSON.stringify([control.id, hashOf(control), control.proof ? signatureMark(control.proof) : null, ...(STANDS.has(control.kind) ? [control] : [])])}\n`;

function readKnown(run: string): Known | null {
  if (!existsSync(trustedFile(run))) return null;
  const looked = readJson<{ at?: string }>(lookedFile(run), {}).at ?? null;
  const known: Known = { hashes: new Map(), proofs: new Map(), asks: [], looked };
  const lines = [trustedFile(run), madeFile(run)].flatMap((file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : []));
  for (const line of lines) {
    let row: unknown = null;
    try {
      row = JSON.parse(line);
    } catch {}
    if (!Array.isArray(row)) continue;
    const [id, hash, mark, ask] = row as [string, string, string | null, Control?];
    if (ask && !known.hashes.has(id)) known.asks.push(ask);
    if (id && hash && !known.hashes.has(id)) known.hashes.set(id, hash);
    if (id && mark && !known.proofs.has(mark)) known.proofs.set(mark, id);
  }
  return known;
}
function readApproved(run: string): ReadonlySet<string> | null {
  if (!existsSync(approvedFile(run))) return null;
  return new Set([approvedFile(run), approvedHereFile(run)].flatMap((file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : [])));
}

// What this machine holds `team`'s asks to, when it takes only signed ones and leads the team; null when it takes them
// as ever. A worker's own look at them starts and stops only its own builders.
export function trustOf(team: string | undefined, run: string): Trust | null {
  if (!team || !signedOnly()) return null;
  const entry = readRegistry(team);
  return entry && entry.run === run && !entry.worker ? { key: controlKey(), known: readKnown(run), approvals: readApproved(run) } : null;
}

// What a machine that takes the lead over holds the asks to, where it takes only signed ones (lib/takeover.ts); null
// where it takes any. The lead before may have taken some at its own terminal, or as they stood when signing was asked
// for, and refused others as forged: nothing here tells those apart, so only a signature counts, and what this machine
// looked at itself when it led before.
export const trustAsNew = (run: string): Trust | null =>
  signedOnly()
    ? {
        key: controlKey(),
        known: readKnown(run) ?? { hashes: new Map(), proofs: new Map(), asks: [], looked: null },
        approvals: readApproved(run) ?? new Set(),
      }
    : null;
// Then those it took are the ones it knows, with nothing left to be taken as it stands: no ask, and no approval either.
// Work the old lead's own approver had approved is put to this one's again (lib/tasks/ops.ts says how).
export function trustTaken(run: string, taken: readonly Control[]): void {
  if (!signedOnly()) return;
  const known = readKnown(run);
  if (!existsSync(approvedFile(run))) writeFileSync(approvedFile(run), "\n", { mode: 0o600 });
  appendFileSync(
    trustedFile(run),
    taken
      .filter(({ id }) => !known?.hashes.has(id))
      .map(lineOf)
      .join("") || "\n",
    { mode: 0o600 }
  );
}

// Why an ask isn't acted on, or null. `latest`: the newest moment an ask numbered up to this one says it was made.
export function distrust(control: Control, trust: Trust | null, latest: string): string | null {
  if (!trust?.known || !ACTS.has(control.kind)) return null;
  const { hashes, proofs } = trust.known;
  const was = hashes.get(control.id);
  if (was !== undefined) return was === hashOf(control) ? null : "it isn't what it was when it was asked: something changed it in the task graph";
  if (!trust.key) return "this Mac takes only signed asks, and has no key of the web app's yet to check one with (a6g connect app)";
  if (!provenBy(control, trust.key)) return "it isn't signed by the web app this Mac is linked to, and wasn't asked on this Mac";
  const first = control.proof ? proofs.get(signatureMark(control.proof)) : undefined;
  if (first !== undefined && first !== control.id) return `it's a copy of ${first}`;
  if (Date.parse(latest) - Date.parse(control.at) > LATE_MS) return "it was asked before one that reached here ahead of it";
  const { looked } = trust.known;
  if (looked && !stops(control) && Date.parse(looked) - Date.parse(control.at) > LATE_MS)
    return `it says it was asked at ${control.at.slice(0, 16).replace("T", " ")} UTC, and wasn't there when this Mac looked after that: someone kept it back, or a clock is wrong. Ask again`;
  return null;
}

// The asks this machine acted on that stand and have gone from the store: nothing the factory does takes one out.
export function vanished(controls: readonly Control[], trust: Trust | null): Control[] {
  const there = new Set(controls.map(({ id }) => id));
  return (trust?.known?.asks ?? []).filter(({ id }) => !there.has(id));
}

// Why an approved task's approval isn't taken, or null. Every approval, whoever it says it's by: a member that approves
// does it on this machine, and the operator here or on the web app.
const approvalHash = (task: Task): string => digest(approvalPart(task));
export function approvalDistrust(task: Task, trust: Trust | null): string | null {
  if (!trust?.approvals) return null;
  if (!task.approval) return `#${task.id} waits: it was never approved, though the task graph says so`;
  if (trust.approvals.has(approvalHash(task)) || approvalProvenBy(task, trust.key)) return null;
  return `#${task.id} waits: its approval wasn't given on the web app this Mac is linked to, nor on this Mac, which takes only those that were`;
}
// One given on this machine, trusted from the start.
export function approvedHere(run: string, task: Task): void {
  if (!task.approval || !signedOnly()) return;
  mkdirSync(run, { recursive: true });
  appendFileSync(approvedHereFile(run), `${approvalHash(task)}\n`, { mode: 0o600 });
}

// Whether the approvals there now are still to be taken as they stand: the watchdog reads the tasks for it once.
export const firstLook = (run: string): boolean => signedOnly() && !existsSync(approvedFile(run));

// The watchdog's part: keeps the asks it acts on as they are now, and the approvals there at its first look, and forgets
// them all once signing is no longer asked for. `at`: when it read them. Resolves to a line for the log, or null.
export function keepTrusted(
  team: string,
  run: string,
  kept: readonly Control[],
  tasks: readonly Task[] = [],
  at = new Date().toISOString()
): string | null {
  const trust = trustOf(team, run);
  if (!trust) {
    if (!signedOnly()) forgetTrusted(run);
    return null;
  }
  const fresh = kept.filter(({ id }) => !trust.known?.hashes.has(id));
  if (fresh.length || !trust.known) appendFileSync(trustedFile(run), fresh.map(lineOf).join("") || "\n", { mode: 0o600 });
  if (!trust.approvals)
    appendFileSync(approvedFile(run), `${tasks.flatMap((task) => (task.approval ? [approvalHash(task)] : [])).join("\n")}\n`, { mode: 0o600 });
  writeJson(lookedFile(run), { at });
  return trust.known
    ? null
    : `takes only signed asks from now on; the ${kept.length} there already ${kept.length === 1 ? "is" : "are"} taken as ${kept.length === 1 ? "it stands" : "they stand"}`;
}
// What this machine knows of them, forgotten: the next look takes them as they stand. For a team restored, taken off this
// machine, or led by another one meanwhile, whose asks and approvals aren't those it knew.
export function forgetTrusted(run: string): void {
  for (const file of [trustedFile(run), madeFile(run), lookedFile(run), approvedFile(run), approvedHereFile(run)]) rmSync(file, { force: true });
}
// One made on this machine, trusted from the start.
export function trustMade(run: string, control: Control): void {
  if (!ACTS.has(control.kind) || !signedOnly()) return;
  mkdirSync(run, { recursive: true });
  appendFileSync(madeFile(run), lineOf(control), { mode: 0o600 });
}
export const isAsk = (control: Pick<Control, "kind">): boolean => ACTS.has(control.kind);

// Why an ask isn't the web app's as far as this machine can tell, or null: for one that's only ever taken signed, whatever
// else this machine takes (lib/tasks/mac.ts).
export function unproven(control: Control): string | null {
  if (provenBy(control, controlKey())) return null;
  return controlKey()
    ? "It isn't signed by the web app this Mac is linked to, and this Mac takes only signed asks."
    : "This Mac takes only signed asks, and has no key of the web app's yet to check one with: its next report fetches it. Ask again in a few minutes.";
}
// Why an ask to start a project isn't picked up on a machine that takes only signed ones, or null.
export const unprovenStart = (control: Control): string | null => (signedOnly() ? unproven(control) : null);
