// The app as it was at a case's commit, running, for a walker on the test bench (lib/bench.ts): the case's code in an
// environment of its own, as a branch gets one (lib/branch-env.ts), and a browser to use it in.
//
// The commit is long merged, and an environment is only for a branch that isn't: so it gets a commit of its own on top
// of it, with nothing in it, on a branch of the bench's that goes when the walk is over.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alone, bringDown, bringUp, branchEnvs, type BranchEnv, EnvProblem, filled, forgetMigrations, type Place } from "./branch-env.ts";
import { pagePlan, readHarness } from "./harness.ts";
import { FACTORY_ROOT } from "./paths.ts";
import { answers, git, gitOk, writeJson } from "./util.ts";
import { type Device, DEVICES } from "./walks.ts";

const BRANCHES = "a6g-bench/";
const HOLDER = "the test bench";
const LOCK_MIN = 10;
const ANSWER_MS = 120_000;

// Why this team's cases can't run as apps, or null. `app`: what bench.json says of where the app answers.
export function noApp({ team }: Pick<Place, "team">, app: string | undefined): string | null {
  const spec = team.environment.perBranch;
  if (!spec?.compose && !spec?.script)
    return "a walker needs the app running, and nothing here can run a case's: this team gives branches no environment of their own (team.json environment.perBranch, docs/branch-environments.md)";
  if (!app && spec.ports.length !== 1)
    return `where does the app answer? environment.perBranch has ${spec.ports.length ? `the ports ${spec.ports.join(", ")}` : "no ports"}: say it in .a6g/bench.json, as "app": "http://localhost:\${${spec.ports[0] ?? "APP_PORT"}}"`;
  const unknown = [...(app ?? "").matchAll(/\$\{(\w+)\}/g)].map(([, name = ""]) => name).find((name) => !spec.ports.includes(name));
  return unknown ? `bench.json "app": ${unknown} isn't one of environment.perBranch.ports` : null;
}
export const addressOf = (env: Pick<BranchEnv, "ports">, app: string | undefined): string =>
  app ? filled(app, env.ports) : `http://localhost:${Object.values(env.ports)[0]}`;

const benchBranches = (home: string): string[] =>
  git(home, "for-each-ref", "--format=%(refname:lstrip=2)", `refs/heads/${BRANCHES}`).split("\n").filter(Boolean);
const removeBranch = (home: string, branch: string): void => {
  git(home, "update-ref", "-d", `refs/heads/${branch}`);
  forgetMigrations(home, branch);
};

export interface RunningCase {
  // An empty folder, for the walker's own pictures: nothing of the code is in it.
  dir: string;
  app: string;
  remove(): Promise<void>;
}
export async function runningCase(
  place: Place,
  { commit, name, app, say }: { commit: string; name: string; app: string | undefined; say: (text: string) => void }
): Promise<RunningCase> {
  const { home, run } = place;
  if (!gitOk(home, "rev-parse", "--verify", "--quiet", `${commit}^{commit}`)) throw new EnvProblem(`${commit.slice(0, 9)} isn't in ${home}`);
  const branch = `${BRANCHES}${name}`;
  const up = async (): Promise<BranchEnv> => {
    // Left by a run that was cut off, once its environment's time was up.
    for (const old of benchBranches(home)) if (!branchEnvs(run).some((env) => env.branch === old)) removeBranch(home, old);
    const as = ["-c", "user.name=a6g bench", "-c", "user.email=bench@localhost"];
    const sha = git(home, ...as, "commit-tree", `${commit}^{tree}`, "-p", commit, "-m", `The test bench: ${name}, as it was`);
    git(home, "update-ref", `refs/heads/${branch}`, sha);
    return bringUp(place, branch, say, { here: true });
  };
  const root = realpathSync(mkdtempSync(join(tmpdir(), "a6g-bench-")));
  const remove = async (): Promise<void> => {
    rmSync(root, { recursive: true, force: true });
    const down = await alone(home, HOLDER, LOCK_MIN, async () => {
      await bringDown(place, branch);
      return true;
    });
    // Its branch stays while it's up, so the watchdog still knows it for one and takes it down when its time is up.
    if (down) removeBranch(home, branch);
    else say(`${name}'s environment is still up: a6g env down --branch ${branch}`);
  };
  try {
    const env = await alone(home, HOLDER, LOCK_MIN, up);
    if (!env) throw new EnvProblem("another environment here is still going up or down: try again when it has");
    const at = addressOf(env, app);
    const until = Date.now() + ANSWER_MS;
    while (!(await answers(`any:${at}`))) {
      if (Date.now() > until) throw new EnvProblem(`the app came up, and nothing answers at ${at} after ${ANSWER_MS / 1000} seconds`);
      await new Promise((done) => setTimeout(done, 1000));
    }
    const dir = join(root, "walk");
    mkdirSync(dir);
    return { dir, app: at, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}

// --- The browser -----------------------------------------------------------------------------------------------------

// What a person does in a browser, of what Playwright's own server offers. The rest runs code in the page or shows what
// no person sees (its requests, its console), or takes files.
export const BROWSER_TOOLS = [
  "navigate",
  "navigate_back",
  "snapshot",
  "find",
  "click",
  "hover",
  "type",
  "fill_form",
  "select_option",
  "press_key",
  "handle_dialog",
  "wait_for",
  "tabs",
  "take_screenshot",
].map((name) => `mcp__app__browser_${name}`);

// The servers a walker's session is given: the factory's own browser, as big as the device. The team's own app is kept
// from it: that one has the fix. In `dir`'s parent, where the walker can't read.
export function browserServers(place: Pick<Place, "home" | "team">, dir: string, device: Device): string {
  const { width, height, isMobile, deviceScaleFactor } = DEVICES[device];
  const own = pagePlan(place.team, readHarness(place.home).harness).appUrl;
  const settings = join(dir, "..", "browser.json");
  writeJson(settings, {
    browser: {
      browserName: "chromium",
      isolated: true,
      launchOptions: { headless: true },
      contextOptions: { viewport: { width, height }, isMobile, hasTouch: isMobile, deviceScaleFactor },
    },
    ...(own ? { network: { blockedOrigins: [new URL(own).origin] } } : {}),
  });
  const args = [join(FACTORY_ROOT, "node_modules", "playwright", "cli.js"), "mcp", "--config", settings];
  const file = join(dir, "..", "servers.json");
  writeJson(file, { mcpServers: { app: { command: process.execPath, args } } });
  return file;
}
