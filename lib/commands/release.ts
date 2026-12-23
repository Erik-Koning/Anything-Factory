// a6g release status | settings: what stands between the team's work and its users (lib/release.ts). The team promotes
// nothing (Article 3): this says when there's something worth the operator's yes, and what would go wrong with it now.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { LoadedTeam } from "../config.ts";
import {
  cantUndo,
  keepNames,
  namesFrom,
  productionNames,
  recordsOf,
  type SettingGap,
  settingGaps,
  settingsRead,
  type Unreleased,
  unreleased,
} from "../release.ts";
import { asOperator, teamSession } from "../session.ts";
import { isWhole, wholeLine } from "../tasks/journey.ts";
import type { Task } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { Refused } from "../tasks/store.ts";
import { parseArgs, text as optionText } from "../util.ts";

export const USAGE = `usage: a6g release status [--json]
         what's merged and not promoted, whether its journeys are whole, which settings the code reads that production
         hasn't set, and the changes to stored data that can't be undone
       a6g release settings --file <names.txt>
         (the operator) the names production has set, one a line, never a value: such as the list of keys your host or
         secret manager prints`;

export interface ReleaseState {
  waiting: Unreleased | null;
  most: number | null;
  journeys: { id: string; title: string; stands: string }[];
  names: { at: string; count: number } | null;
  // What production lacks, null until the operator has given its names.
  settings: SettingGap[] | null;
  read: number;
  data: string[];
  // What stops it, each in a line; empty when it's ready.
  stops: string[];
}

export function releaseState(home: string, team: LoadedTeam, all: Task[]): ReleaseState {
  const waiting = unreleased(home, team, all);
  const read = settingsRead(home, `refs/heads/${team.branch}`);
  const names = productionNames(home);
  const settings = names ? settingGaps(read, names.names, recordsOf(all)) : null;
  // A setting with a default in the code, that no journey says it needs, works without being set.
  const lacking = (settings ?? []).filter((s) => !s.hasDefault || s.journeys.length > 0);
  // The journeys with work in what waits: those are what a promotion would give people.
  const touched = new Set((waiting?.tasks ?? []).map((t) => t.parent).filter(Boolean));
  const journeys = all
    .filter((j) => isWhole(j) && touched.has(j.id) && j.status !== "rejected")
    .map((j) => ({ id: j.id, title: j.title, stands: j.status === "done" ? "whole" : (wholeLine(j, all) ?? "") }));
  const diff = waiting
    ? (spawnSync("git", ["diff", "--no-renames", "--no-color", `${waiting.ref}...refs/heads/${team.branch}`], {
        cwd: home,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      }).stdout ?? "")
    : "";
  const data = cantUndo(diff);
  const serious = all.filter((t) => t.status !== "done" && t.status !== "rejected" && (t.severity === "blocker" || t.severity === "major"));
  const unfinished = journeys.filter((j) => j.stands !== "whole");
  return {
    waiting,
    most: team.release.maxTasks,
    journeys,
    names: names ? { at: names.at, count: names.names.length } : null,
    settings: settings ? lacking : null,
    read: read.length,
    data,
    stops: [
      ...(waiting
        ? []
        : [
            `there's no copy of the branch you promote into (${team.push?.pullRequest ?? team.base}) in the team's checkout, so what's waiting can't be told`,
          ]),
      ...unfinished.map((j) => `journey #${j.id} isn't whole: ${j.stands}`),
      ...(serious.length
        ? [
            `${serious.length} blocker or major task${serious.length === 1 ? " is" : "s are"} open: ${serious
              .slice(0, 6)
              .map((t) => `#${t.id}`)
              .join(", ")}`,
          ]
        : []),
      ...(settings === null ? ["the names production has set aren't known: the operator gives them (a6g release settings --file <names.txt>)"] : []),
      ...lacking
        .slice(0, 12)
        .map(
          (s) =>
            `production lacks ${s.name}${s.without ? ` (journey ${s.journeys.map((id) => `#${id}`).join(", ")}: without it, ${s.without})` : ""}${s.at[0] ? `, read at ${s.at[0]}` : ""}`
        ),
      ...(lacking.length > 12 ? [`production lacks ${lacking.length - 12} more settings (a6g release status --json lists them)`] : []),
    ],
  };
}

export function releaseText(s: ReleaseState, now = Date.now()): string {
  const n = s.waiting?.tasks.length ?? 0;
  const days = s.waiting?.since ? Math.floor((now - Date.parse(s.waiting.since)) / 86_400_000) : null;
  const features = s.waiting?.tasks.filter((t) => t.kind === "feature").length ?? 0;
  return [
    s.waiting
      ? `Waiting to be promoted into ${s.waiting.ref.replace(/^refs\/(heads|remotes)\//, "")}: ${n} merged task${n === 1 ? "" : "s"} (${features} feature${features === 1 ? "" : "s"})${days === null ? "" : `, over ${days} day${days === 1 ? "" : "s"}`}${s.most === null ? "" : `; no new idea is started past ${s.most}`}.`
      : null,
    s.journeys.length ? `Journeys in it: ${s.journeys.map((j) => `#${j.id} ${j.title} (${j.stands})`).join("; ")}.` : null,
    s.names ? `Settings: the code reads ${s.read}; production had ${s.names.count} set on ${s.names.at.slice(0, 10)}.` : null,
    s.data.length
      ? `Can't be undone by a revert:\n${s.data
          .slice(0, 12)
          .map((d) => `- ${d}`)
          .join("\n")}`
      : null,
    s.stops.length
      ? `Not ready:\n${s.stops.map((stop) => `- ${stop}`).join("\n")}`
      : "Ready: every journey in it is whole, nothing serious is open, and production has what the code reads.",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function release(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["json", "help"] });
  const [command = "status"] = positional;
  if (command === "help" || options["help"]) {
    console.info(USAGE);
    return 0;
  }
  try {
    const { home, team, run } = teamSession();
    if (command === "settings") {
      if (!asOperator()) throw new Refused("the names production has set are the operator's to give");
      const file = optionText(options["file"]);
      if (!file) throw new Refused(`give a file of names, one a line: --file <names.txt>\n${USAGE}`);
      const { names, refused } = namesFrom(readFileSync(resolve(file), "utf8"));
      if (refused)
        throw new Refused(`${refused} line${refused === 1 ? " isn't" : "s aren't"} a bare name. Give names only, never a value: nothing was kept`);
      if (!names.length) throw new Refused("no names in that file");
      keepNames(home, names);
      console.info(`release: kept the ${names.length} names production has set`);
      return 0;
    }
    if (command !== "status") throw new Refused(`no command ${command}\n${USAGE}`);
    if (team.board.type !== "tasks") throw new Refused("this team's board is GitHub issues, so what's waiting can't be told");
    const store = await openTeamStore(team, run, home);
    try {
      const state = releaseState(home, team, await store.tasks.all());
      console.info(
        options["json"] === true
          ? JSON.stringify({ ...state, waiting: state.waiting && { ...state.waiting, tasks: state.waiting.tasks.map((t) => t.id) } }, null, 2)
          : releaseText(state)
      );
      return state.stops.length ? 1 : 0;
    } finally {
      await store.close();
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(`release: ${error.message}`);
    return 2;
  }
}
