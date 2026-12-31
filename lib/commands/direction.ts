// a6g direction …: direction proposals (lib/tasks/direction.ts). When the team has capacity, the planner asks for a
// direction pass (or the operator does); the innovator drafts where the product goes next, a scope increase or a
// direction change, as one decision; the business lead reads it; the council weighs it, or the planner raises it; the
// operator answers it; and what they accepted is written into .a6g/direction.md in their words.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Team } from "../config.ts";
import { directionStateOf } from "../direction.ts";
import { acquire } from "../lock.ts";
import { asOperator, teamSession } from "../session.ts";
import {
  amendedDirection,
  answerDirection,
  askDirection,
  DIRECTION_VERDICTS,
  type DirectionVerdict,
  directionContext,
  directionDue,
  doneDirection,
  draftDirection,
  isDirection,
  PROPOSAL_WORDS,
  proposalsOf,
  proposalText,
  raiseDirection,
  readDirection,
  VERDICT_WORDS,
} from "../tasks/direction.ts";
import { OPERATOR, type Task, WITHHELD } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { Refused, type Store } from "../tasks/store.ts";
import { git, type Options, parseArgs, text as optionText } from "../util.ts";

export const USAGE = `usage: a6g direction <command>
  ask [--focus "an area, a kind of user, a market"] [--why "…"]
      (the planner, when a direction pass is due: the queue runs thin within the direction, a step back after some
       cycles, or a day with nothing to build. The operator, any time. One at a time; then start the innovator,
       briefed "a direction pass on task <id>")
  draft <task> --file <proposal.json>     the innovator: the proposal (a6g direction help draft shows its fields)
  read <task> --text "…" | --file <f>     the business lead: who gains and who pays, the measure, how it's told
  raise <task> --recommend "(a) … because …"
      (the planner, on a team with no council; with one, a6g council open <task> weighs it and raises it)
  answer <task> accept|smaller|later|no [--wording "the direction from now on"] [--until <days|YYYY-MM-DD>] [--reason "…"]
      (the operator; or on the proposal's review page in the web app)
  done <task>      the planner, once the operator accepted it: writes it into .a6g/direction.md and commits it
  due              whether a direction pass is due now, and why
  show <task> [--json]   ·   list`;

const DRAFT_HELP = `A direction proposal (a6g direction draft <task> --file <proposal.json>), as JSON:
{
  "kind": "expand" | "change",          a scope increase (the direction stays, the product takes on more) or a direction change
  "headline": "the move, in one sentence",
  "now": "the part of .a6g/direction.md it changes, quoted exactly",
  "becomes": "the proposed wording",
  "why": [{ "ground": "what's true", "source": "where it's from" }, …],              2 to 4: what's built, used, said
  "opportunities": [{ "what": "…", "who": "who gains", "evidence": "…", "size": "S" | "M" | "L" }, …],   1 to 4
  "risks": [{ "what": "…", "likelihood": "low|medium|high", "impact": "low|medium|high", "mitigation": "…" }, …],
                                         1 to 4; the first is always what the current plan loses
  "first": [{ "title": "a journey", "does": "what it does for whom" }, …],            1 to 4, not filed until accepted
  "cost": "how many journeys and tasks, and the budget's share at the team's pace",
  "smaller": { "what": "the same move, tried at less cost first", "becomes": "its wording" } | null,
  "sources": ["every source the case leans on", …]
}`;

const actor = (): string => (asOperator() ? OPERATOR : process.env.A6G_ROLE || "unknown");

interface Context {
  home: string;
  team: Team;
  run: string;
  store: Store;
  who: string;
}
type Handler = (ctx: Context, positional: string[], options: Options) => Promise<number>;

const getProposal = async (store: Store, id: string | undefined): Promise<Task> => {
  if (!id) throw new Refused("which proposal? Give its task's number.");
  const task = await store.tasks.get(id.replace(/^#/, ""));
  if (!task) throw new Refused(`no task ${id}`);
  if (!isDirection(task)) throw new Refused(`#${task.id} isn't a direction proposal (it's ${task.kind} work)`);
  return task;
};
const stateOf = (ctx: Context) => directionStateOf(ctx.team, ctx.run, ctx.store);

const ask: Handler = async (ctx, _positional, options) => {
  const task = await askDirection(ctx.store, ctx.team.name, {
    who: ctx.who,
    focus: optionText(options["focus"]) ?? null,
    why: optionText(options["why"]) ?? null,
    state: await stateOf(ctx),
  });
  console.info(
    [
      `Direction pass #${task.id} asked for: ${task.proposal?.why}.`,
      ctx.who === OPERATOR
        ? "The planner starts the innovator on it at its next turn."
        : `Start the innovator now, briefed "a direction pass on task ${task.id}". Nothing waits for it: the team goes on as it is.`,
    ].join("\n")
  );
  return 0;
};

const draft: Handler = async ({ store, who }, [id], options) => {
  const file = optionText(options["file"]);
  if (!file) throw new Refused(`give the proposal as a file: --file <proposal.json>\n\n${DRAFT_HELP}`);
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Refused(`couldn't read ${file} as JSON: ${(error as Error).message.split("\n")[0]}`);
  }
  const task = await draftDirection(store, (await getProposal(store, id)).id, input, who);
  console.info(
    `#${task.id} drafted: ${task.proposal?.draft?.headline}. The planner checks its sources, the business lead reads it, and the council weighs it before it reaches the operator.`
  );
  return 0;
};

const read: Handler = async ({ store, who }, [id], options) => {
  const file = optionText(options["file"]);
  const text = file ? readFileSync(file, "utf8") : (optionText(options["text"]) ?? "");
  const task = await readDirection(store, (await getProposal(store, id)).id, text, who);
  console.info(`Your read is on #${task.id}: the operator reads it with the proposal.`);
  return 0;
};

const raise: Handler = async ({ team, store, who }, [id], options) => {
  const task = await raiseDirection(store, (await getProposal(store, id)).id, {
    who,
    recommendation: optionText(options["recommend"]) ?? "",
    council: Boolean(team.roles["councillor"]),
  });
  console.info(
    `Raised to the operator: ${task.ask?.headline}. It's on their team's pages until they answer, and in your next message to them. The team goes on as it is meanwhile.`
  );
  return 0;
};

const answer: Handler = async ({ store, who }, [id, verdict], options) => {
  if (!verdict || !(DIRECTION_VERDICTS as readonly string[]).includes(verdict))
    throw new Refused(`answer it: a6g direction answer ${id ?? "<task>"} ${DIRECTION_VERDICTS.join("|")}`);
  const task = await answerDirection(store, (await getProposal(store, id)).id, {
    who,
    verdict: verdict as DirectionVerdict,
    wording: optionText(options["wording"]) ?? null,
    until: optionText(options["until"]) ?? null,
    reason: optionText(options["reason"]) ?? "",
  });
  console.info(
    `${VERDICT_WORDS[task.proposal!.answer!.verdict]}: #${task.id} is ${task.status}.${task.status === "approved" ? " It's in force now; the planner writes it into .a6g/direction.md and files its first journeys." : ""}`
  );
  return 0;
};

// Writes the operator's accepted wording into the direction file in the team's checkout and commits it there, under the
// merge lock as a merge would be, then marks the proposal done. The guard keeps every agent out of that file: this is
// the factory writing the operator's own words, checked against their answer in the store.
const done: Handler = async ({ home, team, store, who }, [id]) => {
  const task = await getProposal(store, id);
  if (task.status !== "approved" || !task.proposal?.answer?.wording)
    throw new Refused(`#${task.id} is ${task.status}: only a proposal the operator accepted is written into the direction`);
  if (task[WITHHELD]) throw new Refused(task[WITHHELD]);
  const branch = git(home, "rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== team.branch) throw new Refused(`the team's checkout is on ${branch}, not its integration branch ${team.branch}`);
  // One file, committed in a second: before the merges that wait, or a busy team's line keeps the operator's own words out
  // of the direction for as long as it stays busy.
  const release = await acquire(home, "merge", {
    waitMin: 30,
    first: true,
    holder: `a6g direction done ${task.id}`,
    onWait: (text) => console.error(`lock: ${text}`),
  });
  if (!release) throw new Refused("the merge lock didn't come free in 30 min: try again");
  let commit: string | null = null;
  let replaced = false;
  try {
    const file = join(home, ".a6g", "direction.md");
    let before = "";
    try {
      before = readFileSync(file, "utf8");
    } catch {
      before = "# Direction\n";
    }
    // Written already (a done that stopped before it marked the proposal): the commit that wrote it.
    if (before.includes(`direction proposal #${task.id} (`)) {
      commit = git(home, "log", "-1", "--format=%H", "--", ".a6g/direction.md") || null;
      replaced = !before.includes("## Amended by the operator") || !before.includes(`#${task.id}, `);
    } else {
      const amended = amendedDirection(before, task);
      replaced = amended.replaced;
      writeFileSync(file, amended.text);
      const draft = task.proposal.draft!;
      try {
        git(
          home,
          "commit",
          "-q",
          "-m",
          `Direction: amended by the operator (#${task.id}, ${PROPOSAL_WORDS[draft.kind].toLowerCase()})`,
          "-m",
          task.proposal.answer.wording,
          "--",
          ".a6g/direction.md"
        );
      } catch (error) {
        writeFileSync(file, before);
        throw new Refused(`couldn't commit .a6g/direction.md, so it's as it was: ${String((error as Error).message).split("\n")[0]}`);
      }
      commit = git(home, "rev-parse", "HEAD");
    }
  } finally {
    release();
  }
  await doneDirection(store, task.id, { who, commit, replaced });
  console.info(
    [
      `Written into .a6g/direction.md (${replaced ? "in place of the words it quoted" : "under the operator's amendments"}) and committed at ${commit?.slice(0, 9)}. Every member's next session reads it.`,
      `File its first journeys as proposals now, each through the gate and the approver: ${task.proposal.draft?.first.map((j) => j.title).join("; ")}.`,
    ].join("\n")
  );
  return 0;
};

const due: Handler = async (ctx) => {
  const all = await ctx.store.tasks.all();
  const state = await stateOf(ctx);
  const now = directionDue(all, state);
  console.info(
    directionContext(all, state, { council: Boolean(ctx.team.roles["councillor"]) }) ??
      (now && "held" in now ? `No direction pass now: ${now.held}.` : `No direction pass is due (direction proposals: ${state.setting.reviews}).`)
  );
  return 0;
};

const show: Handler = async ({ store }, [id], options) => {
  const task = await getProposal(store, id);
  if (options["json"] === true) {
    console.info(JSON.stringify({ id: task.id, status: task.status, proposal: task.proposal ?? null }, null, 2));
    return 0;
  }
  const p = task.proposal;
  console.info(
    [
      `#${task.id} ${task.title} (${task.status})`,
      p ? proposalText(p) : "(no proposal on it)",
      p?.answer
        ? `\nThe operator: ${VERDICT_WORDS[p.answer.verdict]}${p.answer.wording ? `: "${p.answer.wording}"` : ""}${p.answer.until ? `, until ${p.answer.until.slice(0, 10)}` : ""}${p.answer.reason ? `. ${p.answer.reason}` : ""}`
        : null,
      p?.written ? `Written into .a6g/direction.md${p.written.commit ? ` at ${p.written.commit.slice(0, 9)}` : ""}.` : null,
    ]
      .filter(Boolean)
      .join("\n")
  );
  return 0;
};

const list: Handler = async ({ store }) => {
  const all = proposalsOf(await store.tasks.all());
  console.info(
    all.length
      ? all
          .map((t) => {
            const p = t.proposal;
            const kind = p?.draft ? PROPOSAL_WORDS[p.draft.kind] : "not drafted yet";
            return `#${t.id} ${t.createdAt.slice(0, 10)} ${t.status}: ${kind}${p?.draft ? `: ${p.draft.headline}` : ""}${p?.answer ? ` (${VERDICT_WORDS[p.answer.verdict].toLowerCase()})` : ""}`;
          })
          .join("\n")
      : "no direction proposals yet"
  );
  return 0;
};

const OPTIONS: Record<string, string[]> = {
  ask: ["focus", "why"],
  draft: ["file"],
  read: ["text", "file"],
  raise: ["recommend"],
  answer: ["wording", "until", "reason"],
  done: [],
  due: [],
  show: ["json"],
  list: [],
};
const COMMANDS: Record<string, Handler> = { ask, draft, read, raise, answer, done, due, show, list };

export async function direction(argv: string[]): Promise<number> {
  const [sub = "help", ...rest] = argv;
  if (sub === "help" && rest[0] === "draft") {
    console.info(DRAFT_HELP);
    return 0;
  }
  const handler = COMMANDS[sub];
  if (!handler) {
    console.info(USAGE);
    return sub === "help" || sub === "--help" ? 0 : 2;
  }
  const { positional, options } = parseArgs(rest, { booleans: ["json", "help"] });
  if (options["help"] === true) {
    console.info(sub === "draft" ? DRAFT_HELP : USAGE);
    return 0;
  }
  try {
    const known = OPTIONS[sub] ?? [];
    const unknown = Object.keys(options).filter((key) => key !== "--" && key !== "help" && !known.includes(key));
    if (unknown.length)
      throw new Refused(
        `a6g direction ${sub} takes ${known.length ? known.map((k) => `--${k}`).join(", ") : "no options"}, not ${unknown.map((k) => `--${k}`).join(", ")}`
      );
    const { home, team, run } = teamSession();
    if (team.board.type !== "tasks") throw new Refused("this team's board is GitHub issues (team.json board), so it keeps no direction proposals");
    const store = await openTeamStore(team, run, home);
    try {
      return await handler({ home, team, run, store, who: actor() }, positional, options);
    } finally {
      await store.close();
    }
  } catch (error) {
    if (error instanceof Refused) {
      console.error(`direction: ${error.message}`);
      return 2;
    }
    throw error;
  }
}
