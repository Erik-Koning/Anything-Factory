// The factory's own jobs for getting an app to people (lib/handoffs.ts JOBS): each is started by the dispatcher as a
// team's step is, runs by itself, and ends with a line on how it went. One that fails says so in its record, is tried
// again a set number of times, and then someone is told (lib/dispatch.ts next).
import { join } from "node:path";
import type { StepJob } from "../steps.ts";
import { committedRelease, type ReleaseRules } from "./config.ts";
import { agreedPart, type Held, JOB, missingWords, openSecrets, runHeld } from "./run.ts";
import type { Store } from "../tasks/store.ts";
import { writeEvidence } from "../evidence.ts";
import { messageOperator } from "../dispatcher.ts";
import { alone } from "../lock.ts";
import { withCopy } from "../steps.ts";
import { stateDir } from "../paths.ts";
import { git, hash, readJson, writeJson } from "../util.ts";
import { fileDeadCode } from "../dead-code.ts";
import { fileFlags } from "../flags.ts";
import { fileUpdates } from "../updates.ts";
import { faults } from "./faults.ts";
import { takeIn, tookWords } from "./intake.ts";
import { itemsIn } from "./items.ts";
import { previewRules } from "./layer.ts";
import { rehearseRestore, rehearseRollback } from "./rehearse.ts";
import { type Place, putUp, showOnTask, takeDown, type Went } from "./preview-jobs.ts";
import { readPreview } from "./previews.ts";

const words = (went: Went): string => (went.ok ? went.said : `failed: ${went.why}`);
const wentAs = (said: string): Went => (said.startsWith("failed: ") ? { ok: false, why: said.slice(8) } : { ok: true, said });

// How the scheduled ones last went. Each has its next turn, so one that fails isn't tried over and over; the operator,
// whose commands they are, hears when it starts failing and when what's wrong changes, and not at every turn.
export interface LastRun {
  ok: boolean;
  said: string;
  at: string;
  since: string;
}
const lastFile = (home: string): string => join(stateDir(home), "release-jobs.json");
export const lastRuns = (home: string): Record<string, LastRun> => readJson<Record<string, LastRun>>(lastFile(home), {});
function minded({ home, run }: Place, job: string, went: Went): Went {
  const said = went.ok ? went.said : went.why;
  const at = new Date().toISOString();
  // Two jobs may end at once, and each keeps its own line of the one file.
  const was = alone(join(stateDir(home), ".release-jobs"), () => {
    const all = lastRuns(home);
    const before = all[job];
    const now: LastRun = { ok: went.ok, said: said.slice(0, 600), at, since: before?.ok === went.ok ? before.since : at };
    writeJson(lastFile(home), { ...all, [job]: now });
    return before;
  });
  // Numbers and times change at every turn; what's wrong doesn't.
  const kind = (text: string): string => text.replace(/[0-9a-f]{7,}|\d+/g, "#");
  if (!went.ok && !(was && !was.ok && kind(was.said) === kind(said.slice(0, 600))))
    messageOperator(
      run,
      `job:${job}:${hash(kind(said))}`,
      `# It didn't work: ${job}\n\n${said}\n\nIt's tried again at its next turn, and you hear again only if something else goes wrong. a6g release says how it stands.\n`
    );
  return went;
}
const shown = (home: string, line: string, ok: boolean, what: string): void =>
  writeEvidence(home, { line, ok, what, at: new Date().toISOString(), commit: null, by: "a6g release" });

// As much as it may print, far more than MOST.items of the longest items come to.
const COLLECTED = 16 * 1024 * 1024;
// Reads what came back, with the script as the operator last agreed to it: it's given real keys and reads real data.
async function collect(place: Place, store: Store): Promise<Went> {
  const { home, run, team } = place;
  const agreed = agreedPart(place, "collect");
  if ("why" in agreed) return { ok: false, why: `collect: ${agreed.why}` };
  const { rules } = agreed;
  const { values, missing } = await openSecrets(run, team.name, rules.secrets);
  if (missing.length) return { ok: false, why: `collect: ${missingWords(team.name, missing)}` };
  const ran = await withCopy(home, { sha: agreed.commit, trusted: null, programs: [] }, async (copy): Promise<Held> =>
    typeof copy === "string"
      ? runHeld(home, copy, rules.run, { limits: rules, env: { A6G_PLACE: "production", A6G_SHA: agreed.commit }, values, real: true, most: COLLECTED })
      : { ok: false, said: copy.why, out: "", code: null, timedOut: false }
  );
  // Nothing of a run that failed is taken: what it gave is there the next time, each with its own id.
  if (!ran.ok) {
    shown(home, "errors", false, `what came back couldn't be read: ${ran.said}`);
    return { ok: false, why: `collect: ${ran.said}` };
  }
  // Its standard output alone: a warning in the middle of a line would break it.
  const printed = ran.stdout ?? ran.out;
  const { items, wrong, others } = itemsIn(ran.cut ? printed.slice(printed.indexOf("\n") + 1) : printed);
  const took = await takeIn(place, items, store);
  if (wrong.length && !items.length)
    return { ok: false, why: `collect: nothing it printed could be taken: ${[...new Set(wrong)].slice(0, 3).join("; ")}` };
  const all = faults(home);
  const seen = (kind: string): number => all.filter((f) => f.kind === kind).length;
  shown(
    home,
    "errors",
    seen("error") > 0,
    seen("error")
      ? `the live app's errors are read every ${rules.every}: ${seen("error")} different so far, ${all.filter((f) => f.kind === "error").reduce((sum, f) => sum + f.count, 0)} in all`
      : `the live app's errors are read every ${rules.every}, and none has come yet: cause one, and see it arrive`
  );
  if (seen("uptime")) shown(home, "monitoring", true, `you were told when the app was down: ${seen("uptime")} times`);
  const said = tookWords(took, { wrong, others });
  if (!ran.cut) return { ok: true, said };
  const lost = `it printed more than the ${COLLECTED / 1024 / 1024} MB read at once, and the first ${Math.ceil(ran.cut / 1024)} KB are lost: have it print less at a time`;
  return { ok: false, why: `collect: ${lost}. Of the rest: ${said}` };
}

export async function runJob(place: Place, job: StepJob, store: Store): Promise<string> {
  const { home, team } = place;
  // What a job does is what's committed on the integration branch, whatever the checkout says.
  let rules: ReleaseRules | null = null;
  if (/preview|collect|rehearse/.test(job.own ?? ""))
    try {
      rules = committedRelease(home, team.branch);
    } catch (error) {
      return `failed: ${((error as { problems?: string[] }).problems ?? [(error as Error).message]).join("; ")}`;
    }
  const previews = previewRules(home, team, rules);
  switch (job.own) {
    case "make preview": {
      if (!previews || !job.preview) return "nothing to do: the team has no previews now";
      const sha = job.sha ?? git(home, "rev-parse", team.branch);
      const went = await putUp(place, previews, rules?.production ?? null, {
        name: job.preview,
        branch: job.branch,
        task: job.task,
        cycle: job.cycle ?? null,
        sha,
      });
      if (went.ok) shown(home, "previews", true, `${job.branch ?? "the last cycle"} was put up at ${sha.slice(0, 9)}, and answered well there`);
      if (went.ok && went.url) await showOnTask(store, job.task, { url: went.url, sha });
      return words(went);
    }
    case "remove preview": {
      if (!job.preview) return "nothing to do";
      const task = readPreview(home, job.preview)?.task ?? null;
      const went = await takeDown(place, rules?.preview ?? null, job.preview);
      if (went.ok) await showOnTask(store, task, null);
      return words(went);
    }
    case "collect":
      return rules?.collect ? words(minded(place, JOB.collect, await collect(place, store))) : "nothing to do: release.json collects nothing now";
    case "rehearse restore": {
      if (!rules?.backup) return "nothing to do: release.json has no backup now";
      const went = await rehearseRestore(place);
      if (went.evidence) shown(home, "backups", went.evidence.ok, went.evidence.what);
      return words(minded(place, JOB.restore, went));
    }
    case "rehearse rollback": {
      if (!previews) return "nothing to do: the team has no previews now";
      const went = await rehearseRollback(place, previews, rules?.production ?? null);
      if (went.evidence) shown(home, "rollback", went.evidence.ok, went.evidence.what);
      return words(minded(place, JOB.rollback, went));
    }
    case "file flags":
      return words(minded(place, "filing flags past their day", wentAs(await fileFlags(home, team, store))));
    case "file updates":
      return words(minded(place, "filing package updates", wentAs(await fileUpdates(home, team, store))));
    case "file dead code":
      return words(minded(place, "filing code nothing uses", wentAs(await fileDeadCode(home, team, store))));
    default:
      return `failed: the factory has no job "${job.own}"`;
  }
}
