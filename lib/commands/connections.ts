// a6g connect <kind> --team <team>: a team's connections to the tools its operator uses already (lib/connect/). Each is
// kept only after a test works, and off again with a6g disconnect <kind> --team <team>.
//
//   a6g connect webhooks --team <team> --url <https://…> [--only task.moved,merge]   events out, signed
//   a6g connect events --team <team> --from a6g|github|gitlab|jira|linear|sentry|slack|teams [--port 4750]   signed events in
//   a6g connect events --team <team> --port <number>   the listener to another port, for every team here
//   a6g connect github --team <team> --app <client id>   a GitHub App of yours, in place of gh's sign-in
//   a6g connect gitlab --team <team>   a project's access token
//   a6g connect jira|linear|issues --team <team> …   the tracker whose labelled issues are requests to the team
//   a6g connect slack|teams --team <team> --people <ids> …   what waits on the operator in a channel, and their answers
//   a6g connect <kind> --team <team> --test   the test again, with what's kept
//   a6g connect run <team>  ·  listen   what the watchdog starts: a look at a team's connections, and the listener
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  type Connections,
  connectedTeams,
  connectionOf,
  connectionsOf,
  type Field,
  forgetKeyOf,
  hasKeyOf,
  healthOf,
  isKind,
  keyed,
  KIND_IDS,
  type KindId,
  KINDS,
  listOf,
  readKeyOf,
  recordHealth,
  removeConnection,
  saveConnection,
  type Settings,
  settingOf,
  storeKeyOf,
} from "../connect/connections.ts";
import { loadTeam } from "../config.ts";
import { chatOf } from "../connect/chat.ts";
import { appKey, githubHost } from "../connect/github.ts";
import { gitlabHost } from "../connect/gitlab.ts";
import { isEventType } from "../connect/happened.ts";
import { type At, type Host, repositoryOf, whereOf } from "../connect/hosts.ts";
import { call, saidBy } from "../connect/http.ts";
import { githubIssues } from "../connect/issues.ts";
import { jira } from "../connect/jira.ts";
import { linear } from "../connect/linear.ts";
import type { Tracker } from "../connect/trackers.ts";
import { DEFAULT_PORT, keepListening, listen, listenerProblem, portTaken, taking } from "../connect/listen.ts";
import { runConnections } from "../connect/run.ts";
import { isSource, makeSecret, signedHeaders, SOURCES } from "../connect/signatures.ts";
import { findHome, readRegistry, teamFile, teamsDir } from "../paths.ts";
import { die, localTime, type Options, parseArgs, readJson, text } from "../util.ts";

export { KIND_IDS };
export const isConnection = isKind;

// What each connection checks before it's kept: null when it works, otherwise what went wrong. `said` is what to do next.
type Try = { problem: string } | { said: string };
const TESTS: Record<KindId, (team: string, settings: Settings, key: string) => Promise<Try>> = {
  webhooks: async (team, settings, key) => {
    const body = JSON.stringify({ type: "test", timestamp: new Date().toISOString(), data: { team } });
    const headers = signedHeaders(key, `evt_${randomBytes(8).toString("hex")}`, body, Date.now());
    const answer = await call(settingOf(settings, "url") ?? "", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
    return answer.ok
      ? { said: "Your address took a test event. docs/connections.md lists the events and how to check one." }
      : { problem: answer.problem };
  },
  events: async (team) => {
    await keepListening();
    const problem = await listenerProblem(team);
    return problem ? { problem } : { said: "" };
  },
  github: (team, settings, key) => reaches(team, settings, key, githubHost),
  gitlab: (team, settings, key) => reaches(team, settings, key, gitlabHost),
  jira: (_, settings, key) => tracks(() => jira(settings, key), settings),
  linear: (_, settings, key) => tracks(() => linear(settings, key), settings),
  slack: async (team, settings, key) => {
    try {
      const chat = chatOf("slack", team, settings, key);
      const thread = await chat.post({ head: `Anything Factory is connected: ${team}'s questions come here`, parts: [], options: [], how: "Answer each in its thread.", link: null, about: null,
      buttons: [] }); // prettier-ignore
      // Reading the thread takes another scope than writing it.
      await chat.replies?.(thread, thread);
      return { said: "It posted a message to the channel, and can read what's under it. Only the people you named are heard." };
    } catch (error) {
      return { problem: (error as Error).message };
    }
  },
  teams: async (team, settings, key) => {
    try {
      await chatOf("teams", team, settings, key).say("", `Anything Factory is connected: ${team}'s questions come here.`);
      const answers = listOf(connectionOf(team, "events"), "from").includes("teams");
      return {
        said: `It posted a card to the channel.${answers ? "" : ` To answer there too, make an outgoing webhook in Teams and connect it: a6g connect events --team ${team} --from teams`}`,
      };
    } catch (error) {
      return { problem: (error as Error).message };
    }
  },
  otel: async (_team, settings, key) => {
    // An export of nothing: it's taken or refused as any other.
    const url = `${(settingOf(settings, "url") ?? "").replace(/\/$/, "")}/v1/metrics`;
    const header = settingOf(settings, "header");
    const headers = { "Content-Type": "application/json", ...(header ? { [header]: key } : {}) };
    const answer = await call(url, { method: "POST", headers, body: JSON.stringify({ resourceMetrics: [] }) });
    return answer.ok ? { said: "It took an empty export. The metrics go each minute; docs/connections.md lists them." } : { problem: saidBy(answer) };
  },
  issues: (team, settings) => tracks(() => githubIssues(repositoryOf(readRegistry(team)?.home ?? ""), settings), settings),
};
async function tracks(open: () => Tracker, settings: Settings): Promise<Try> {
  try {
    return {
      said: `It reaches ${await open().reach()}. An open issue there with the label ${settingOf(settings, "label") ?? "a6g"} is now a request to the team.`,
    };
  } catch (error) {
    return { problem: (error as Error).message };
  }
}
// Whether a host's sign-in reaches the team's repository.
async function reaches(name: string, settings: Settings, key: string, open: (at: At) => Promise<Host>): Promise<Try> {
  const entry = readRegistry(name);
  if (!entry) return { problem: `${name} isn't registered on this machine` };
  try {
    const team = loadTeam(entry.home, { strict: false });
    const at = whereOf(entry.home, team);
    if (!at) return { problem: "the team's checkout has no remote" };
    const host = await open({ ...at, trying: { settings, key } });
    const problem = await host.reach();
    if (problem) return { problem };
    const through = host.title.toLowerCase();
    return {
      said: `It reaches ${host.repo}.${team.merge.through === through ? "" : ` The team merges through it once its team.json has "merge": {"through": "${through}"}.`}`,
    };
  } catch (error) {
    return { problem: (error as Error).message };
  }
}

// The team named, or the one this folder is in, or the only one registered here.
export function teamNamed(options: Options): string {
  const given = text(options["team"]);
  if (given)
    return readRegistry(given) || Object.keys(connectionsOf(given)).length
      ? given
      : die(`no team ${given} is registered on this machine (a6g teams lists them)`);
  const home = findHome();
  const here = home ? readJson<{ name?: string }>(teamFile(home))?.name : undefined;
  if (here && readRegistry(here)) return here;
  const all = existsSync(teamsDir) ? readdirSync(teamsDir).filter((name) => name.endsWith(".json")) : [];
  if (all.length === 1) return all[0]?.replace(/\.json$/, "") ?? "";
  return die("say which team: --team <name>");
}

const flagsOf = (kind: KindId): string =>
  Object.entries(KINDS[kind].fields)
    .map(([name, field]) => (field.needed ? `--${name} <…>` : `[--${name} <…>]`))
    .join(" ");

function valueOf(kind: KindId, name: string, field: Field, given: string | undefined): string | string[] | undefined {
  if (given === undefined) return undefined;
  const values = field.many ? given.split(",").map((one) => one.trim()).filter(Boolean) : [given.trim()]; // prettier-ignore
  const wrong = values.find((one) => !one || (field.fits && !field.fits.test(one)));
  if (wrong !== undefined || !values.length) die(`--${name}: ${field.says}${wrong ? `, not ${wrong}` : ""}`);
  if (kind === "webhooks" && name === "only")
    for (const one of values) if (!isEventType(one)) die(`--only: no event ${one} (docs/connections.md lists them)`);
  return field.many ? values : values[0];
}

export async function connectKind(
  kind: KindId,
  argv: string[],
  { ask, askHidden }: { ask(question: string): Promise<string>; askHidden(question: string): Promise<string> }
): Promise<number> {
  const { options, positional } = parseArgs(argv, { booleans: ["test"] });
  const { title, fields, key: wanted, reads, writes } = KINDS[kind];
  const usage = `a6g connect ${kind} --team <team> ${flagsOf(kind)}`;
  if (positional.length) die(`usage: ${usage}`);
  for (const name of Object.keys(options)) if (!["team", "test", ...Object.keys(fields)].includes(name)) die(`no --${name} here; usage: ${usage}`);
  const team = teamNamed(options);
  const previous = connectionOf(team, kind);
  if (options["test"]) return testAgain(kind, team, previous);
  if (kind === "events") return connectSource(team, options, previous, askHidden);

  const interactive = Boolean(process.stdin.isTTY);
  if (interactive) console.info(`${title}, for ${team}.\n  Reads: ${reads}.\n  Writes: ${writes}.\n`);
  const settings: Settings = { connectedAt: previous?.connectedAt ?? new Date().toISOString() };
  for (const [name, field] of Object.entries(fields)) {
    let value = valueOf(kind, name, field, text(options[name])) ?? previous?.[name];
    if (value === undefined && field.needed && interactive) value = valueOf(kind, name, field, (await ask(`${field.says}: `)) || undefined);
    if (value === undefined && field.needed) die(`--${name}: ${field.says}\nusage: ${usage}`);
    if (value !== undefined) settings[name] = value;
  }
  if (["jira", "linear", "issues"].includes(kind) && !readRegistry(team)?.tasks)
    die(`${team} keeps no feature requests (its board is GitHub issues, or it isn't registered here), so there's nothing to keep in step`);
  let key = "";
  const kept = wanted === "made" && previous ? readKeyOf(team, kind) : null;
  if (wanted === "made") key = kept ?? makeSecret();
  else if (wanted && keyed(kind, settings)) {
    let given: string;
    if (!interactive) given = readFileSync(0, "utf8").trim();
    else if (kind !== "github") given = await askHidden(`${wanted.says} (it isn't shown): `);
    else {
      const path = (await ask(`Where is ${wanted.says}? `)).trim();
      if (!existsSync(path)) die(`no file ${path}`);
      given = readFileSync(path, "utf8");
    }
    key = (kind === "github" ? appKey(given) : given) ?? "";
    if (!wanted.fits.test(key)) die(`that isn't ${wanted.says}`);
  }
  const tried = await TESTS[kind](team, settings, key);
  if ("problem" in tried) {
    console.error(`a6g: ${title} didn't work: ${tried.problem}. Nothing was saved.`);
    return 1;
  }
  if (keyed(kind, settings) && !storeKeyOf(team, kind, key)) die("the test worked, but the key couldn't be saved in this machine's secret store", 1);
  saveConnection(team, kind, settings);
  if (healthOf(team)[kind]?.problem) recordHealth(team, kind, null);
  console.info(`a6g: ${title} is on for ${team}.${tried.said ? ` ${tried.said}` : ""}`);
  if (wanted === "made" && !kept) console.info(`  Its signing secret, for the other side, shown this once: ${key}`);
  console.info(`  a6g disconnect ${kind} --team ${team} turns it off.`);
  return 0;
}

async function testAgain(kind: KindId, team: string, settings: Settings | null): Promise<number> {
  const key = kind === "events" || !keyed(kind, settings) ? "" : readKeyOf(team, kind);
  if (!settings || key === null) die(`${KINDS[kind].title} isn't connected for ${team}: a6g connect ${kind} --team ${team}`);
  const tried = await TESTS[kind](team, settings, key);
  recordHealth(team, kind, "problem" in tried ? tried.problem : null);
  if ("problem" in tried) {
    console.error(`a6g: ${KINDS[kind].title}: ${tried.problem}`);
    return 1;
  }
  console.info(`a6g: ${KINDS[kind].title} works for ${team}.`);
  return 0;
}

// The senders that take a secret of ours; the others make their own, and it's typed here.
const OURS: readonly string[] = ["a6g", "github", "jira"];
async function connectSource(
  team: string,
  options: Options,
  previous: Settings | null,
  askHidden: (question: string) => Promise<string>
): Promise<number> {
  const source = text(options["from"]);
  const given = valueOf("events", "port", KINDS.events.fields["port"] as Field, text(options["port"]));
  if (!source && previous && typeof given === "string") return movePort(given);
  if (!isSource(source)) die(`--from: who sends them: ${SOURCES.join(", ")}`);
  const port = given ?? settingOf(previous, "port");
  const others = taking();
  if (others.teams.some((other) => other !== team) && Number(port ?? DEFAULT_PORT) !== others.port)
    die(`this machine's listener is at port ${others.port}, for every team on it: leave --port out, or use that`);
  if (await portTaken(Number(port ?? DEFAULT_PORT)))
    die(`port ${port ?? DEFAULT_PORT} on this machine is taken by another program: give another with --port <number>. Nothing was saved`, 1);
  const ours = OURS.includes(source);
  const key = ours
    ? makeSecret()
    : process.stdin.isTTY
      ? await askHidden(`${source}'s signing secret (it isn't shown): `)
      : readFileSync(0, "utf8").trim();
  if (key.length < 8 || /\s/.test(key)) die(`that isn't ${source}'s signing secret`);
  if (!storeKeyOf(team, `in-${source}`, key)) die("the secret couldn't be saved in this machine's secret store", 1);
  const from = [...new Set([...listOf(previous, "from"), source])];
  saveConnection(team, "events", { connectedAt: previous?.connectedAt ?? new Date().toISOString(), from, ...(port ? { port } : {}) });
  console.info(`a6g: ${team} takes signed events from ${source}, at http://127.0.0.1:${port ?? DEFAULT_PORT}/in/${team}/${source}
  It listens on this machine only: give it an address outside with a tunnel or proxy of your own, and point ${source === "a6g" ? "your tool" : source} at that.`);
  if (ours) console.info(`  Its signing secret, for the other side, shown this once: ${key}`);
  return 0;
}

// The one listener to another port, for each team here that takes events: their senders' secrets stay as they are.
async function movePort(port: string): Promise<number> {
  const { teams, port: was } = taking();
  if (Number(port) !== was && (await portTaken(Number(port)))) die(`port ${port} on this machine is taken by another program too: give another`, 1);
  for (const team of teams) saveConnection(team, "events", { ...(connectionOf(team, "events") as Settings), port });
  console.info(
    `a6g: signed events come in at port ${port} on this machine now, for ${teams.join(", ")}. Point your tunnel or proxy at it; their secrets stay as they are.`
  );
  return 0;
}

export function disconnectKind(kind: KindId, argv: string[]): number {
  const { options } = parseArgs(argv);
  const team = teamNamed(options);
  const { title } = KINDS[kind];
  // One source of several.
  const source = kind === "events" ? text(options["from"]) : undefined;
  const settings = connectionOf(team, kind);
  if (source && settings) {
    const left = listOf(settings, "from").filter((one) => one !== source);
    if (left.length === listOf(settings, "from").length) die(`${team} takes no events from ${source}`);
    if (left.length) {
      forgetKeyOf(team, `in-${source}`);
      saveConnection(team, kind, { ...settings, from: left });
      console.info(`a6g: ${team} takes no more events from ${source}.`);
      return 0;
    }
  }
  console.info(
    removeConnection(team, kind)
      ? `a6g: ${title} is off for ${team}${KINDS[kind].key ? ", and its key is gone from this machine" : ""}.`
      : `a6g: ${title} wasn't connected for ${team}`
  );
  return 0;
}

// For a6g connect: a line or two for each connection there is, and nothing at all where there's none.
export function connectionsStatus(): void {
  for (const team of connectedTeams()) {
    const all: Connections = connectionsOf(team);
    const health = healthOf(team);
    for (const kind of KIND_IDS) {
      const settings = all[kind];
      if (!settings) continue;
      const { title, reads, writes } = KINDS[kind];
      const kept = kind === "events" || !keyed(kind, settings) || hasKeyOf(team, kind);
      const state = !kept
        ? `its key isn't in this machine's secret store any more: a6g connect ${kind} --team ${team}`
        : health[kind]?.problem
          ? `FAILING since ${localTime(new Date(health[kind]?.since ?? health[kind]?.at ?? 0))}: ${health[kind]?.problem}`
          : health[kind]
            ? `last looked at ${localTime(new Date(health[kind]?.at ?? 0))}`
            : "not looked at yet";
      const what = kind === "events" ? ` from ${listOf(settings, "from").join(", ")}` : "";
      console.info(
        `${kind}  ${team}: ${title}${what}, since ${localTime(new Date(settings.connectedAt))}, ${state}\n    reads ${reads}; writes ${writes}`
      );
    }
  }
}

export async function connectionJobs(what: string, argv: string[]): Promise<number> {
  if (what === "listen") return listen();
  const team = argv[0];
  if (!team || !readRegistry(team)) die("usage: a6g connect run <team>");
  const said = await runConnections(team);
  if (said === false) {
    console.info(`a6g: another look at ${team}'s connections is under way`);
    return 0;
  }
  for (const [kind, problem] of Object.entries(said)) console.info(`${kind}: ${problem ?? "ok"}`);
  return 0;
}
