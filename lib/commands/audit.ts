// a6g audit: a team's audit trail (lib/tasks/trail.ts), or its organisation's: shown, checked, and taken elsewhere. The
// operator's: the guard refuses it to the team.
//
//   a6g audit show <team> [--last N] [--organisation]        the newest entries, the last first
//   a6g audit verify <team> [--organisation] [--accept]      whether each still follows the one before
//   a6g audit verify --file <export>                          the same of an export, wherever it's kept
//   a6g audit export <team> [--organisation] [--csv] [--since <day>]   every entry, on stdout: JSON lines, or CSV
import { existsSync, readFileSync } from "node:fs";
import { keptOrganisation } from "../organisation.ts";
import { readRegistry } from "../paths.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { checkExport, closeOf, csvHead, csvLine, everyEntry, organisationChain, reportWords, type TrailEntry, type TrailStore } from "../tasks/trail.ts";
import { acceptTrail, checkTeamTrail, FILES, flushNotes, keepsTrail } from "../trail.ts";
import { die, localTime, parseArgs, text } from "../util.ts";

const USAGE =
  "usage: a6g audit show <team> [--last N] [--organisation]\n       a6g audit verify <team> [--organisation] [--accept] | verify --file <export>\n       a6g audit export <team> [--organisation] [--csv] [--since <day>]";
const LAST = { usual: 30, most: 1000 };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// An entry in a line: when, who, what to what.
export const entryWords = (e: TrailEntry): string =>
  [
    String(e.seq).padStart(6),
    localTime(new Date(e.at)),
    `${e.who}${e.for ? ` for ${e.for}` : ""}`,
    [e.does, e.target, e.detail && `(${e.detail})`, e.commit && `at ${e.commit.slice(0, 9)}`].filter(Boolean).join(" "),
  ].join("  ");

const write = (line: string): Promise<void> =>
  new Promise((done) => {
    if (process.stdout.write(`${line}\n`)) done();
    else process.stdout.once("drain", done);
  });

export async function audit(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["organisation", "accept", "csv"] });
  const [verb = "", name] = positional;
  if (!["show", "verify", "export"].includes(verb) || positional.length > 2) die(USAGE);
  const file = text(options["file"]);
  if (verb === "verify" && file) {
    if (!existsSync(file)) die(`audit: there's no ${file}`);
    const report = checkExport(readFileSync(file, "utf8"));
    console.info([`${report.chain || "An export"}:`, ...reportWords(report)].join("\n"));
    return report.problems.length ? 1 : 0;
  }
  if (!name) die(USAGE);
  const entry = readRegistry(name) ?? die(`audit: no team ${name} on this machine (a6g teams)`);
  const team = { name: entry.name, tasks: entry.tasks ?? FILES };
  const last = text(options["last"]);
  if (last !== undefined && !(Number.isInteger(Number(last)) && Number(last) > 0)) die("audit: --last takes a number of entries");
  const since = text(options["since"]);
  if (since !== undefined && !DAY.test(since)) die("audit: --since takes a day, such as 2026-12-01");
  let chain = entry.name;
  if (options["organisation"]) {
    const organisation = keptOrganisation(entry.name, entry.run) ?? die(`audit: ${name} is in no organisation`);
    chain = organisationChain(organisation.id);
  }
  const store = await openStore(team, entry.run);
  try {
    const trail = chain === entry.name ? store.trail : store.trailOf?.(chain);
    if (!trail) die("audit: what an organisation does itself is kept where its web app is, and this team's tasks are files on this machine");
    if (!keepsTrail(team, entry.run) && !(await trail.head()))
      die(`audit: ${name} keeps no audit trail. Set "trail": true under "tasks" in its .a6g/team.json, then a6g register ${name}.`);
    // What was done a moment ago is noted and not in it yet; one that can't go in now is said by the watchdog.
    await flushNotes(store, entry.run).catch(() => {});
    if (verb === "verify") return await verify(store, entry.run, entry.name, chain, { accept: options["accept"] === true, team });
    return verb === "show"
      ? await show(trail, Math.min(Number(last ?? LAST.usual), LAST.most))
      : await exported(trail, chain, options["csv"] === true, since);
  } finally {
    await store.close();
  }
}

async function show(trail: TrailStore, last: number): Promise<number> {
  const head = await trail.head();
  const entries = head ? await trail.read(Math.max(1, head.seq - last + 1), head.seq + last) : [];
  console.info(entries.length ? entries.reverse().map(entryWords).join("\n") : "Nothing is in it yet.");
  return 0;
}

async function verify(
  store: Store,
  run: string,
  name: string,
  chain: string,
  { accept, team }: { accept: boolean; team: Parameters<typeof acceptTrail>[1] }
): Promise<number> {
  const report = await checkTeamTrail(store, run, name, chain);
  console.info([`${chain}:`, ...reportWords(report)].join("\n"));
  if (!report.problems.length) return 0;
  if (accept) {
    await acceptTrail(store, team, run, chain, report.problems.length);
    console.info("Taken as it is from here on: the trail says you did, and what's wrong before stays said by a6g audit verify.");
    return 0;
  }
  console.info(`If you know why (a database put back from a copy, say): a6g audit verify ${name}${chain === name ? "" : " --organisation"} --accept`);
  return 1;
}

async function exported(trail: TrailStore, chain: string, csv: boolean, since: string | undefined): Promise<number> {
  if (csv) await write(csvHead);
  let first: TrailEntry | null = null;
  let last: TrailEntry | null = null;
  let count = 0;
  for await (const entry of everyEntry(trail)) {
    // From the first of that day on, without a gap, so that an export of part of it can be checked too.
    if (!first && since && entry.at < since) continue;
    first ??= entry;
    last = entry;
    count++;
    await write(csv ? csvLine(entry) : JSON.stringify(entry));
  }
  if (!csv) await write(JSON.stringify(closeOf(chain, first, last, count)));
  return 0;
}
