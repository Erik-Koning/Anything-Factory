// a6g config: what a team's settings are and where each was set (lib/explain.ts). It changes none: the files are the
// operator's to edit, and a6g check says whether they hold up.
//
//   a6g config explain <setting> [<team>|<checkout>] [--json]   its value, which layer set it, what else it can be
//   a6g config [show] [<team>|<checkout>]                       what the team's own files set
import { loadTeam } from "../config.ts";
import { explain, ownSettings, settingsLike } from "../explain.ts";
import { checkoutAt, findHome, readRegistry } from "../paths.ts";
import { parseArgs } from "../util.ts";

const USAGE = "usage: a6g config [show] [<team>]   ·   a6g config explain <setting> [<team>] [--json]";
const MOST = 60;

const homeOf = (named: string | undefined): string | null => {
  if (!named) return findHome();
  const entry = readRegistry(named);
  return entry ? entry.home : checkoutAt(named);
};
const shown = (value: unknown): string => {
  if (value === undefined) return "not set";
  const text = JSON.stringify(value, null, 2);
  const lines = text.split("\n");
  return lines.length > MOST ? `${lines.slice(0, MOST).join("\n")}\n… (--json has it whole)` : text;
};

export async function config(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["json"] });
  const verb = ["show", "explain"].includes(positional[0] ?? "") ? (positional.shift() as string) : "show";
  const setting = verb === "explain" ? positional.shift() : undefined;
  if (positional.length > 1 || (verb === "explain" && !setting)) {
    console.error(USAGE);
    return 2;
  }
  const home = homeOf(positional[0]);
  if (!home) {
    console.error(
      positional[0] ? `config: no team ${positional[0]}, and no .a6g/team.json in it as a folder` : `config: no team here; name one\n${USAGE}`
    );
    return 2;
  }
  const team = loadTeam(home, { strict: false });
  if (verb === "show") {
    const own = ownSettings(team);
    if (options["json"]) console.info(JSON.stringify(own, null, 2));
    else
      console.info(
        `${team.title}: what its own files set. The rest is the factory's defaults: a6g config explain <setting>\n${own
          .map(({ file, settings }) => `\n${file}\n${settings.map((name) => `  ${name}`).join("\n") || "  nothing"}`)
          .join("\n")}`
      );
    return 0;
  }
  const found = explain(setting as string, team);
  if (!found) {
    const like = settingsLike(setting as string, team).slice(0, 12);
    console.error(
      `config: no setting ${setting}. ${like.length ? `Did you mean one of these?\n${like.map((name) => `  ${name}`).join("\n")}` : "a6g config shows the ones this team sets; docs/team.md lists them all."}`
    );
    return 2;
  }
  if (options["json"]) {
    console.info(JSON.stringify(found, null, 2));
    return 0;
  }
  console.info(
    [
      `${found.setting}: ${shown(found.value)}`,
      `  set by: ${found.from}`,
      ...(found.locked
        ? [`  locked by ${found.locked.by} to ${JSON.stringify(found.locked.to)}: ${found.locked.why} (a team may be stricter, never looser)`]
        : []),
      ...(Object.hasOwn(found, "written") ? [`  the file says ${JSON.stringify(found.written)}, and this is what holds on the team as it is`] : []),
      ...(found.says ? [`  what it is: ${found.says}`] : []),
      ...(found.can ? [`  it can be: ${found.can}`] : []),
      `  to change it: ${found.file}, yours to edit; then a6g check`,
      ...(found.under.length ? [`  under it: ${found.under.join(", ")}`] : []),
    ].join("\n")
  );
  return 0;
}
