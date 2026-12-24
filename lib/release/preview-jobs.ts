// Putting a preview up and taking it down (lib/release/previews.ts says when), each as a job of its own or, for a
// removal, by the operator's hand (a6g release down).
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UNSIGNED } from "../attest.ts";
import { type LoadedTeam, NO_PREVIEWS } from "../config.ts";
import { reallyInside } from "../inside.ts";
import { acquireSlot } from "../lock.ts";
import { withCopy } from "../steps.ts";
import type { Store } from "../tasks/store.ts";
import { update } from "../tasks/store.ts";
import { git, gitOk, hash } from "../util.ts";
import { committedRelease, isUrl, type PreviewRules, type ReleaseRules } from "./config.ts";
import { forgetPreview, knownPreview, type Preview, readPreview, writePreview } from "./previews.ts";
import { answering, missingWords, openSecrets, runHeld, secretsAt } from "./run.ts";
import { runsOf } from "./scripts.ts";

export interface Place {
  home: string;
  run: string;
  team: LoadedTeam;
}
export type Went = { ok: true; said: string } | { ok: false; why: string };
const ANSWER_MIN = 3;

// Two at once about one preview would leave whichever ended last.
async function holding<T>({ run }: Place, name: string, waitMin: number, use: () => Promise<T>): Promise<T | null> {
  const release = await acquireSlot([join(run, `.preview-${name}.lock`)], { waitMin, holder: "preview", pollMs: 500 });
  if (!release) return null;
  try {
    return await use();
  } finally {
    release();
  }
}

const lastUrl = (out: string): string | null =>
  out
    .match(/https?:\/\/[^\s"'<>)\]]+/g)
    ?.at(-1)
    ?.replace(/[.,;:]+$/, "") ?? null;
export const at = (url: string, path: string): string => `${url.replace(/\/+$/, "")}${path}`;
const hostOf = (address: string | null | undefined): string | null => (address && isUrl(address) ? new URL(address).host : null);

const envOf = (p: Pick<Preview, "name" | "branch" | "task" | "sha">, more: Record<string, string> = {}): Record<string, string> => ({
  A6G_PLACE: p.name,
  A6G_SHA: p.sha,
  A6G_BRANCH: p.branch ?? "",
  A6G_TASK: p.task ?? "",
  ...more,
});

const PACKAGE = /(?:^|\/)package\.json$/;
// A package.json has the branch's packages in it too, which its own lockfile goes with: only what it runs is replaced.
function scriptsFrom(home: string, ref: string, copy: string, path: string): boolean {
  const at = join(copy, path);
  try {
    if (!reallyInside(copy, at) || !lstatSync(at).isFile()) return false;
    const theirs = JSON.parse(git(home, "show", `${ref}:${path}`)) as { scripts?: object };
    writeFileSync(at, `${JSON.stringify({ ...(JSON.parse(readFileSync(at, "utf8")) as object), scripts: theirs.scripts ?? {} }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}
// Runs `command` for a preview in a copy of its commit, its scripts from the integration branch.
export async function runFor(
  { home, run, team }: Place,
  preview: Pick<Preview, "name" | "branch" | "task" | "sha">,
  rules: PreviewRules,
  command: string,
  more: Record<string, string> = {}
): Promise<{ ok: boolean; said: string; out: string }> {
  const not = (said: string): { ok: false; said: string; out: string } => ({ ok: false, said, out: "" });
  const { values, missing } = await openSecrets(run, team.name, rules.secrets);
  if (missing.length) return not(missingWords(team.name, missing));
  const { files, unsure } = runsOf(home, team.branch, [command]);
  if (unsure.length)
    return not(
      `which script it runs can't be told (${unsure.join("; ").slice(0, 200)}), so a branch could bring its own: name a file of the repository in release.json`
    );
  // With members in containers only what's merged runs here: one from before that was turned on is still taken down.
  const theirs = !team.sandbox && gitOk(home, "cat-file", "-e", `${preview.sha}^{commit}`);
  const sha = theirs ? preview.sha : git(home, "rev-parse", team.branch);
  const [packages, programs] = [files.filter((path) => PACKAGE.test(path)), files.filter((path) => !PACKAGE.test(path))];
  return withCopy(home, { sha, trusted: team.branch, programs }, async (copy) => {
    if (typeof copy !== "string") return not(copy.why);
    const without = packages.find((path) => !scriptsFrom(home, team.branch, copy, path));
    if (without) return not(`the branch has no ${without} the scripts of ${team.branch} could go in`);
    return runHeld(home, copy, command, { limits: rules, env: envOf(preview, more), values });
  });
}

// What a preview is made and taken down with: the file's part, the scripts it runs and its secrets, as they are now. One
// that couldn't be made is tried again once any of it changes (previews.ts previewDues).
export function previewSetup({ home, run, team }: Place): string {
  try {
    const rules = committedRelease(home, team.branch)?.preview;
    if (!rules) return "";
    const { files } = runsOf(home, team.branch, [rules.make, rules.remove]);
    const scripts = files.length ? git(home, "ls-tree", team.branch, "--", ...files) : "";
    return hash(JSON.stringify(rules), scripts, ...secretsAt(run, rules.secrets)).slice(0, 8);
  } catch {
    return "";
  }
}

// Waits for an address to answer, a moment at a time.
export async function untilAnswers(url: string, shows: { url: string; sha: string } | null, min: number): Promise<string | null> {
  for (const end = Date.now() + min * 60_000; ;) {
    const wrong = await answering(url, shows, 5000);
    if (!wrong || Date.now() > end) return wrong;
    await new Promise((done) => setTimeout(done, 1000));
  }
}

export async function putUp(
  place: Place,
  rules: PreviewRules,
  production: ReleaseRules["production"],
  what: Pick<Preview, "name" | "branch" | "task" | "cycle" | "sha">,
  { answerMin = ANSWER_MIN }: { answerMin?: number } = {}
): Promise<Went & { url?: string }> {
  const { home, team } = place;
  if (team.sandbox) return { ok: false, why: NO_PREVIEWS };
  const went = await holding(place, what.name, rules.timeLimitMin, async () => {
    const preview: Preview = {
      ...what,
      url: null,
      state: "making",
      at: new Date().toISOString(),
      rules: git(home, "rev-parse", team.branch),
    };
    // Written before anything runs: one cut off half way is still known about, and taken down.
    writePreview(home, team, preview);
    const fail = (why: string): Went => {
      writePreview(home, team, { ...preview, state: "failed", why });
      return { ok: false, why };
    };
    const ran = await runFor(place, preview, rules, rules.make);
    if (!ran.ok) return fail(`preview.make: ${ran.said}`);
    const url = rules.url ? rules.url.replaceAll("{preview}", preview.name) : lastUrl(ran.out);
    if (!url || !isUrl(url)) return fail("preview.make printed no address, and preview.url gives none");
    const real = [hostOf(production?.health), hostOf(production?.shows), production?.name];
    if (real.includes(hostOf(url) ?? "")) return fail(`preview.make says it's at ${url}, which is production's address`);
    const wrong = await untilAnswers(at(url, rules.health), rules.shows ? { url: at(url, rules.shows), sha: preview.sha } : null, answerMin);
    if (wrong) return fail(`it was put up, and isn't well: ${wrong}`);
    writePreview(home, team, { ...preview, state: "up", url });
    return { ok: true, said: `up at ${url}`, url } as Went & { url: string };
  });
  return went ?? { ok: false, why: "another job held it all the time this one could wait" };
}

// The rules a preview is taken down by: the file's as it is now, so an old command that was wrong is mended there, or,
// once it has none, as it was on the integration branch when this one was made.
function rulesFor({ home, team }: Place, now: PreviewRules | null, preview: Preview): PreviewRules | null {
  if (now) return now;
  if (!/^[0-9a-f]{40,64}$/.test(preview.rules ?? "") || !gitOk(home, "merge-base", "--is-ancestor", preview.rules, team.branch)) return null;
  try {
    return committedRelease(home, preview.rules)?.preview ?? null;
  } catch {
    return null;
  }
}
// `asked`: the operator named it themselves, so its record needn't be one this machine signed.
export async function takeDown(place: Place, now: PreviewRules | null, name: string, { asked = false } = {}): Promise<Went> {
  const { home, team } = place;
  const went = await holding(place, name, 15, async (): Promise<Went> => {
    const preview = readPreview(home, name);
    if (!preview) return { ok: true, said: "it was down already" };
    const rules = rulesFor(place, now, preview);
    const own = asked || knownPreview(team, preview);
    const ran = !own
      ? { ok: false, said: `its record ${UNSIGNED}: if it's yours, a6g release down ${name} --team ${team.name}` }
      : rules
        ? await runFor(place, preview, rules, rules.remove)
        : { ok: false, said: "release.json says nothing of previews any more, so nothing says how: a6g release down takes --gone once it is" };
    const stillThere =
      ran.ok && preview.url && rules?.shows
        ? (await answering(at(preview.url, rules.health), { url: at(preview.url, rules.shows), sha: preview.sha }, 5000)) === null
        : false;
    if (ran.ok && !stillThere) {
      forgetPreview(home, name);
      return { ok: true, said: "taken down" };
    }
    const why = stillThere ? `preview.remove said it was done, and ${preview.url} still shows it` : `preview.remove: ${ran.said}`;
    if (own) writePreview(home, team, { ...preview, state: "stuck", why });
    return { ok: false, why };
  });
  return went ?? { ok: false, why: "another job held it all the time this one could wait" };
}

// Its address on its task, or none once it's down. A task that has moved to another commit since keeps its own.
export async function showOnTask(store: Store, id: string | null, preview: { url: string; sha: string } | null): Promise<void> {
  if (!id || !(await store.tasks.get(id))) return;
  await update(store.tasks, id, (t) => ({ ...t, preview: preview ? { ...preview, at: new Date().toISOString() } : null }));
}
