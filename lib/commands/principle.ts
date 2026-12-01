// a6g principle …: the principles the operator confirmed with their answers (lib/tasks/principles.ts). A question the
// team raises may carry the principle that would settle it and others like it; the operator's answer confirms it (a6g
// task answer <id> --principle, or the web app's tick beside the answer), and from then on a council's seats may rest
// their choice on it, so the next question it covers is settled by the team and flagged, not asked. The operator ends
// one by withdrawing it here, or by overturning a decision that followed it.
import { asOperator, teamSession } from "../session.ts";
import { OPERATOR } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { principlesOf, withdrawPrinciple } from "../tasks/principles.ts";
import { Refused } from "../tasks/store.ts";
import { parseArgs } from "../util.ts";

export const USAGE = `usage: a6g principle <command>
  list [--all] [--json]   the principles you confirmed that are in force (--all: those that ended too, and why)
  withdraw <id>           yours: the team stops deciding by it. What it settled stands, for you to review
A principle is confirmed with an answer: a6g task answer <id> --recommended --principle takes the one the team wrote
with its question, and a6g task answer <id> "…" --principle "<in your words>" gives your own. Each is named for the
task it came from (p41 from #41). Overturning a decision that followed one ends it too (a6g decision review).`;

const actor = (): string => (asOperator() ? OPERATOR : process.env.A6G_ROLE || "unknown");

export async function principle(argv: string[]): Promise<number> {
  const [sub = "list", ...rest] = argv;
  if (!["list", "withdraw"].includes(sub)) {
    console.info(USAGE);
    return sub === "help" || sub === "--help" ? 0 : 2;
  }
  const { positional, options } = parseArgs(rest, { booleans: ["all", "json", "help"] });
  if (options["help"] === true) {
    console.info(USAGE);
    return 0;
  }
  try {
    const known = sub === "list" ? ["all", "json"] : [];
    const unknown = Object.keys(options).filter((key) => key !== "--" && !known.includes(key));
    if (unknown.length)
      throw new Refused(
        `a6g principle ${sub} takes ${known.length ? known.map((k) => `--${k}`).join(", ") : "no options"}, not ${unknown.map((k) => `--${k}`).join(", ")}`
      );
    const { home, team, run } = teamSession();
    if (team.board.type !== "tasks") throw new Refused("this team's board is GitHub issues (team.json board), so it keeps no principles");
    const store = await openTeamStore(team, run, home);
    try {
      if (sub === "withdraw") {
        const ended = await withdrawPrinciple(store, positional[0] ?? "", actor());
        console.info(`${ended.id} withdrawn: the team no longer decides by "${ended.text}". What it settled stands (a6g decision list).`);
        return 0;
      }
      const every = principlesOf(await store.tasks.all(), await store.decisions.all(), await store.controls.all());
      const shown = options["all"] ? every : every.filter((p) => !p.ended);
      if (options["json"]) console.info(JSON.stringify(shown, null, 2));
      else
        console.info(
          shown.length
            ? shown
                .map(
                  (p) =>
                    `${p.id.padEnd(6)} ${p.topic ? `${p.topic} · ` : ""}from #${p.task}, ${p.at.slice(0, 10)}${p.ended ? ` · ended: ${p.ended}` : ""}\n       ${p.text}`
                )
                .join("\n")
            : `no principles${every.length ? " in force (a6g principle list --all shows those that ended)" : " yet: one is confirmed with an answer (a6g task answer <id> --recommended --principle)"}`
        );
      return 0;
    } finally {
      await store.close();
    }
  } catch (error) {
    if (error instanceof Refused) {
      console.error(`principle: ${error.message}`);
      return 2;
    }
    throw error;
  }
}
