// a6g walk: someone who has only the app tries to do one thing in it, and says what they saw (lib/walks.ts). On a team
// whose operator turned walks on (.a6g/app.json "walks"), a journey closes on two clean ones in a row, on top of its
// specs. The walker makes the walk, in T3 Code's browser and with these; this command writes the record, so what it
// says of the commit, the time, the pages looked at and the findings isn't the walker's word. A team whose journeys are
// whole (team.json journeys.whole) walks another way: lib/commands/walk.ts, which sends what's meant for this one here.
//
//   a6g walk start <journey> --persona "<who>" --goal "<what they want>" --device phone|desktop [--preview <name>]
//   a6g walk look <walk> </path> [--how slow|offline|error] [--as <sign-in>]   a page as this person sees it, photographed
//   a6g walk data <walk> <name> [<arg>…]      the app's own data, by a read command the operator registered
//   a6g walk record <walk> --steps <file> [--empty "…"] [--findings 12,13]    what they did and saw
//   a6g walk status [<team>|<checkout>] [--json]   where each journey stands, and what walks have cost
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { appBehind } from "../app-build.ts";
import { browserProblem, factoryChromium } from "../browser.ts";
import { type LoadedTeam, loadTeam } from "../config.ts";
import { pagePlan, readHarness } from "../harness.ts";
import { defaultRunDir, workDir } from "../paths.ts";
import { type App, appIfAny, journeysIn, loadApp } from "../ready.ts";
import { readPreview } from "../release/previews.ts";
import { inTeam, teamSession } from "../session.ts";
import { journeyDue, type Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import type { Store } from "../tasks/store.ts";
import { dayOf, type UsageDay } from "../tasks/spend.ts";
import { answers, gitOk, list, parseArgs, teamEnv, text } from "../util.ts";
import {
  createWalk,
  type Device,
  DEVICES,
  findingsOf,
  finishedWalk,
  type How,
  isClean,
  majorsOf,
  sawTheApp,
  LOOKS,
  parseSteps,
  readWalk,
  readWalks,
  saveWalk,
  SHARE_DAYS,
  ofTheApp,
  unseenStates,
  type Walk,
  walked,
  walkShare,
  nextWalk,
  type Unwalked,
} from "../walks.ts";
import { holdingApp, signedInAs } from "./pages.ts";
import { homeOf } from "./ready.ts";

export const USAGE = `usage: a6g walk start <journey> --persona "<who>" --goal "<what they want>" --device phone|desktop [--preview <name>]
       a6g walk look <walk> </path> [--how slow|offline|error] [--as <sign-in>]
       a6g walk data <walk> <name> [<arg>…]
       a6g walk record <walk> --steps <file> [--empty "<what someone with nothing sees>"] [--findings 12,13]
       a6g walk status [<team>|<checkout>] [--json]`;
const OPTIONS: Record<string, string[]> = {
  start: ["persona", "goal", "device", "preview"],
  look: ["how", "as"],
  data: [],
  record: ["steps", "empty", "findings"],
  status: ["json"],
};

class Refused extends Error {}
const refuse = (reason: string): never => {
  throw new Refused(reason);
};
const head = (home: string): string => execFileSync("git", ["rev-parse", "HEAD"], { cwd: home, encoding: "utf8" }).trim();
export const holds = (home: string, ancestor: string, commit: string): boolean => gitOk(home, "merge-base", "--is-ancestor", ancestor, commit);
const since = (now = Date.now()): string => dayOf(new Date(now - SHARE_DAYS * 24 * 60 * 60_000));

async function graph(home: string, team: LoadedTeam, run: string): Promise<{ tasks: Task[]; usage: UsageDay[] }> {
  if (team.board.type !== "tasks") refuse("walks are of the task graph's journeys, and this team keeps its work on GitHub issues");
  const store = await openTeamStore(team, run, home);
  try {
    return { tasks: await store.tasks.all(), usage: await store.usage.since(since()) };
  } finally {
    await store.close();
  }
}

// One way to walk on a team: where journeys are whole, their own.
const notHere = (team: LoadedTeam): void => {
  if (team.journeys.whole)
    refuse(
      "this team's journeys are whole, so they're walked as the people in them: a6g walk start <journey> --as <person>. a6g journey status shows where each stands"
    );
};
const needWalks = (app: App | null): App & { walks: { share: number } } =>
  app?.walks
    ? (app as App & { walks: { share: number } })
    : refuse('walks are off for this team: the operator turns them on with "walks": {} in .a6g/app.json');
const journeyOf = (tasks: Task[], id: string): Task => {
  const journey = tasks.find((t) => t.id === id);
  if (journey?.kind !== "journey") return refuse(`${id ? `#${id}` : "that"} isn't a journey (a6g task list)`);
  return journey.status === "rejected" ? refuse(`journey ${id} was rejected`) : journey;
};
// A walk still under way, and this team's.
function openWalk(home: string, id: string): Walk {
  const walk = readWalk(home, id) ?? refuse(`no walk ${id || "named"}: a6g walk start gives its number`);
  return finishedWalk(walk) ? refuse(`${id} is recorded already: start another`) : walk;
}

const shareSpent = ({ percent, most, unpriced }: ReturnType<typeof walkShare>): string =>
  unpriced
    ? "walkers run on a model with no price, so what walks cost isn't known, and none start: give the walker a model lib/prices.ts knows (team.json roles.walker.model)"
    : `walks have taken ${percent}% of what the team spent in ${SHARE_DAYS} days, and ${most}% is all they may (.a6g/app.json walks.share)`;

// The journeys whose work is done and tests pass and that still need a walk, for the code that starts walkers
// (lib/dispatch.ts). None on a team with no walker, or with walks off.
export async function unwalkedIn(home: string, team: LoadedTeam, store: Store, tasks: Task[]): Promise<Unwalked[]> {
  const due = team.roles["walker"] ? tasks.filter((t) => journeyDue(t, tasks)) : [];
  const on = due.length && !team.journeys.whole ? appIfAny(home)?.walks : null;
  if (!on) return [];
  const { specsProofFor } = await import("./e2e.ts");
  const specs = specsProofFor(home, team);
  const walks = readWalks(home);
  const share = walkShare(await store.usage.since(since()), on.share);
  const behind = appBehind(home, team);
  if (behind?.waiting) return [];
  return due.flatMap((journey) => {
    if (specs(journey, tasks)) return [];
    const walk = nextWalk(journey, tasks, walks, (a, b) => holds(home, a, b));
    return walk ? [{ ...walk, over: share.over ? shareSpent(share) : (behind?.why ?? walk.over) }] : [];
  });
}

async function start(home: string, team: LoadedTeam, run: string, app: App, [id = ""]: string[], options: ReturnType<typeof parseArgs>["options"]) {
  const { walks } = needWalks(app);
  const persona = text(options["persona"])?.trim() ?? "";
  const goal = text(options["goal"])?.trim() ?? "";
  const device = text(options["device"]) as Device | undefined;
  if (!id || !persona || !goal || !device || !Object.hasOwn(DEVICES, device)) return refuse(USAGE);
  const { tasks, usage } = await graph(home, team, run);
  const journey = journeyOf(tasks, id.replace(/^#/, ""));
  const share = walkShare(usage, walks.share);
  if (share.over) refuse(`${shareSpent(share)}: stop here, and say so in your report`);
  const { harness } = readHarness(home);
  const shown = text(options["preview"]);
  const preview = shown === undefined ? null : readPreview(home, shown);
  if (shown !== undefined && !(preview?.state === "up" && preview.url)) refuse(`no preview "${shown}" is up: a6g release shows what is`);
  const appUrl =
    preview?.url ?? pagePlan(team, harness).appUrl ?? refuse("nothing says where the team's app runs (team.json pages.appUrl or environment.health)");
  const behind = preview ? null : appBehind(home, team);
  if (behind)
    refuse(
      `${behind.why}. ${behind.waiting ? "A merge may be rebuilding it now: try again in a few minutes, or say so in your report" : "Say so in your report"}`
    );
  if (!(await answers(`any:${appUrl}`))) refuse(`the app doesn't answer at ${appUrl}: a walk needs it up. Say so in your report`);
  const walk = createWalk(home, {
    journey: journey.id,
    persona,
    goal,
    device,
    commit: preview?.sha ?? head(home),
    by: process.env.A6G_ROLE || "operator",
    startedAt: new Date().toISOString(),
    ...(preview?.url ? { preview: { name: preview.name, url: preview.url } } : {}),
  });
  const { width, height } = DEVICES[device];
  const states = Object.keys(harness?.auth?.states ?? {});
  const data = Object.entries(app.data);
  console.info(
    [
      `walk ${walk.id}: at ${walk.commit.slice(0, 9)}, on a ${device} (${width} x ${height})`,
      `You are ${persona}. You want: ${goal}`,
      `The app: ${appUrl}${states.length ? `. It has sign-ins for ${states.join(", ")} (--as)` : ""}`,
      `Still unseen on this journey: ${
        unseenStates(
          journey.id,
          ofTheApp(readWalks(home), (a, b) => holds(home, a, b))
        ).join(", ") || "nothing; look again at whatever changed"
      }`,
      ...(data.length ? [`Its data: ${data.map(([name, { says }]) => `${name} (${says})`).join("; ")}: a6g walk data ${walk.id} <name>`] : []),
      `File what you find with --parent ${journey.id}. Then: a6g walk record ${walk.id} --steps <file> [--empty "…"]`,
    ].join("\n")
  );
  return 0;
}

// The part of Playwright this uses.
interface Tab {
  goto(url: string, options: { waitUntil: "load" | "commit"; timeout: number }): Promise<{ status(): number } | null>;
  reload(options: { waitUntil: "load"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "load", options: { timeout: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  url(): string;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(options: { path: string; fullPage: boolean; scale: "css" }): Promise<unknown>;
}
interface Route {
  request(): { resourceType(): string };
  fulfill(response: { status: number; body: string }): Promise<void>;
  continue(): Promise<void>;
}
interface Context {
  newPage(): Promise<Tab>;
  setOffline(offline: boolean): Promise<void>;
  route(url: string, handler: (route: Route) => Promise<void>): Promise<void>;
  newCDPSession(tab: Tab): Promise<{ send(method: string, params: Record<string, unknown>): Promise<unknown> }>;
}
interface Browser {
  newContext(options: Record<string, unknown>): Promise<Context>;
  close(): Promise<void>;
}
// A phone on a poor connection: 400 kbit/s, 400 ms away.
const SLOW = { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 };
const LOAD_MS = 60_000;
const SHOWN = 1500;
const wordsAt = (): { at: string; said: string } => ({
  at: location.origin,
  said: (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n").trim(),
});

// A path on the app, as the browser reads it: "/\host/", or a tab between two slashes, is another host's address.
export function pageOn(base: string, path: string): string {
  const page = new URL(path, base);
  return page.origin === new URL(base).origin ? page.href : refuse(`${path} isn't a page of the app: it leads to ${page.origin}`);
}

// Looks at one page as this person, and says what it shows: its words, and where the pictures are.
export async function lookAt(
  base: string,
  { path, how, device, storageState, out, name }: { path: string; how: How; device: Device; storageState?: string; out: string; name: string }
): Promise<{ status: number; said: string; shot: string; notes: string[] }> {
  const missing = browserProblem();
  const chromium = factoryChromium() as unknown as { launch(): Promise<Browser> } | null;
  if (!chromium || missing) throw new Error(missing ?? "the factory's Playwright isn't installed");
  const page = pageOn(base, path);
  const { width, height, isMobile, deviceScaleFactor } = DEVICES[device];
  mkdirSync(out, { recursive: true });
  const shot = join(out, `${name}.png`);
  const notes: string[] = [];
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile,
      hasTouch: isMobile,
      deviceScaleFactor,
      ...(storageState ? { storageState } : {}),
    });
    const tab = await context.newPage();
    // A page of the app may send the browser on. This browser is on this machine, so for a member in a container what
    // it ends on is shown only when that's the app too, as its container would have it.
    const read = async (): Promise<string> => {
      const { at, said } = await tab.evaluate(wordsAt);
      if (process.env.A6G_BOX && at !== new URL(page).origin) refuse(`${path} led to ${at}, which isn't the team's app`);
      return said;
    };
    const picture = async (file: string): Promise<unknown> => {
      if (process.env.A6G_BOX) await read();
      return tab.screenshot({ path: file, fullPage: true, scale: "css" });
    };
    if (how === "error") {
      let failed = 0;
      await context.route("**/*", async (route) => {
        if (!["fetch", "xhr"].includes(route.request().resourceType())) return route.continue();
        failed++;
        return route.fulfill({ status: 500, body: "" });
      });
      const response = await tab.goto(page, { waitUntil: "load", timeout: LOAD_MS });
      await tab.waitForTimeout(SHOWN);
      await picture(shot);
      notes.push(failed ? `${failed} of the page's own requests got an error (500)` : "the page made no request of its own, so nothing failed on it");
      return { status: response?.status() ?? 0, said: await read(), shot, notes };
    }
    if (how === "slow") {
      await (await context.newCDPSession(tab)).send("Network.enable", {});
      await (await context.newCDPSession(tab)).send("Network.emulateNetworkConditions", SLOW);
      const started = Date.now();
      const response = await tab.goto(page, { waitUntil: "commit", timeout: LOAD_MS });
      await tab.waitForTimeout(1000);
      const waiting = join(out, `${name}-waiting.png`);
      await picture(waiting);
      const early = await read();
      notes.push(`a second in, while it loads: ${early ? `"${early.slice(0, 200)}"` : "nothing to read"} (${waiting})`);
      try {
        await tab.waitForLoadState("load", { timeout: LOAD_MS });
        notes.push(`it took ${((Date.now() - started) / 1000).toFixed(1)} s to load`);
      } catch {
        notes.push(`it hadn't loaded after ${LOAD_MS / 1000} s`);
      }
      await picture(shot);
      return { status: response?.status() ?? 0, said: await read(), shot, notes };
    }
    const response = await tab.goto(page, { waitUntil: "load", timeout: LOAD_MS });
    await tab.waitForTimeout(SHOWN);
    const ended = new URL(tab.url());
    if (ended.pathname !== new URL(page).pathname) notes.push(`it ended at ${ended.pathname}`);
    if (how === "offline") {
      await context.setOffline(true);
      await tab.waitForTimeout(SHOWN);
      await picture(shot);
      const said = await read();
      try {
        await tab.reload({ waitUntil: "load", timeout: LOAD_MS });
        const again = join(out, `${name}-reloaded.png`);
        await picture(again);
        notes.push(`opened again with no connection, it still shows something: ${again}`);
      } catch {
        notes.push("opened again with no connection, it shows the browser's own error page");
      }
      return { status: response?.status() ?? 0, said, shot, notes };
    }
    await picture(shot);
    return { status: response?.status() ?? 0, said: await read(), shot, notes };
  } finally {
    await browser.close();
  }
}

async function look(home: string, team: LoadedTeam, [id = "", path = ""]: string[], options: ReturnType<typeof parseArgs>["options"]) {
  const how = (text(options["how"]) ?? "normal") as How;
  const as = text(options["as"]);
  if (!path.startsWith("/") || path.startsWith("//") || !LOOKS.includes(how)) return refuse(USAGE);
  const on = openWalk(home, id).preview;
  const base = on?.url ?? pagePlan(team, readHarness(home).harness).appUrl ?? refuse("nothing says where the team's app runs");
  pageOn(base, path);
  // One look at a time, the app held: so two at once each get a picture and a place in the record.
  const seen = await holdingApp(home, "walk look", async () => {
    const signed = as ? await signedInAs(home, team, base, as) : null;
    if (signed && "problem" in signed) return refuse(signed.problem);
    const walk = openWalk(home, id);
    const out = join(workDir(home), "shots", "walks", walk.id);
    const name = `${walk.looks.length + 1}-${how}`;
    const found = await lookAt(base, { path, how, device: walk.device, ...(signed ? { storageState: signed.file } : {}), out, name });
    const said = found.said.slice(0, 300);
    walk.looks.push({ path, how, ...(as ? { as } : {}), status: found.status, said, shot: relative(home, found.shot), at: new Date().toISOString() });
    saveWalk(home, walk);
    return found;
  });
  console.info(
    `${path}${as ? ` as ${as}` : ""}, ${how === "normal" ? "as it comes" : how}: HTTP ${seen.status}. ${seen.shot}\n${seen.notes.map((note) => `- ${note}\n`).join("")}\n${seen.said.slice(0, 4000) || "(no words)"}`
  );
  return 0;
}

function data(home: string, app: App, [id = "", name = "", ...args]: string[]) {
  const walk = openWalk(home, id);
  const names = Object.keys(app.data);
  const entry = Object.hasOwn(app.data, name) ? app.data[name] : undefined;
  if (!entry)
    return refuse(
      names.length ? `the operator registered ${names.join(", ")}, not ${name || "that"}` : "the operator registered no read command (.a6g/app.json data)"
    );
  // Arguments go to it as "$@", so nothing in them is run as shell.
  const ran = spawnSync("sh", ["-c", `${entry.run} "$@"`, "sh", ...args], {
    cwd: home,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    env: teamEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (ran.status !== 0) {
    console.error(`walk: ${name} failed: ${(ran.stderr || ran.error?.message || `exit ${ran.status}`).trim().split("\n").at(-1)}`);
    return 1;
  }
  walk.compared.push({ name, args, at: new Date().toISOString() });
  saveWalk(home, walk);
  console.info(ran.stdout.slice(0, 20_000).trimEnd());
  return 0;
}

async function record(home: string, team: LoadedTeam, run: string, [id = ""]: string[], options: ReturnType<typeof parseArgs>["options"]) {
  const walk = openWalk(home, id);
  const file = text(options["steps"]);
  if (!file) return refuse(USAGE);
  if (!existsSync(file)) return refuse(`no file ${file}`);
  let steps: Walk["steps"] = [];
  try {
    steps = parseSteps(readFileSync(file, "utf8"));
  } catch (error) {
    refuse((error as Error).message);
  }
  if (!sawTheApp(walk))
    refuse(
      `look at the app first (a6g walk look ${id} </path>): a walk's record holds at least one page of it as it comes, at this commit${walk.looks.length ? `, and every look so far was of an error (${walk.looks.map((look) => `${look.path} ${look.status}`).join(", ")}). If the app shows this person nothing else, that's a blocker to file, and there's no walk to record` : ""}`
    );
  const named = list(options["findings"])
    .join(",")
    .split(",")
    .map((n) => n.trim().replace(/^#/, ""))
    .filter(Boolean);
  const { tasks } = await graph(home, team, run);
  for (const n of named) if (!tasks.some((t) => t.id === n)) refuse(`--findings: no task ${n}`);
  const done: Walk = {
    ...walk,
    endedAt: new Date().toISOString(),
    ...(steps ? { steps } : {}),
    ...(text(options["empty"]) ? { empty: text(options["empty"]) as string } : {}),
    findings: findingsOf(walk, named, tasks, readWalks(home)),
  };
  saveWalk(home, done);
  const bad = majorsOf(done, tasks);
  const journey = journeyOf(tasks, walk.journey);
  const { missing } = walked(journey, tasks, readWalks(home), (a, b) => holds(home, a, b));
  const unseen = unseenStates(
    journey.id,
    ofTheApp(readWalks(home), (a, b) => holds(home, a, b))
  );
  console.info(
    `walk ${id}: ${isClean(done, tasks) ? "clean: nothing major found" : `not clean: ${bad.map((n) => `#${n} (${tasks.find((t) => t.id === n)?.severity ?? "gone"})`).join(", ")}`}. ${missing ?? `journey ${journey.id} has the walks it needs`}${
      unseen.length ? `. Nobody has seen it ${unseen.join(", ")} yet` : ""
    }`
  );
  return 0;
}

async function status(positional: string[], options: ReturnType<typeof parseArgs>["options"]) {
  if (positional.length > 1) return refuse(USAGE);
  const home = homeOf(positional[0], USAGE);
  const team = loadTeam(home, { strict: false });
  notHere(team);
  const app = needWalks(loadApp(home));
  const { tasks, usage } = await graph(home, team, process.env.A6G_RUN ? resolve(process.env.A6G_RUN) : defaultRunDir(team.name));
  const walks = readWalks(home);
  const share = walkShare(usage, app.walks.share);
  const journeys = journeysIn(tasks).map((journey) => {
    const { clean, last, missing } = walked(journey, tasks, walks, (a, b) => holds(home, a, b));
    return {
      id: journey.id,
      title: journey.title,
      status: journey.status,
      clean: clean.map((walk) => walk.id),
      last,
      missing,
      unseen: unseenStates(
        journey.id,
        ofTheApp(walks, (a, b) => holds(home, a, b))
      ),
    };
  });
  if (options["json"]) {
    console.info(JSON.stringify({ share, journeys }, null, 2));
    return 0;
  }
  console.info(
    `walks: ${share.percent}% of the team's spend in ${SHARE_DAYS} days, of the ${share.most}% they may take${share.over ? ": no more start until that falls" : ""}`
  );
  if (!team.roles["walker"]) console.info('No walker in the team\'s roles, so nobody makes one: "walker": {} in team.json, then a6g register');
  for (const { id, title, status: at, clean, last, missing, unseen } of journeys) {
    console.info(`  journey ${id} ${at.padEnd(8)} ${title}`);
    console.info(`    ${missing ?? `walked: ${clean.join(" and ")} were clean`}${unseen.length ? `; not seen ${unseen.join(", ")}` : ""}`);
    if (last)
      console.info(
        `    last: ${last.id}, ${last.persona} on a ${last.device}, at ${last.commit.slice(0, 9)}, ${last.endedAt?.slice(0, 16).replace("T", " ")} UTC`
      );
  }
  return 0;
}

export async function walks(argv: string[]): Promise<number> {
  const [verb = "", ...rest] = argv;
  const { positional, options } = parseArgs(rest, { booleans: ["json"] });
  const known = OPTIONS[verb];
  const odd = Object.keys(options).find((key) => !known?.includes(key));
  if (!known || odd) {
    console.error(odd && known ? `walk ${verb}: --${odd} isn't an option\n${USAGE}` : USAGE);
    return 2;
  }
  try {
    if (verb === "status") return await status(positional, options);
    // Belt and braces with the guard: on a team, only a walker walks.
    if (inTeam() && process.env.A6G_ROLE !== "walker") refuse("only a walker walks a journey; a6g walk status shows where each stands");
    const { home, team, run } = teamSession();
    notHere(team);
    const app = needWalks(loadApp(home));
    if (verb === "start") return await start(home, team, run, app, positional, options);
    if (verb === "look") return await look(home, team, positional, options);
    if (verb === "data") return data(home, app, positional);
    return await record(home, team, run, positional, options);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(error.message.startsWith("usage:") ? error.message : `walk: ${error.message}`);
    return 2;
  }
}
