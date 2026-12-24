// Landing a branch through the host of the team's repository (team.json merge.through), in place of the merge queue's
// own fast-forward. It comes in at that one step: by then a6g merge has held the branch to every rule it always does
// (its lane, its secrets, the review and the security review of this exact commit, the team's own checks, the gate on
// the merged result), and what's added here is the host's.
//
// What the host checks is what lands. The pull request is at a commit whose files are exactly the merged result's: the
// reviewed commit itself where it's on top of the integration branch already, otherwise the merge the gate ran on. Its
// named checks (gate.ci) are read on that commit alone, the merge names it, and the integration branch must still be
// where it was when the result was made; if it moved, nothing merges and the branch goes round again.
import { spawnSync } from "node:child_process";
import type { CiCheck, Team } from "../config.ts";
import { asData, quoted } from "../untrusted.ts";
import { QUIET, readJson, writeJson } from "../util.ts";
import { type Check, type Host, hostOf, HostProblem, noteHost, type Objection } from "./hosts.ts";
import { rulesIn } from "./incoming.ts";

// The host's copy of the integration branch, as last fetched: a ref of the factory's own, so nobody's remote is moved.
const THEIRS = "refs/a6g/host";
// The branch a pull request comes from. The task's own stays as its reviewer judged it.
export const landingBranch = (branch: string): string => `land/${branch}`;

// How often the host is asked again (the tests ask sooner).
const pollMs = (): number => Number(process.env.A6G_HOST_POLL_MS) || 15_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The sign-in is in the environment of some of these, and what others put on the host is what they handle: no hook or
// program of the repository's runs (QUIET).
const run = (home: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync("git", [...QUIET, ...args], { cwd: home, encoding: "utf8", env: { ...process.env, ...env }, timeout: 10 * 60_000 });
const said = (result: ReturnType<typeof run>): string => {
  const lines = (result.stderr || result.stdout || "").trim().split("\n");
  return (lines.find((line) => /^\s*!|error|fatal|rejected|denied/i.test(line)) ?? lines[0] ?? "").trim().slice(0, 300);
};
const shaOf = (home: string, ref: string): string => run(home, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).stdout.trim();
const treeOf = (home: string, ref: string): string => run(home, ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`]).stdout.trim();
const holds = (home: string, ref: string, ancestor: string): boolean => run(home, ["merge-base", "--is-ancestor", ancestor, ref]).status === 0;

async function fetchBase(home: string, host: Host, integration: string): Promise<string> {
  const { remote, env } = await host.git();
  const fetched = run(home, ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${integration}:${THEIRS}/${integration}`], env);
  if (fetched.status !== 0) throw new HostProblem(`couldn't fetch ${integration} from ${host.title}: ${said(fetched)}`);
  return shaOf(home, `${THEIRS}/${integration}`);
}
async function baseThere(home: string, host: Host, integration: string): Promise<string> {
  const { remote, env } = await host.git();
  const listed = run(home, ["ls-remote", "--exit-code", remote, `refs/heads/${integration}`], env);
  if (listed.status !== 0) throw new HostProblem(`couldn't read ${integration} on ${host.title}: ${said(listed)}`);
  return listed.stdout.split(/\s/)[0] ?? "";
}

// Before a merge: what landed on the host since (a person's own pull request) comes into the team's checkout, which is
// on the integration branch and clean. What it changes of the team's own rules is judged first, before the checkout
// moves: those come in only once the operator allows that commit (`allowed`). Resolves to the host, or why nothing can merge now.
export async function catchUp(
  home: string,
  team: Team,
  { allowed, task }: { allowed: string | null; task: string | null }
): Promise<{ host: Host; ciConfig: string | null } | { problem: string }> {
  try {
    const host = await hostOf(home, team);
    const theirs = await fetchBase(home, host, team.branch);
    noteHost(team, null);
    const rules = rulesIn(home, theirs, "HEAD", allowed);
    if (rules.length) return { problem: rulesRefusal(host, team, theirs, rules, task) };
    const moved = takeIn(home, theirs, `Merge ${host.title}'s ${team.branch}`);
    return moved === null
      ? { host, ciConfig: team.merge.ci.length ? await host.ciConfig() : null }
      : { problem: `${host.title}'s ${team.branch} couldn't come into the checkout (${moved}): sort that out there, then queue the merge again` };
  } catch (error) {
    if (error instanceof HostProblem) {
      noteHost(team, error.message);
      return { problem: error.message };
    }
    throw error;
  }
}

const listed = (paths: string[]): string => `${paths.slice(0, 5).map((path) => quoted(path, 80)).join(" ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`; // prettier-ignore
export function rulesRefusal(
  host: Pick<Host, "title" | "link">,
  team: Pick<Team, "branch">,
  theirs: string,
  rules: string[],
  task: string | null
): string {
  const short = theirs.slice(0, 9);
  return `${host.title}'s ${team.branch} (${short}) changes the team's own rules (${listed(rules)}), and that didn't come from here, so none of it was taken in and nothing merges until it's settled. That's the operator's call: raise it to them on this branch's task with that commit (a6g task status ${task ?? "<its task>"} blocked --allow-commit ${team.branch}@${short} --headline "…" --recommend "…" --reason "…"), and they allow it from Waiting on you, or with a6g harness allow ${team.branch} --sha ${short} --why "…" once they've read it (${host.link(theirs)}); or somebody takes it out again there`;
}

// Brings a commit into the checkout's branch: forward where it can, a merge where the planner committed meanwhile. What
// went wrong, with the checkout as it was, or null.
export function takeIn(home: string, sha: string, message: string): string | null {
  if (holds(home, "HEAD", sha)) return null;
  if (run(home, ["merge", "--ff-only", "--quiet", sha]).status === 0) return null;
  const merged = run(home, ["merge", "--no-ff", "--no-edit", "--quiet", "-m", message, sha]);
  if (merged.status === 0) return null;
  run(home, ["merge", "--abort"]);
  return said(merged) || "git merge failed";
}

export interface Landing {
  home: string;
  team: Team;
  host: Host;
  branch: string;
  // The reviewed commit; the integration branch it was judged against; and the commit of the two merged.
  tip: string;
  before: string;
  result: string;
  task: { id: string; title: string } | null;
  // What passed here, to be said on the pull request.
  review: { by: string; note: string; risk?: string | undefined } | null;
  security: { by: string; note: string } | null;
  // Why it may no longer merge: the operator paused the team, or a reviewer changed their mind (`mark`: which verdict
  // that was, as the pull request has it), while it waited. Or null.
  halted(): Promise<{ why: string; mark?: string } | null>;
  // Where it's remembered whose requests for changes went back to the task, and what the operator was told.
  memory: string;
  say(text: string): void;
  // Something only a person can settle, for the operator; once for each `key`.
  tell(text: string): Promise<void>;
}
export type LandingOutcome =
  // `head`: the commit that was checked; `note`: anything about it worth saying.
  | { sha: string; head: string; note: string | null }
  // `back`: what the branch's task is sent back with; `sent`: to call once it was.
  | { code: 2 | 4 | 75; result: "refused" | "gate-failed" | "timed-out"; message: string; back?: string; sent?(): void };

// Words for the host's page: nobody is notified by a name in them, and no number links to an issue of theirs.
export const unlinked = (text: string): string => text.replace(/@(?=[\w-])/g, "@\u200b").replace(/#(?=\d)/g, "#\u200b");

// A check counts for a name in gate.ci only from who's expected to make it: the host's own CI, unless the entry names an
// app or asks for a commit status. The worst that any of them says is what holds: two of one name must both pass.
const counts = (host: Pick<Host, "ci">, one: CiCheck, check: Check): boolean =>
  check.name === one.name && (one.status ? check.by === null : check.by === (one.app ?? host.ci));
const ORDER = ["failed", "nothing", "running", "passed"] as const;
export function worst(host: Pick<Host, "ci">, one: CiCheck, checks: Check[]): Check | null {
  return checks
    .filter((check) => counts(host, one, check))
    .reduce<Check | null>((had, check) => (had === null || ORDER.indexOf(check.state) < ORDER.indexOf(had.state) ? check : had), null);
}

interface Memory {
  // The requests for changes that went back to the task, each with the commit that was reviewed then.
  passed: { id: string; tip: string }[];
  told: string[];
}

export async function land(ask: Landing): Promise<LandingOutcome> {
  try {
    const outcome = await landing(ask);
    noteHost(ask.team, null);
    return outcome;
  } catch (error) {
    if (error instanceof HostProblem) {
      noteHost(ask.team, error.message);
      return { code: 2, result: "refused", message: `${error.message}; ${ask.branch} wasn't merged` };
    }
    throw error;
  }
}

async function landing(ask: Landing): Promise<LandingOutcome> {
  const { home, team, host, branch, tip, before, result, task, review, security, halted, memory, say, tell } = ask;
  const integration = team.branch;
  const { title: name } = host;
  const base = shaOf(home, `${THEIRS}/${integration}`);
  const head = holds(home, tip, before) ? tip : result;
  if (!holds(home, head, base) || treeOf(home, head) !== treeOf(home, result))
    return {
      code: 2,
      result: "refused",
      message: `${branch} at ${head.slice(0, 9)} isn't what was checked here merged into ${integration}; queue it again`,
    };
  // The gate took a while: what it was to publish may not stand any more.
  const gone = await halted();
  if (gone)
    return { code: 2, result: "refused", message: `${gone.why} while ${branch} was being checked; nothing went to ${name}, and nothing was merged` };
  const source = landingBranch(branch);
  const { remote, env } = await host.git();
  // The host's checks on this commit, as last read; null while none are asked for.
  let seen = null as Check[] | null;
  // The branch is the factory's own, made again for each try.
  const pushed = run(home, ["push", "--quiet", remote, `+${head}:refs/heads/${source}`], env);
  if (pushed.status !== 0) throw new HostProblem(`couldn't push ${source} to ${name}: ${said(pushed)}`);

  const short = head.slice(0, 9);
  const ci = team.merge.ci.map((one) => `\`${one.name}\``);
  const pull = await host.pull({
    head: source,
    base: integration,
    title: unlinked(task ? `${task.title} (task ${task.id})` : branch).slice(0, 250),
    body: [
      `${unlinked(team.title)}'s \`${branch}\`${task ? `, its task ${task.id}` : ""}, reviewed at ${tip.slice(0, 9)}${head === tip ? "" : ` and merged with \`${integration}\` at ${before.slice(0, 9)}`}.`,
      `Anything Factory merges it by itself once ${ci.length ? `${ci.join(", ")} pass${ci.length === 1 ? "es" : ""} on ${short} and ` : ""}this repository's own rules allow it. Ask for changes in a review and it goes back to the team with what you say.`,
    ].join("\n\n"),
  });
  say(`${branch} is ${pull.url}, at ${short}`);

  // The factory's own rules on this commit, for the repository's to ask for, and the verdicts for a person to read: said
  // only right before a merge, once all the rest holds, so none stands there while it could still be taken back.
  const marked = new Set<string>();
  let vouched = false;
  const vouch = async (): Promise<void> => {
    const mark = async (as: string, says: string): Promise<void> => {
      marked.add(as);
      await host.mark(head, as, says);
    };
    if (team.gate.full) await mark("a6g/gate", "The team's own gate passed on this commit");
    for (const [as, did, verdict] of [
      ["review", "approved", review],
      ["security", "passed", security],
    ] as const) {
      // prettier-ignore
      if (!verdict) continue;
      const risk = "risk" in verdict && verdict.risk ? `, risk ${verdict.risk}` : "";
      await mark(`a6g/${as}`, `${did[0]?.toUpperCase()}${did.slice(1)} by the ${verdict.by}${risk}`);
      const words = verdict.note ? `\n\n${unlinked(verdict.note)}` : "";
      await host.comment(pull, head, as, `**The team's ${verdict.by} ${did} this** (${tip.slice(0, 9)}).${words}`);
    }
    vouched = true;
  };
  // Stopped meanwhile: a verdict that went is taken back there too.
  const stopped = async (): Promise<LandingOutcome | null> => {
    const stop = await halted();
    if (!stop) return null;
    let kept = "";
    if (stop.mark && marked.has(stop.mark)) {
      const back = await host.unmark(head, stop.mark, "Taken back").catch(() => false);
      if (!back) kept = `. ${name} still shows ${stop.mark} as passed on ${short}, so nobody should merge it there by hand`;
    }
    return { code: 2, result: "refused", message: `${stop.why} while ${branch} waited on ${name}; nothing was merged (${pull.url})${kept}` };
  };

  // Another program's answer can be late or lost, and a look that fails is made again: a merge isn't given up for one.
  const deadline = Date.now() + (Number(process.env.A6G_HOST_WAIT_MIN) || team.merge.waitMin) * 60_000;
  let waiting = "";
  let lost = 0;
  // Whether the host was asked to merge. From then on only its integration branch says whether it did.
  let asked = false;
  for (let look = 0; ; look++) {
    if (look) await pause(pollMs());
    try {
      const outcome = await onceMore();
      if (outcome) return outcome;
      lost = 0;
    } catch (error) {
      if (!(error instanceof HostProblem)) throw error;
      lost++;
      if (!asked && (look === 0 || lost >= 8)) throw error;
      waiting = error.message;
      if (lost >= 8) break;
    }
    if (Date.now() + pollMs() > deadline) break;
  }
  if (asked) {
    const found = await landedYet();
    if (found) return found;
  }
  const unknown = seen ? team.merge.ci.filter((one) => !worst(host, one, seen ?? [])) : [];
  if (!unknown.length)
    return {
      code: 75,
      result: "timed-out",
      message: `after ${team.merge.waitMin} min ${waiting}; nothing was merged, queue ${branch} again (${pull.url})`,
    };
  // One of that name that doesn't count, and the names there are: someone else's words.
  const others = [...new Set((seen ?? []).filter((check) => !check.name.startsWith("a6g/")).map((check) => quoted(check.name, 80)))];
  const wrong = unknown.flatMap((one) => {
    const makers = [...new Set((seen ?? []).filter((check) => check.name === one.name).map((check) => (check.by === null ? "a commit status" : `made by ${quoted(check.by, 60)}`)))]; // prettier-ignore
    return makers.length ? [`"${one.name}" is there as ${makers.join(" and ")}, which doesn't count until gate.ci says so`] : [];
  });
  return {
    code: 2,
    result: "refused",
    message: `${name} ran no check named ${unknown.map((one) => `"${one.name}"`).join(" or ")} on ${short} in ${team.merge.waitMin} min${others.length ? ` (it ran ${others.slice(0, 12).join(", ")})` : ""}; nothing was merged. ${wrong.length ? `${wrong.join("; ")} (docs/connections.md)` : `team.json gate.ci takes the names as ${name} shows them`}: ${pull.url}`,
  };

  // Whether the merge that was asked for is in the integration branch after all: what came of it, or null when it isn't.
  async function landedYet(): Promise<LandingOutcome | null> {
    try {
      const now = await baseThere(home, host, integration);
      if (now === base) return null;
      await fetchBase(home, host, integration);
      return holds(home, now, head) ? await after({ home, host, integration, head, source, landed: now, note: null }) : null;
    } catch (error) {
      if (!(error instanceof HostProblem)) throw error;
      return {
        code: 75,
        result: "timed-out",
        message: `${name} was asked to merge ${pull.url}, and whether it did isn't known: ${error.message}. Queue ${branch} again: if it landed, that finds it`,
      };
    }
  }

  // One look at the host: what came of it, or null while there's something to wait for.
  async function onceMore(): Promise<LandingOutcome | null> {
    const now = await baseThere(home, host, integration);
    if (now !== base) {
      await fetchBase(home, host, integration);
      // The merge whose answer never came, or a person's own.
      if (holds(home, now, head)) {
        // Only for what's said of it: it's merged, whether or not that can be asked just now.
        const stop = await halted().catch((error: unknown) => {
          if (error instanceof HostProblem) return null;
          throw error;
        });
        const early = asked ? [] : [await mergedEarly(host, team, [head]), stop && `after ${stop.why}`].filter(Boolean);
        return await after({ home, host, integration, head, source, landed: now, note: early.length ? `someone merged it there ${early.join(", and ")}` : null }); // prettier-ignore
      }
      return {
        code: 75,
        result: "timed-out",
        message: `${integration} moved on ${name} while ${branch} was being checked, so what was checked isn't what would land; nothing was merged, queue it again`,
      };
    }
    const stop = await stopped();
    if (stop) return stop;
    const objections = await host.objections(pull);
    const waitsFor = await answered(objections);
    if (typeof waitsFor !== "string") return waitsFor;
    if (team.merge.ci.length) seen = await host.checks(head);
    const each = team.merge.ci.map((one) => ({ one, check: worst(host, one, seen ?? []) }));
    const failed = each.flatMap(({ check }) => (check?.state === "failed" ? [check] : []));
    if (failed.length) {
      const words: string[] = [];
      for (const check of failed) {
        const said = await host.why(check).catch((error: Error) => `(its words couldn't be read: ${error.message})`);
        words.push(...asData(`${name}'s`, `"${check.name}" on ${short}: ${check.said}`, said));
      }
      const names = failed.map((check) => `"${check.name}"`).join(" and ");
      const where = failed[0]?.url ?? pull.url;
      return {
        code: 4,
        result: "gate-failed",
        message: `${names} fail${failed.length === 1 ? "s" : ""} on ${name} for ${branch} at ${short}; nothing was merged. ${where}`,
        back: [
          `${names} failed on ${name}, on the commit that would have landed (${short}, ${where}). Put it right on the same branch and submit; if it isn't this change's doing, say so when you submit.`,
          ...words,
        ].join("\n"),
      };
    }
    const empty = each.flatMap(({ check }) => (check?.state === "nothing" ? [check] : []));
    if (empty.length)
      return {
        code: 2,
        result: "refused",
        message: `${empty.map((check) => `"${check.name}" was ${check.said}`).join(", ")} on ${short}, so it checked nothing; nothing was merged. Run it again on ${name}, then queue ${branch} again: ${pull.url}`,
      };
    const open = each.flatMap(({ one, check }) => (check?.state === "passed" ? [] : [`"${one.name}" ${check ? `is ${check.said}` : "hasn't started"}`]));
    if (waitsFor) open.push(waitsFor);
    if (open.length) {
      waiting = open.join(", ");
      return null;
    }
    // Reading all that took a while, too: once more, right before the one thing here that can't be taken back.
    const late = await stopped();
    if (late) return late;
    if (!vouched) await vouch();
    asked = true;
    const landed = await host.merge(pull, {
      sha: head,
      title: `Merge ${branch} into ${integration}`,
      message: `${pull.url}\nReviewed at ${tip}, checked at ${head}.`,
    });
    if ("sha" in landed) return await after({ home, host, integration, head, source, landed: landed.sha, note: null });
    // Somebody else may have, in the same moment.
    if ("refused" in landed) return (await landedYet()) ?? { code: 2, result: "refused", message: `${name} didn't merge ${pull.url}: ${landed.refused}` };
    waiting = `${name} doesn't allow it yet: ${landed.wait}`;
    return null;
  }

  // What people asked to be changed there. About this work, and new: it goes back to the task with their words. Passed on
  // before, or about an earlier commit: it was answered by the commits since, and what's left is for that person to look
  // again, which no round of the team's could do for them. Resolves to whom it waits for, "" for nobody.
  async function answered(objections: Objection[]): Promise<LandingOutcome | string> {
    const known = readJson<Memory>(memory, { passed: [], told: [] });
    // One that's gone may come again.
    const still = (id: string): boolean => objections.some((one) => one.id === id);
    const had = known.passed.filter(({ id }) => still(id));
    const told = known.told.filter(still);
    const about = (one: Objection): boolean => one.about === null || one.about === head || one.about === tip || holds(home, one.about, tip);
    const fresh = objections.filter((one) => !had.some(({ id }) => id === one.id) && about(one));
    if (had.length !== known.passed.length || told.length !== known.told.length) writeJson(memory, { passed: had, told });
    if (fresh.length)
      return {
        code: 2,
        result: "refused",
        message: `changes were asked for on ${pull.url}; nothing was merged`,
        back: [
          `Changes were asked for on ${name}, on ${pull.url}:`,
          ...asData("their", "the review", fresh.map((one) => `${one.who}: ${one.says}`).join("\n\n")),
        ].join("\n"),
        sent: () => writeJson(memory, { told, passed: [...had, ...fresh.map(({ id }) => ({ id, tip }))] }),
      };
    const who = objections.map((one) => quoted(one.who, 60));
    if (objections.some((one) => had.some(({ id, tip: then }) => id === one.id && then === tip)))
      return {
        code: 2,
        result: "refused",
        message: `${who.join(" and ")} asked for changes on ${pull.url}, the task has their words, and ${branch} hasn't changed since; nothing was merged`,
      };
    const untold = objections.filter((one) => !told.includes(one.id));
    if (untold.length) {
      const says = untold.map((one) => {
        const answeredSince = had.some(({ id }) => id === one.id);
        return `${quoted(one.who, 60)} asked for changes to an earlier commit${answeredSince ? ", which the team has answered since" : `, which it isn't at any more: ${quoted(one.says, 300)}`}`;
      });
      await tell(
        `${pull.url} waits for a person, not for the team. ${says.join("; ")}. It lands once they approve it as it is now, or their review is dismissed.`
      );
      writeJson(memory, { passed: had, told: [...told, ...untold.map(({ id }) => id)] });
    }
    return who.length ? `${who.join(" and ")} asked for changes to an earlier commit and ${who.length === 1 ? "hasn't" : "haven't"} looked again` : "";
  }
}

// What the team's checks said of a commit that a person merged: null where they had all passed on one of these.
export async function mergedEarly(host: Host, team: Team, commits: string[]): Promise<string | null> {
  if (!team.merge.ci.length) return null;
  const HOW = { failed: "had failed", nothing: "had checked nothing", running: "hadn't finished", passed: "had passed" };
  let found: string | null = null;
  try {
    for (const commit of commits) {
      const checks = await host.checks(commit);
      const open = team.merge.ci.flatMap((one) => {
        const { state } = worst(host, one, checks) ?? {};
        return state === "passed" ? [] : [`"${one.name}" ${state ? HOW[state] : "hadn't started"}`];
      });
      if (!open.length) return null;
      found ??= `when ${open.join(" and ")}`;
    }
  } catch (error) {
    if (!(error instanceof HostProblem)) throw error;
    return `and what its checks said couldn't be read (${error.message})`;
  }
  return found;
}

// A new lead, before it acts (lib/takeover.ts): the pull requests the one before had open lose their branches, so a
// merge it asks for late has nothing to merge. Each is made again when its branch is next merged. Resolves to why it
// couldn't, or null.
export async function withdrawLandings(home: string, team: Team): Promise<string | null> {
  try {
    const host = await hostOf(home, team);
    const { remote, env } = await host.git();
    const listed = run(home, ["ls-remote", "--refs", remote, `refs/heads/${landingBranch(team.branchPrefix)}/*`], env);
    if (listed.status !== 0) return `couldn't list ${host.title}'s branches: ${said(listed)}`;
    const refs = listed.stdout.split("\n").flatMap((line) => line.split("\t")[1] ?? []);
    if (!refs.length) return null;
    const gone = run(home, ["push", "--quiet", remote, ...refs.map((ref) => `:${ref}`)], env);
    return gone.status === 0 ? null : `couldn't withdraw the pull requests open on ${host.title}: ${said(gone)}`;
  } catch (error) {
    if (error instanceof HostProblem) return error.message;
    throw error;
  }
}

// It landed: the host's integration branch comes here, and what it holds is held against what was checked.
async function after(ask: {
  home: string;
  host: Host;
  integration: string;
  head: string;
  source: string;
  landed: string;
  note: string | null;
}): Promise<LandingOutcome> {
  const { home, host, integration, head, source, landed } = ask;
  const notes = ask.note ? [ask.note] : [];
  try {
    await fetchBase(home, host, integration);
    // Anything pushed there in the moment between the last look and the merge is in what landed, unchecked: said plainly.
    if (!holds(home, landed, head)) notes.push(`${host.title} landed it as another commit than the one that was checked (is it set to squash or rebase?)`);
    else if (treeOf(home, landed) !== treeOf(home, head))
      notes.push(`${integration} moved on ${host.title} in the same moment, so what landed holds more than what was checked`);
    const { remote, env } = await host.git();
    // Tidying only: some hosts have deleted it already.
    run(home, ["push", "--quiet", remote, `:refs/heads/${source}`], env);
  } catch (error) {
    notes.push((error as Error).message);
  }
  return { sha: landed, head, note: notes.join("; ") || null };
}

// A branch whose commit is on the host's integration branch already: the merge that brought it, or null. A person
// merged its pull request there, or the machine stopped between the host's merge and the record of it here. `as`: the
// branch that merge says it's of, where it does.
export const mergedThere = (home: string, integration: string, tip: string): Merged | null => mergedInto(home, `${THEIRS}/${integration}`, tip);
// The same of any ref that has the integration branch.
export interface Merged {
  sha: string;
  as: string | null;
}
export function mergedInto(home: string, ref: string, tip: string): Merged | null {
  const merges = run(home, ["log", "--merges", "--reverse", "--format=%H %P%x09%s", `${tip}..${ref}`]).stdout.trim();
  for (const line of merges ? merges.split("\n") : []) {
    const [commits = "", words = ""] = line.split("\t");
    const [sha = "", , ...brought] = commits.split(" ");
    if (!brought.includes(tip)) continue;
    const as = /(?:^|[\s/'"])land\/([\w./-]+)/.exec(words)?.[1] ?? /^Merge ([\w./-]+) into /.exec(words)?.[1] ?? null;
    return { sha, as };
  }
  return null;
}
