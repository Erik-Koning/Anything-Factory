// a6g handoffs: who does each hand-off on a team, code by a rule or someone's judgment (lib/handoffs.ts).
//
//   a6g handoffs [show] [<team>|<checkout>] [--json]   the map in force: the default, with the team's changes
//   a6g handoffs check [<team>|<checkout>]             whether the team's .a6g/handoffs.json holds up, every problem listed
//   a6g handoffs graph [<team>|<checkout>] [--out <file>]   the map as a BetterDiagrams document
//   a6g handoffs init [<team>|<checkout>]              the operator's: a .a6g/handoffs.json to change, which changes nothing yet
//   a6g handoffs use [<team>] <pack>                   the operator's: starts from another pack, keeping the team's own changes
//   a6g handoffs mode [<team>] shadow|half|on|off      the operator's: how far code goes with the map
//   a6g handoffs try [<team>] <pack>|<file>            what a map would have done over the team's own history, beside today's
//   a6g handoffs history | back [<team>]               every version there has been, and the operator's way back to the one before
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { type LoadedTeam, loadTeam } from "../config.ts";
import {
  actionWords,
  builtIn,
  checkWords,
  DECIDERS,
  eventOf,
  everyWords,
  exceptionWords,
  FLOORS,
  handoffsDiagram,
  type Handoffs,
  handoffsFile,
  loadHandoffs,
  type Mode,
  MODES,
  modeWords,
  packLayers,
  packNames,
  readHandoffsFile,
  resolveHandoffs,
  STAGE_WORDS,
  WHO,
} from "../handoffs.ts";
import { checkoutAt, defaultRunDir, findHome, readRegistry } from "../paths.ts";
import { HANDOFFS_SCHEMA, mapBack, mapVersions, noteMapVersion, tryWords } from "../maps.ts";
import { releaseLayer } from "../release/layer.ts";
import { quantile, replay } from "../replay.ts";
import { inTeam, operatorOnly } from "../session.ts";
import { stepProblems } from "../steps.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { parseArgs, text, writeJson } from "../util.ts";

const USAGE =
  "usage: a6g handoffs [show|check|graph|init|use|mode|try|history|back] [<team>|<checkout>] [<pack>|<file>|shadow|half|on|off] [--json] [--out <file>]";
const VERBS = ["show", "check", "graph", "init", "use", "mode", "try", "history", "back"];
// Those that name something last, with the team before it or none.
const LAST = ["use", "mode", "try"];

// Whether the map has a hand-off code takes from someone: with none, no mode of it changes anything.
const givesCode = (map: Handoffs): boolean => Object.values(map.handoffs).some((h) => h.by === "code" && !builtIn(h.on));
// What the operator does next, from where the map stands: from the planner doing it all to code on every task, and back.
export function nextStep(map: Handoffs, team: string): string {
  const mode = (to: Mode): string => `a6g handoffs mode ${team} ${to}`;
  if (!givesCode(map))
    return `To let code do the routine: a6g handoffs try ${team} flow plays your own history back against that pack, and a6g handoffs use ${team} flow starts it in shadow, where code only writes down what it would do.`;
  return {
    off: `Next: ${mode("shadow")}, and code writes down what it would do.`,
    shadow: `Next, after some days: a6g dispatch report ${team} says how often the team did the same, and ${mode("half")} gives code the odd-numbered tasks.`,
    half: `Next: a6g dispatch report ${team} compares the halves, and ${mode("on")} gives code the rest. ${mode("off")} gives it all back to the planner.`,
    on: `${mode("off")} gives it all back to the planner.`,
  }[map.mode];
}

const runOf = (team: string): string => process.env.A6G_RUN ?? readRegistry(team)?.run ?? defaultRunDir(team);
// A map as its file has it but for the pin, which is what trying one is for.
const unpinned = (raw: unknown): unknown => (typeof raw === "object" && raw !== null && "pin" in raw ? { ...raw, pin: undefined } : raw);

function homeOf(named: string | undefined): string {
  if (!named) {
    const here = findHome();
    if (here) return here;
    throw new Error(`no team here; name one\n${USAGE}`);
  }
  const entry = readRegistry(named);
  if (entry) return entry.home;
  const folder = checkoutAt(named);
  if (folder) return folder;
  throw new Error(`no team ${named}, and no .a6g/team.json in it as a folder\n${USAGE}`);
}

// The team's history against a pack or a map in a file, and against the map in force.
async function tryMap(home: string, team: LoadedTeam, named: string | undefined): Promise<number> {
  if (team.board.type !== "tasks") {
    console.error("handoffs: this team's board isn't a task graph, so there's no history to try a map on");
    return 2;
  }
  let raw: unknown;
  if (named && packNames().includes(named)) raw = { ...(readHandoffsFile(home) as object), extends: named };
  // A member in a container has only the packs: a file it names here would be read as the operator.
  else if (named && !process.env.A6G_BOX && existsSync(resolve(named))) raw = JSON.parse(readFileSync(resolve(named), "utf8"));
  else {
    console.error(`handoffs: try which map? One of ${packNames().join(", ")}, or a file\n${USAGE}`);
    return 2;
  }
  const release = releaseLayer(home, team);
  const { map, problems } = resolveHandoffs(unpinned(raw), team, { release });
  const file = readHandoffsFile(home);
  const today = resolveHandoffs(unpinned(file), team, { release });
  if (problems.length || today.problems.length) {
    const [what, wrong] = problems.length ? ["it", problems] : ["the team's own .a6g/handoffs.json", today.problems];
    console.error(`handoffs: ${what} doesn't hold up:\n${wrong.map((p) => `  ${p}`).join("\n")}`);
    return 2;
  }
  const store = await openTeamStore(team, runOf(team.name), home);
  try {
    const all = await store.tasks.all();
    console.info(`${team.title}: ${all.length} tasks played back against the ${map.pack.name} pack (${map.hash})`);
    for (const line of tryWords(map, today.map, all, team)) console.info(`  ${line}`);
    const pin = (file as { pin?: unknown }).pin;
    if (pin !== undefined && pin !== map.pack.hash)
      console.info(
        `This team's file pins its pack at ${JSON.stringify(pin)}; the ${map.pack.name} pack is ${map.pack.hash} now. a6g handoffs use ${map.pack.name} pins that.`
      );
    return 0;
  } finally {
    await store.close();
  }
}

export async function handoffs(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["json"] });
  const verb = VERBS.includes(positional[0] ?? "") ? (positional.shift() as string) : "show";
  if (positional.length > (LAST.includes(verb) ? 2 : 1)) {
    console.error(USAGE);
    return 2;
  }
  const home = homeOf(LAST.includes(verb) && positional.length < 2 ? undefined : positional[0]);
  const file = handoffsFile(home);

  if (verb === "init" || verb === "use") {
    operatorOnly(`handoffs ${verb}`);
    const wanted = verb === "use" ? positional.pop() : "classic";
    if (!wanted || !packNames().includes(wanted)) {
      console.error(`handoffs: which pack? a6g handoffs use [<team>] ${packNames().join("|")}`);
      return 2;
    }
    if (verb === "init" && existsSync(file)) {
      console.error(`handoffs: ${file} is there already; a6g handoffs check says whether it holds up`);
      return 2;
    }
    const was = readHandoffsFile(home) as Record<string, unknown>;
    // A file that pins its pack pins the one it's given.
    const pin = was["pin"] === undefined ? {} : { pin: packLayers(wanted).hash };
    const next =
      verb === "init"
        ? { $schema: HANDOFFS_SCHEMA, extends: wanted, mode: "off", handoffs: {} }
        : { $schema: HANDOFFS_SCHEMA, ...was, extends: wanted, ...pin };
    const team = loadTeam(home, { strict: false });
    const { map, problems } = resolveHandoffs(next, team, { release: releaseLayer(home, team) });
    if (problems.length) {
      console.error(`handoffs: that wouldn't hold up, so nothing was written:\n${problems.map((p) => `  ${p}`).join("\n")}`);
      return 2;
    }
    noteMapVersion(home, runOf(team.name), team);
    writeJson(file, next);
    noteMapVersion(home, runOf(team.name), team);
    console.info(
      verb === "init"
        ? `handoffs: wrote ${file}. It changes nothing yet: name a hand-off (a6g handoffs) and what to change, then a6g handoffs check.`
        : `handoffs: the ${wanted} pack. ${modeWords(map.mode)} Commit ${relative(home, file)}; a6g handoffs back undoes it.\n${nextStep(map, team.name)}`
    );
    return 0;
  }
  if (verb === "mode") {
    operatorOnly("handoffs mode");
    const wanted = positional.at(-1) as Mode;
    if (!MODES.includes(wanted)) {
      console.error(`handoffs: which mode? a6g handoffs mode [<team>] ${MODES.join("|")}`);
      return 2;
    }
    const team = loadTeam(home, { strict: false });
    const now = loadHandoffs(home, team);
    if (now.mode === wanted) {
      console.info(`handoffs: it's that already. ${modeWords(wanted)}`);
      return 0;
    }
    if (wanted !== "off" && !givesCode(now)) {
      console.error(`handoffs: the ${now.pack.name} pack gives code nothing to take, so nothing was changed.\n${nextStep(now, team.name)}`);
      return 2;
    }
    noteMapVersion(home, runOf(team.name), team);
    writeJson(file, { $schema: HANDOFFS_SCHEMA, ...(readHandoffsFile(home) as object), mode: wanted });
    noteMapVersion(home, runOf(team.name), team);
    console.info(
      `handoffs: ${modeWords(wanted)} Commit ${relative(home, file)}; a6g handoffs back undoes it.\n${nextStep({ ...now, mode: wanted }, team.name)}`
    );
    return 0;
  }
  if (verb === "history" || verb === "back") {
    const team = loadTeam(home, { strict: false });
    const run = runOf(team.name);
    if (verb === "history") {
      // (One in a container may read, and writes nothing in the run folder.)
      if (!process.env.A6G_BOX) noteMapVersion(home, run, team);
      const versions = mapVersions(run);
      console.info(
        versions.length
          ? versions.map((v) => `${v.at.slice(0, 16)}  ${v.hash}  ${v.why}${v.undone ? ` (gone back from, ${v.undone.slice(0, 16)})` : ""}`).join("\n")
          : "handoffs: this team has never had a file of its own, so there's no version of one"
      );
      return 0;
    }
    operatorOnly("handoffs back");
    const back = mapBack(home, run, team);
    if (!back) {
      console.error("handoffs: no earlier version to go back to");
      return 2;
    }
    console.info(
      `handoffs: back to ${back.text === null ? back.why : `${back.hash} (${back.why})`}. a6g handoffs history has what it replaced. Commit ${relative(home, file)}.`
    );
    return 0;
  }

  const team = loadTeam(home, { strict: false });
  if (verb === "try") return tryMap(home, team, positional.at(-1));
  const map = loadHandoffs(home, team);
  const own = `${map.pack.name === "classic" ? "" : `the ${map.pack.name} pack, `}${map.changed.length ? `${map.changed.length} changed in ${relative(home, file)}: ${map.changed.join(", ")}` : map.pack.name === "classic" ? "the default, unchanged" : "unchanged"}`;
  if (verb === "check") {
    console.info(`handoffs: ${Object.keys(map.handoffs).length} hand-offs hold up (${own}). ${modeWords(map.mode)}`);
    const wrong = stepProblems(home, team.branch, map.steps);
    if (wrong.length) console.error(`But a step can't run as it is:\n${wrong.map((p) => `  ${p}`).join("\n")}`);
    return wrong.length ? 1 : 0;
  }
  if (verb === "graph") {
    // An agent's goes in the run folder, never over a file of the team's.
    const asked = text(options["out"]);
    if (asked && inTeam()) operatorOnly("handoffs graph --out");
    const out = asked ? resolve(asked) : join(process.env.A6G_RUN ?? defaultRunDir(team.name), "handoffs-graph.json");
    writeJson(out, handoffsDiagram(map, team.title));
    console.info(`handoffs: ${out}. Open it with npx @mosphere/better-diagrams ${out}`);
    return 0;
  }
  if (options["json"]) {
    console.info(JSON.stringify(map, null, 2));
    return 0;
  }
  console.info(`${team.title}: who does each hand-off (${own})\n${modeWords(map.mode)}${inTeam() ? "" : `\n${nextStep(map, team.name)}`}`);
  for (const who of DECIDERS) {
    const here = Object.entries(map.handoffs).filter(([, h]) => h.by === who);
    if (!here.length) continue;
    console.info(`\n${WHO[who]}`);
    for (const [id, h] of here) {
      const goes = h.from === h.to ? STAGE_WORDS[h.from] : `${STAGE_WORDS[h.from]} → ${STAGE_WORDS[h.to]}`;
      console.info(`  ${id.padEnd(12)} ${goes.padEnd(24)} when ${eventOf(h.on)?.says}: ${h.do.map(actionWords).join(", then ")}`);
      const more = exceptionWords(h);
      if (more.length) console.info(`  ${"".padEnd(37)} ${more.join(". ")}`);
    }
  }
  const extra = [
    ...Object.entries(map.checks).map(([id, c]) => `  ${id.padEnd(16)} ${c.title}. ${checkWords(c)}`),
    ...Object.entries(map.schedules).map(
      ([id, s]) => `  ${id.padEnd(16)} ${everyWords(s.every)}: ${s.title}, ${s.by === "code" ? "by code" : "by the planner"}`
    ),
    ...Object.entries(map.steps).map(([id, s]) => `  ${id.padEnd(16)} runs ${s.run} (gives ${s.gives}, ${s.timeLimitMin} min at most)`),
  ];
  if (extra.length) console.info(`\nThe team's checks, schedules and steps\n${extra.join("\n")}`);
  console.info(`\nWhatever the map says\n${FLOORS.map((line) => `  ${line}`).join("\n")}`);
  return 0;
}
