// a6g walk: the finished product used as one person in a journey, in the factory's own browser (lib/walk.ts). A walker
// is told only who it is and what it wants; any other seat of the journey's panel may walk as anyone in it, to see what
// they see. Every step is recorded, and a walker's pass quotes a screen its walk reached (a6g journey verdict).
//
// That's how a team whose journeys are whole walks (team.json journeys.whole). Any other walks by the app checklist's
// rules (.a6g/app.json walks): start --persona, look, data, record and status are lib/commands/walks.ts's.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { browserProblem } from "../browser.ts";
import type { LoadedTeam } from "../config.ts";
import { pagePlan, readHarness } from "../harness.ts";
import { entryOf, FACTORY_ROOT } from "../paths.ts";
import { asOperator, teamSession } from "../session.ts";
import { DEVICES, type Device, isWhole, type JourneyPerson, notReady, seatsOf, WALKER, walkerBrief } from "../tasks/journey.ts";
import { OPERATOR, type Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { Refused } from "../tasks/store.ts";
import { parseArgs, text as optionText, writeJson } from "../util.ts";
import {
  type Ask,
  askWalk,
  firstScreen,
  isLive,
  newWalkDir,
  readWalk,
  serveWalk,
  startFile,
  type Walk,
  walkDir,
  walksOf,
  type WalkStart,
} from "../walk.ts";
import { holdingApp, signInFile } from "./pages.ts";
import { USAGE as WALKS_USAGE, walks } from "./walks.ts";

// The words that are the app checklist's walks', which no walk here has first: a walk's own number comes before its verb.
const CHECKLIST = ["look", "data", "record", "status"];

export const USAGE = `usage: a6g walk start <journey> --as <person> [--device phone|desktop]
         begins a walk, and says its number. Then, with that number:
  a6g walk <n> see [--from <characters>]      the whole screen as it is now, its controls numbered (one keeps its
                                             number while it says the same)
  a6g walk <n> press <control>                press a button, a link or a box. If the page then asks in a window of the
                                             browser's own: --cancel says Cancel, --answer "<text>" types an answer
  a6g walk <n> type <control> "<text>"        fill in a field (what was there goes)
  a6g walk <n> choose <control> "<option>"    choose from a list
  a6g walk <n> attach <control>               give a file field, or a button that asks for a file, a picture
  a6g walk <n> key <key>                      press a key (Enter, Tab, Escape …)
  a6g walk <n> back  ·  open <address>        go back; type an address on the app
  a6g walk <n> inbox                          the person's messages, where the journey has somewhere to read them
  a6g walk <n> look [<control>]  ·  scroll down|up   a picture of the screen as it is; move down or up the page
  a6g walk <n> wait <seconds>  ·  stop        give it time (60 at most); end the walk
  a6g walk show <n> [--errors]                a walk's steps, for the rest of the team`;

const who = (): string => (asOperator() ? OPERATOR : process.env.A6G_ROLE || "unknown");

async function journeyOf(team: LoadedTeam, run: string, home: string, id: string): Promise<Task> {
  const store = await openTeamStore(team, run, home);
  try {
    const task = await store.tasks.get(id.replace(/^#/, ""));
    if (!task) throw new Refused(`no journey ${id}`);
    return task;
  } finally {
    await store.close();
  }
}

// Where a person may go: the app, and wherever on this machine they begin or read their messages.
const local = (url: string): boolean => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname);
export function originsOf(person: Pick<JourneyPerson, "opens" | "inbox">, appUrl: string): string[] {
  const at = [person.opens, person.inbox].flatMap((url) => (url ? [new URL(url, appUrl).href] : []));
  return [...new Set([appUrl, ...at.filter(local)].map((url) => new URL(url).origin))];
}

// A walker is told nothing of how it's signed in; everyone else is told what went wrong.
function cantSignIn(error: unknown, role: string): never {
  throw new Refused(
    role === WALKER
      ? "you couldn't be signed in as this person. That's the set-up's fault and not the product's: stop here, and say so first in your report"
      : (error as Error).message
  );
}

async function start(positional: string[], options: ReturnType<typeof parseArgs>["options"]): Promise<number> {
  const { home, team, run } = teamSession();
  const [id] = positional;
  const as = optionText(options["as"]);
  if (!team.journeys.whole)
    throw new Refused(`this team's journeys say nothing of who is in them (team.json journeys.whole), so a walk says it:\n${WALKS_USAGE}`);
  if (!id || !as) throw new Refused(`which journey, and as whom?\n${USAGE}`);
  const task = await journeyOf(team, run, home, id);
  if (!isWhole(task) || !task.journey.record) throw new Refused(`journey ${id} has no record, so nobody is in it yet`);
  const role = who();
  const person = task.journey.record.people.find((p) => p.id === as);
  const walkers = task.journey.record.people.filter((p) => role !== WALKER || p.walks);
  if (!person || !walkers.includes(person)) throw new Refused(`--as: one of ${walkers.map((p) => p.id).join(", ")}`);
  const early = role === WALKER ? notReady(task.journey, seatsOf(Object.keys(team.roles))) : null;
  if (early)
    throw new Refused(
      `journey ${id} isn't ready to be walked yet. That's nothing you can fix: stop here, and say so in your report, which the planner reads`
    );
  const device = (optionText(options["device"]) ?? person.device) as Device;
  if (!DEVICES.includes(device)) throw new Refused(`--device: ${DEVICES.join(" or ")}`);
  const browser = browserProblem();
  if (browser) throw new Refused(browser);
  const appUrl = pagePlan(team, readHarness(home).harness).appUrl;
  if (!appUrl) throw new Refused("team.json pages.appUrl (or environment.health) says where the team's app runs");
  const signIn = person.as;
  // Under the app's lock, signed in or not: while a merge restarts the app, the commit checked out isn't the one it runs.
  const { storage, commit } = await holdingApp(home, "walk", async () => ({
    // Made anew for each walk: whoever walked before may have signed out, or the app ended it. Read while the lock is
    // held, since the next walk makes the file again.
    storage: signIn
      ? await signInFile(home, team, appUrl, signIn, { anew: true, quiet: role === WALKER })
          .then((file) => JSON.parse(readFileSync(file, "utf8")) as WalkStart["storage"])
          .catch((error: unknown) => cantSignIn(error, role))
      : null,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: home, encoding: "utf8" }).trim(),
  }));
  const n = newWalkDir(home);
  const dir = walkDir(home, n);
  writeJson(startFile(dir), {
    walk: {
      id: n,
      journey: task.id,
      person: person.id,
      role,
      device,
      as: person.as,
      commit,
    },
    opens: new URL(person.opens, appUrl).href,
    origins: originsOf(person, appUrl),
    storage,
  } satisfies WalkStart);
  const log = openSync(join(dir, "browser.log"), "w");
  spawn(process.execPath, [entryOf(FACTORY_ROOT), "walk", "--serve", dir], {
    cwd: home,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, A6G_HANDED_OVER: "1" },
  }).unref();
  closeSync(log);
  // The sign-in in it doesn't stay behind if the walk never read it.
  const first = await firstScreen(home, n).finally(() => rmSync(startFile(dir), { force: true }));
  console.info(
    `This is walk ${n}. Put its number first in each command: a6g walk ${n} see, a6g walk ${n} press <control>, … (a6g walk help).\n\n${walkerBrief({ ...person, device }, appUrl)}\n\n${first}`
  );
  return 0;
}

// What the words after a walk's number ask of its browser.
export function askFrom(positional: string[], options: Record<string, unknown>, inbox: string | null): Ask | { problem: string } {
  const [verb, first, ...rest] = positional;
  const control = (): number | null => (first !== undefined && /^\[?\d+\]?$/.test(first) ? Number(first.replace(/[[\]]/g, "")) : null);
  const words = rest.join(" ");
  switch (verb) {
    case "see":
      return { do: "see", from: Number(options["from"]) || 0 };
    case "back":
    case "stop":
      return { do: verb };
    case "inbox":
      return { do: "inbox", ...(inbox ? { text: inbox } : {}) };
    case "open":
      return first ? { do: "open", text: first } : { problem: "open which address?" };
    case "key":
      return { do: "key", text: first ?? "Enter" };
    case "wait":
      return { do: "wait", text: first ?? "5" };
    case "scroll":
      return { do: "scroll", text: first === "up" ? "up" : "down" };
    case "look": {
      const n = control();
      return { do: "look", ...(n === null ? {} : { n }) };
    }
    case "press":
    case "attach": {
      const n = control();
      return n === null
        ? { problem: `${verb} which control? Its number on the screen (a6g walk <n> see)` }
        : { do: verb, n, cancel: options["cancel"] === true, ...(typeof options["answer"] === "string" ? { answer: options["answer"] } : {}) };
    }
    case "type":
    case "choose": {
      const n = control();
      return n === null
        ? { problem: `${verb} in which control? Its number, then the ${verb === "type" ? "text" : "option"}` }
        : { do: verb, n, text: words };
    }
    default:
      return { problem: `a walk can't ${verb ?? "do nothing"}` };
  }
}

export function walkText(walk: Walk, { errors = false }: { errors?: boolean } = {}): string {
  return [
    `Walk ${walk.id}: journey ${walk.journey} as ${walk.person} (${walk.device}, ${walk.as ? `signed in as ${walk.as}` : "signed out"}), by the ${walk.role}, at ${walk.commit.slice(0, 9)}, ${walk.startedAt.slice(0, 16)}${walk.endedAt ? "" : ", still open"}`,
    ...walk.steps.map(
      (s) =>
        `${String(s.n).padStart(3)}. ${s.did} → ${s.url.replace(/^https?:\/\/[^/]+/, "") || "/"}${s.notes.length ? ` (${s.notes.join("; ")})` : ""}${s.shot ? ` ${s.shot}` : ""}${errors && s.errors.length ? `\n     ${s.errors.join("\n     ")}` : ""}`
    ),
  ].join("\n");
}

// The way this team walks, or both where no team says: a walker reads only what's its own.
function usageHere(): string {
  try {
    return teamSession().team.journeys.whole ? USAGE : WALKS_USAGE;
  } catch {
    return `Where journeys are whole (team.json journeys.whole):\n${USAGE}\n\nWhere the app checklist turns walks on (.a6g/app.json walks):\n${WALKS_USAGE}`;
  }
}

export async function walk(argv: string[]): Promise<number> {
  // The walk's own process (start, above): it says why it couldn't begin where the start is waiting.
  if (argv[0] === "--serve" && argv[1]) {
    // One page's trouble is written down (browser.log) and doesn't end the walk.
    process.on("unhandledRejection", (error) => console.error(error));
    // It ends when the walk does, whatever the browser still holds open.
    try {
      await serveWalk(argv[1]);
      process.exit(0);
    } catch (error) {
      console.error(error);
      writeFileSync(join(argv[1], "failed.txt"), `the walk couldn't begin: ${(error as Error).message.split("\n")[0]}`);
      process.exit(1);
    }
  }
  const { positional, options } = parseArgs(argv, { booleans: ["cancel", "errors", "help"] });
  const [first, ...rest] = positional;
  if (!first || first === "help" || options["help"]) {
    console.info(usageHere());
    return first || options["help"] ? 0 : 2;
  }
  if (CHECKLIST.includes(first) || (first === "start" && ["persona", "goal"].some((name) => Object.hasOwn(options, name)))) return walks(argv);
  try {
    if (first === "start") return await start(rest, options);
    const { home, team, run } = teamSession();
    if (first === "show" || first === "list") {
      if (who() === WALKER) throw new Refused("a walker sees its own walk only: a6g walk <n> see");
      if (first === "list") {
        for (const w of rest[0] ? walksOf(home, rest[0].replace(/^#/, "")) : []) console.info(walkText(w).split("\n")[0]);
        return 0;
      }
      const shown = readWalk(home, rest[0] ?? "");
      if (!shown) throw new Refused(`there's no walk ${rest[0] ?? ""}`);
      console.info(walkText(shown, { errors: options["errors"] === true }));
      return 0;
    }
    const mine = readWalk(home, first);
    if (!mine) throw new Refused(`there's no walk ${first}\n${USAGE}`);
    if (mine.role !== who() && who() !== OPERATOR) throw new Refused(`walk ${first} is the ${mine.role}'s; start your own`);
    let inbox: string | null = null;
    if (rest[0] === "inbox" && isLive(home, first)) {
      const task = await journeyOf(team, run, home, mine.journey);
      const at = task.journey?.record?.people.find((p) => p.id === mine.person)?.inbox;
      const appUrl = pagePlan(team, readHarness(home).harness).appUrl;
      inbox = at && appUrl ? new URL(at, appUrl).href : null;
    }
    const ask = askFrom(rest, options, inbox);
    if ("problem" in ask) throw new Refused(`${ask.problem}\n${USAGE}`);
    const answer = await askWalk(home, first, ask);
    console.info(answer.said);
    return answer.problem ? 1 : 0;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`walk: ${error.message}`);
    return 2;
  }
}
