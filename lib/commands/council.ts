// a6g council …: the council that weighs a question before it reaches the operator (lib/tasks/council.ts). The planner
// opens one on a task with the options it sees and starts a councillor for each seat; each councillor reads its brief,
// may add an option, scores every option on its own, and answers the others once if they didn't agree; the planner
// closes it. What comes of it is worked out by the close: a question every seat ranked the same way is recorded in the
// decision log, flagged for the operator; any other is raised to them with each option's score and each seat's reasoning.
import type { Team } from "../config.ts";
import { kick } from "../dispatcher.ts";
import { asOperator, teamSession } from "../session.ts";
import { type Agreement, isReserved, leadDecides, releases, route, type Topic } from "../tasks/agreement.ts";
import { answersOn } from "../tasks/answer.ts";
import { agreementOf, type Control } from "../tasks/controls.ts";
import {
  arrive,
  askedBecause,
  briefFor,
  cameOf,
  closeCouncil,
  confirm,
  COUNCIL_LIMITS,
  type Council,
  councilText,
  giveOpinion,
  isSeat,
  nextFor,
  openCouncil,
  phaseOf,
  propose,
  reply,
  SEAT_NAMES,
  settledOn,
  settlesUnder,
  standDown,
  tally,
} from "../tasks/council.ts";
import { isApprovalRule, OWN_CALL } from "../tasks/decide.ts";
import { councilOverturned, DECISION_LIMITS, type DecisionRecord, judgedFrom, overturnedOn, recordDecision } from "../tasks/decisions.ts";
import { directionOptions, isDirection, proposalText } from "../tasks/direction.ts";
import { type Ask, askOptions, askRefusal, fromStakeholder, move, nowIso, OPERATOR, statusRefusal, type Task, withEvent } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { type Principle, principlesInForce } from "../tasks/principles.ts";
import { Refused, type Store, update } from "../tasks/store.ts";
import { type Options, parseArgs, text as optionText } from "../util.ts";
import { fileDecision } from "./decision.ts";
import { journeyProofFor } from "./e2e.ts";

export const USAGE = `usage: a6g council <command>
  open <task> --topic t --stakes s --confidence c --headline "the decision, in a line" --options "an outcome | another"
       --reason "why it's the operator's, and the detail" [--principle "what would settle this and others like it"]
      (the planner: a question the working agreement would ask goes to the council first. It names the seats: start one
       councillor for each, briefed "Council on task <id>, seat: <seat>". ${COUNCIL_LIMITS.fromPlanner.min} to ${COUNCIL_LIMITS.fromPlanner.max} options; the council may add up to ${COUNCIL_LIMITS.options} in all.
       On what the approver sent up (a6g task show says so), --headline, --options, --reason and --topic default to
       what it sent: the close settles it or raises it, and nothing reaches the operator before. On a question already
       with the operator, it advises.
       --principle: the one line about the product, its users or the company that would settle this question and
       others like it. It goes to the operator with the question; once they confirm it, seats rest on it.)
  brief <task> --seat <seat>                     a councillor: the question, the options, your lens and what to do next
  propose <task> --seat <seat> --option "an outcome" --why "what the others leave out"  |  --none [--why "why there's none"]
      (the skeptic's --none says why: its turn is where a missing option is looked for)
  opinion <task> --seat <seat> --from "what you reason from" --a "<0-10> <why>" --b "<0-10> <why>" … --confidence low|medium|high
          --why "how your first choice follows" [--theirs "why it's the operator's to decide"] [--unknown "what you couldn't check"]
          [--keeps "what stays as it is"] [--follows pN]
      (--from: first principles, on your seat's ground. --theirs from any seat, and the council doesn't settle.
       On a guarded question (privacy, the team's rules, work only the operator approves), agreeing settles it only
       where every seat also says its first choice moves nothing the operator guards (--keeps), or is what a principle
       they confirmed says (--follows, a6g principle list). Your brief says when it's guarded.)
  wait <task> --seat <seat>                      returns when the council moves on, with what's next for your seat
  revise <task> --seat <seat> --a "…" --b "…" … --confidence c --why "what changed your scores"   (the debate, once)
  hold <task> --seat <seat> --why "what the others' reasoning leaves standing"                    (the debate, once)
      either may add --if-<letter> "the one change that would make that option your first choice": where every seat
      that differs names one for the option that leads, each seat is asked once whether it takes it so changed
  confirm <task> --seat <seat> --accept --confidence c --why "…"  |  --decline --why "…"          (that last question)
  close <task> --recommend "the one reason for the option it ranks first" [--lead "your own line"] [--undo "how it's undone"]
      (the planner: every seat ranked the same option first, none unsure: settled, recorded in the decision log and
       flagged for the operator. Otherwise it's raised to them, with each option's score and each seat's reasoning.)
  show <task> [--json]   ·   list`;

const actor = (): string => (asOperator() ? OPERATOR : process.env.A6G_ROLE || "unknown");

interface Context {
  home: string;
  team: Team;
  store: Store;
  who: string;
}
type Handler = (ctx: Context, positional: string[], options: Options) => Promise<number>;

const getTask = async (store: Store, id: string | undefined): Promise<Task> => {
  if (!id) throw new Refused("which task? Give its number.");
  const task = await store.tasks.get(id.replace(/^#/, ""));
  if (!task) throw new Refused(`no task ${id}`);
  return task;
};
const councilOf = (task: Task): Council => {
  if (!task.council) throw new Refused(`no council has sat on #${task.id}: the planner opens one (a6g council open ${task.id} …)`);
  return task.council;
};
// The principles the operator confirmed that are in force now (lib/tasks/principles.ts).
const inForce = async (store: Store, tasks?: Task[]): Promise<Principle[]> =>
  principlesInForce(tasks ?? (await store.tasks.all()), await store.decisions.all(), await store.controls.all());

// The seat a councillor names, on the council it sits on.
const seatOf = (who: string, options: Options): string => {
  if (who !== "councillor") throw new Refused(`the council's seats are its councillors'; you're the ${who}`);
  const seat = optionText(options["seat"]);
  if (!seat) throw new Refused("say which seat is yours, as your brief names it: --seat <seat>");
  return seat;
};
// Writes what `change` makes of the task's council, read again on every try, so two seats writing at once both land.
// With no `what` it leaves the task's history alone (a member arriving, a seat passing its turn), and still marks the
// task changed: the web app reads only what changed since it last looked (web/server/task-cache.ts).
const change = (store: Store, task: Task, what: string | null, by: string, make: (c: Council) => Council): Promise<Task> =>
  update(store.tasks, task.id, (t) => {
    const next = { ...t, council: make(councilOf(t)) };
    return what ? withEvent(next, by, what) : { ...next, updatedAt: nowIso() };
  });

// The decision on `topic` the operator overturned since they last set the agreement, which keeps a council to
// advising on it: one a council settled; and where the agreement's last level has left a topic of theirs to the team,
// any decision made for them on it, the planner's own from before the team had a council among them.
const overturnedFor = (agreement: Agreement, decisions: DecisionRecord[], controls: Control[], topic: Topic): string | null =>
  isReserved(topic) && releases(agreement.level) ? overturnedOn(decisions, controls, topic) : councilOverturned(decisions, controls, topic);

const open: Handler = async ({ team, store, who }, [id], options) => {
  if (who !== "planner") throw new Refused(`the planner opens a council; you're the ${who}`);
  if (!team.roles["councillor"])
    throw new Refused('this team has no council: its rules give it no councillors (team.json roles: "councillor": {}), so a question is raised as it is');
  const task = await getTask(store, id);
  const all = await store.tasks.all();
  const sitting = all.find((t) => t.id !== task.id && t.council && !t.council.outcome);
  if (sitting)
    throw new Refused(
      `council ${sitting.council?.id} is sitting on #${sitting.id}: one council at a time. Close it first (a6g council close ${sitting.id}), then open this one`
    );
  if (task.kind === "journey") throw new Refused(`#${task.id} is a journey, which only groups tasks: open the council on the task the question is about`);
  if (task.kind === "design")
    throw new Refused(`#${task.id} is the design check-in, which the operator agrees themselves: raise it as your rules say, without a council`);
  // A direction proposal goes to the council as it stands: its own headline, options and case, on the topic that's
  // always the operator's, so the council advises and its close raises it to them (direction.ts).
  const draft = isDirection(task) ? (task.proposal?.draft ?? null) : null;
  if (isDirection(task) && (!draft || !task.proposal))
    throw new Refused(`#${task.id} is a direction proposal with no draft yet: the innovator hands one in first (a6g direction draft ${task.id} --file …)`);
  if (draft && optionText(options["topic"]) && optionText(options["topic"]) !== "direction")
    throw new Refused(`#${task.id} is a direction proposal: its topic is direction, always the operator's`);
  const asked = task.status === "question";
  // What the approver sent up, held for this council: its close settles it, or raises it to the operator.
  const sent = !asked && task.status === "researching" ? (task.sentUp ?? null) : null;
  if (task.status === "blocked" && task.ask)
    throw new Refused(
      `#${task.id} is blocked on something only the operator holds (a key, an account, a fact): a council weighs judgments, and that isn't one`
    );
  if (asked && answersOn(task).length) throw new Refused(`the operator has answered #${task.id} already: act on their answer`);
  // What a council weighed is with the operator as it weighed it, and waits for them: a second one over it would take
  // the scores they're reading away, to give them others.
  if (asked && task.ask?.council)
    throw new Refused(
      `council ${task.ask.council} weighed #${task.id}, and it's with the operator as it stands: it waits for their answer. Only a question that has changed gets another council: withdraw this one first (a6g task status ${task.id} proposed --reason "<what changed>"), then open it on the new one`
    );
  if (!asked) {
    const refusal = statusRefusal(task, "question", "planner", all);
    if (refusal) throw new Refused(`#${task.id} couldn't be raised as a question from where it is (${refusal}), so no council sits on it`);
  }
  // What the approver sent up is about what the approver said it's about: whether it's guarded is told from that, so
  // it isn't the planner's to put under another topic.
  const named = optionText(options["topic"]);
  if (sent?.topic && named && named !== sent.topic)
    throw new Refused(
      `the approver sent #${task.id} up as a ${sent.topic} question, and the council sits on it as that: leave --topic out (--stakes and --confidence are yours to judge)`
    );
  const call = judgedFrom({
    topic: draft ? "direction" : (named ?? sent?.topic),
    stakes: optionText(options["stakes"]) ?? (draft ? "high" : undefined),
    confidence: optionText(options["confidence"]) ?? (draft ? "medium" : undefined),
  });
  if ("problem" in call) throw new Refused(call.problem);
  const { agreement, control } = agreementOf(await store.controls.all());
  const before = task.council ?? null;
  // A council settles only what hasn't reached the operator. One already with them (the approver's escalation, their
  // own, or the planner's from before the team had a council) stays theirs: the council advises. The planner's own, not
  // yet asked, goes by the agreement: only one it asks has a council, and a clear result may settle it, unless an
  // earlier council on the task didn't.
  let standing: {
    settles: boolean;
    advises?: string | undefined;
    guarded?: string | undefined;
    theirBuild?: string | undefined;
    released?: string | undefined;
    releasedBuild?: string | undefined;
    rule: string;
  };
  if (sent && (isApprovalRule(sent.rule) || fromStakeholder(task))) {
    // Work only the operator approves. The council may settle on not building it, where every seat finds that choice
    // moves nothing they guard; building it stays theirs, whatever the seats find. Under a hands-on agreement, or
    // once they've overturned a settlement on the topic, it advises, as on any topic.
    // Work made of a stakeholder's words that the approver sent up on its own call is held the same way: each such
    // task carries the planner's own screen, and the approver sending one up is the check on that screen, so the
    // team doesn't then settle on building it.
    // At the agreement's last level the operator has released this too: the council settles it like any question,
    // building it included, and the approver then approves what it settled on (model.ts settledToBuild).
    const rule = isApprovalRule(sent.rule)
      ? (sent.rule ?? OWN_CALL)
      : "the approver sent up work made of a stakeholder's words, which is then the operator's to approve";
    const controls = await store.controls.all();
    // What the agreement says of the topic holds here too: one it always asks about, or on which the operator
    // overturned a settlement, is theirs whatever the seats find.
    const under = settlesUnder(agreement, call.topic, overturnedFor(agreement, await store.decisions.all(), controls, call.topic));
    const builds = (sent.options?.length ?? 0) >= 2 ? sent.builds : undefined;
    standing = !under.settles
      ? { settles: false, advises: under.advises, rule }
      : agreement.level === "hands-on"
        ? { settles: false, advises: `${rule}, and their agreement is hands-on: the council advises, and they decide`, rule }
        : !builds
          ? // Which choice builds the work is the approver's word. Without it the council can't tell one from another.
            {
              settles: false,
              advises: `${rule}, and the approver named no option as the proposal as written, so the council can't tell which choice builds it: the council advises, and they decide`,
              rule,
            }
          : releases(agreement.level)
            ? {
                settles: true,
                released: `${rule}, and their agreement is ${agreement.level}: the council decides it for them`,
                releasedBuild: builds,
                rule,
              }
            : { settles: true, guarded: `${rule}, so only a choice that doesn't build it can be settled here`, theirBuild: builds, rule };
  } else if (asked) {
    const by = task.ask?.by;
    const from =
      by === OPERATOR
        ? "the operator raised it themselves"
        : by && by !== "planner"
          ? `the ${by} sent it up to the operator`
          : "it's with the operator already";
    const rule = task.ask?.rule ?? from;
    standing = { settles: false, advises: `${by && by !== "planner" ? rule : from}: the council advises, and they decide`, rule };
  } else {
    const routed = route(
      agreement,
      call,
      { ...team.operator, council: true },
      isReserved(call.topic) && releases(agreement.level) ? overturnedOn(await store.decisions.all(), await store.controls.all(), call.topic) : null
    );
    // The planner's own question the agreement leaves to it needs no council. What the approver sent up on its own
    // call always gets one, whatever the agreement would make of it as the planner grades it: the approver is the
    // check on the planner's proposals, so the planner doesn't decide alone what the approver thought the operator's.
    if (routed.route !== "ask" && !sent)
      throw new Refused(
        `under the working agreement this one is yours to decide (${routed.rule}), so it needs no council: decide it, and record it: a6g decision record "<the question>" --decided "…" --because "…" --topic ${call.topic} --stakes ${call.stakes} --confidence ${call.confidence} --task ${task.id}`
      );
    const controls = await store.controls.all();
    // A direction proposal rewrites the direction the whole team works to: theirs to answer at every level.
    const plain = settlesUnder(agreement, call.topic, overturnedFor(agreement, await store.decisions.all(), controls, call.topic));
    const under =
      draft && plain.settles
        ? { settles: false, advises: "a direction proposal is the operator's to answer at every level (Article 3): the council advises, and they decide" }
        : plain;
    const unsettled = before?.outcome && before.outcome.result !== "settled";
    const rule = sent ? (sent.rule ?? OWN_CALL) : routed.rule;
    standing =
      under.settles && unsettled
        ? {
            settles: false,
            advises: `an earlier council on this task (${before.id}) didn't settle it: the council advises, and they decide`,
            rule,
          }
        : { ...under, rule };
  }
  const given = askOptions(optionText(options["options"]));
  // What the approver sent up is weighed as it sent it: its headline, its options (their letters are what --builds
  // and --drops name) and its reason, with its recommendation, so the seats read the approver's case too.
  const put = sent ?? task.ask ?? null;
  const sentReason = sent ? `${sent.reason}\nThe approver recommends: ${sent.recommendation}` : undefined;
  const same = (a: string[], b: string[]): boolean =>
    a.length === b.length && a.every((text, i) => text.replace(/\s+/g, " ").trim() === (b[i] ?? "").replace(/\s+/g, " ").trim());
  if (sent && (sent.options?.length ?? 0) >= 2 && given.length && !same(given, sent.options ?? []))
    throw new Refused(
      `the approver sent #${task.id} up with its own options, and says what each does to the task: leave --options out, so the council weighs those (it may add one)`
    );
  const weighedOptions = given.length ? given : draft ? directionOptions(draft) : (put?.options ?? []);
  // What the asker said its options do to the task holds only while the council weighs those options, in their
  // order: with others, a letter would name another option.
  const marks = put?.options?.length && same(weighedOptions, put.options) ? { builds: put.builds, drops: put.drops } : {};
  const council = openCouncil({
    headline: optionText(options["headline"]) ?? (draft ? draft.headline.slice(0, 120) : (put?.headline ?? "")),
    reason: optionText(options["reason"]) ?? (draft && task.proposal ? proposalText(task.proposal, { short: true }) : (sentReason ?? put?.reason ?? "")),
    options: weighedOptions,
    ...call,
    ...standing,
    ...marks,
    principle: optionText(options["principle"]) ?? put?.principle,
    agreement: control?.id ?? null,
    by: who,
    before,
    asked: asked ? (task.ask?.at ?? task.updatedAt) : undefined,
    sent: sent?.at,
  });
  await update(store.tasks, task.id, (t) => {
    // As it was read: nobody opened one, moved the task or changed what it asks meanwhile.
    if (t.council && !t.council.outcome) throw new Refused(`council ${t.council.id} is sitting on #${t.id} already`);
    if (t.status !== task.status || (t.ask?.at ?? null) !== (task.ask?.at ?? null) || answersOn(t).length)
      throw new Refused(`#${t.id} changed while the council was being opened: look at it again (a6g task show ${t.id})`);
    return withEvent({ ...t, council }, who, `council ${council.id} opened: ${council.headline}`);
  });
  console.info(
    [
      `Council ${council.id} opened on #${task.id}: ${council.seats.length} seats for a ${council.topic} question at ${council.stakes} stakes.`,
      ...council.seats.map((s) => `  ${s.seat} (${SEAT_NAMES[s.seat]}, weight ${s.weight})`),
      `Start one councillor for each seat now, in this turn (delegate_task, mode "async"), each briefed with nothing but: "Council on task ${task.id}, seat: <seat>". Don't give them your own view: they weigh it on their own.`,
      `It runs for half an hour at most, and goes on without a seat that's late. Each member finishing wakes you; once it has finished: a6g council close ${task.id} --recommend "<the one reason for the option it ranks first>".`,
      council.settles && council.guarded
        ? `It's guarded (${council.guarded}): if every seat ranks the same option first, none unsure, and each finds its choice moves nothing the operator guards (or follows a principle of theirs), it's settled and recorded for them to review; otherwise the close raises it to them, with each option's score.`
        : council.settles
          ? "If every seat ranks the same option first, none unsure, it's settled and recorded for the operator to review; otherwise the close raises it to them, with each option's score."
          : `It advises (${council.advises}): the close puts its ranking and reasoning with the question.`,
    ].join("\n")
  );
  kick(team.name);
  return 0;
};

const brief: Handler = async ({ store, who }, [id], options) => {
  const seat = seatOf(who, options);
  const task = await getTask(store, id);
  // The first member to read its brief starts the council's clock.
  const sat = task.council?.satAt || task.council?.outcome ? task : await change(store, task, null, who, (c) => arrive(c, seat));
  const council = councilOf(sat);
  if (!isSeat(seat) || !council.seats.some((s) => s.seat === seat)) arrive(council, seat);
  console.info(briefFor(council, seat as never, sat, Date.now(), await inForce(store)));
  return 0;
};

const proposeOption: Handler = async ({ store, who }, [id], options) => {
  const seat = seatOf(who, options);
  const task = await getTask(store, id);
  const none = options["none"] === true;
  const option = optionText(options["option"]);
  if (none === Boolean(option))
    throw new Refused(
      `add one option the others leave out (--option "…" --why "…"), or say nothing is missing (--none): a6g council propose ${task.id} --seat ${seat} …`
    );
  const added = none ? null : { option: option ?? "", why: optionText(options["why"]) ?? "" };
  const noneWhy = none ? (optionText(options["why"]) ?? "") : "";
  const written = await change(store, task, added ? `council: the ${seat} seat added an option` : null, who, (c) =>
    propose(c, seat, added, Date.now(), noneWhy)
  );
  const council = councilOf(written);
  const mine = council.options.find((o) => o.by === seat);
  console.info(
    [
      added && mine ? `Added as (${mine.key}): ${mine.text}. Every seat weighs it with the rest.` : "Nothing added.",
      nextFor(council, seat as never, task.id),
    ].join("\n")
  );
  return 0;
};

const KEYS = ["a", "b", "c", "d", "e"];
// A seat's score and reason for each option, from --a "7 why" --b "3 why" …
const given = (options: Options): Record<string, string> =>
  Object.fromEntries(
    KEYS.flatMap((key) => {
      const said = optionText(options[key]);
      return said === undefined ? [] : [[key, said]];
    })
  );

const opinion: Handler = async ({ store, who }, [id], options) => {
  const seat = seatOf(who, options);
  const task = await getTask(store, id);
  const input = {
    given: given(options),
    confidence: optionText(options["confidence"]),
    why: optionText(options["why"]) ?? "",
    from: optionText(options["from"]),
    theirs: optionText(options["theirs"]),
    unknown: optionText(options["unknown"]),
    keeps: optionText(options["keeps"]),
    follows: optionText(options["follows"]),
  };
  const sends = input.theirs?.trim() ? ", and said it's the operator's to decide" : "";
  const principles = await inForce(store);
  const known = principles.map((p) => p.id);
  const written = await change(store, task, `council: the ${seat} seat gave its opinion${sends}`, who, (c) =>
    giveOpinion(c, seat, input, Date.now(), known)
  );
  const council = councilOf(written);
  // The last opinion in opens the debate, when the seats didn't agree: the others' reasoning, then what to do with it.
  const debating = phaseOf(council).phase === "debating";
  console.info(
    `Your opinion is recorded.\n${debating ? `\n${briefFor(council, seat as never, written, Date.now(), principles)}` : nextFor(council, seat as never, task.id)}`
  );
  return 0;
};

const answerOthers =
  (holds: boolean): Handler =>
  async ({ store, who }, [id], options) => {
    const seat = seatOf(who, options);
    const task = await getTask(store, id);
    const why = optionText(options["why"]) ?? "";
    const input = holds
      ? null
      : {
          given: given(options),
          confidence: optionText(options["confidence"]),
          why,
          keeps: optionText(options["keeps"]),
          follows: optionText(options["follows"]),
        };
    const known = holds ? null : (await inForce(store)).map((p) => p.id);
    // --if-d "…": the one change that would make (d) this seat's first choice.
    const named = KEYS.filter((key) => options[`if-${key}`] !== undefined);
    if (named.length > 1) throw new Refused(`name one change, for one option: ${named.map((key) => `--if-${key}`).join(" and ")} are two`);
    const wants = named[0] ? { key: named[0], change: optionText(options[`if-${named[0]}`]) ?? "" } : null;
    const written = await change(
      store,
      task,
      `council: the ${seat} seat ${holds ? "held" : "changed its scores"}${wants ? `, and named a change for (${wants.key})` : ""}`,
      who,
      (c) => reply(c, seat, input, why, Date.now(), { wants, theirs: optionText(options["theirs"]), known })
    );
    console.info(`${holds ? "Held" : "Your new scores are recorded"}.\n${nextFor(councilOf(written), seat as never, task.id)}`);
    return 0;
  };

// The last question: whether the seat takes the leading option, changed as the others asked, as its first choice.
const confirmChange: Handler = async ({ store, who }, [id], options) => {
  const seat = seatOf(who, options);
  const task = await getTask(store, id);
  const [accepts, declines] = [options["accept"] === true, options["decline"] === true];
  if (accepts === declines)
    throw new Refused(`say one: a6g council confirm ${task.id} --seat ${seat} --accept --confidence low|medium|high --why "…", or --decline --why "…"`);
  const answer = { accepts, confidence: optionText(options["confidence"]), text: optionText(options["why"]) ?? "" };
  const written = await change(store, task, `council: the ${seat} seat ${accepts ? "took" : "declined"} the change`, who, (c) => confirm(c, seat, answer));
  console.info(`${accepts ? "Taken" : "Declined"}.\n${nextFor(councilOf(written), seat as never, task.id)}`);
  return 0;
};

// How long a close that marked its council settled has to record the decision before another close may finish it.
const FINISH_AFTER_MS = 15_000;
// How long one wait holds its command, and how often it looks: under a member's ten-minute Bash limit.
const WAIT_MS = Number(process.env.A6G_COUNCIL_WAIT_MS) || 9 * 60_000;
const POLL_MS = Number(process.env.A6G_COUNCIL_POLL_MS) || 5000;

// Returns once the council has moved past the phase it was in for this seat (the options settled, the opinions in), or
// after nine minutes with where it stands; either way with what the seat does next.
const wait: Handler = async ({ store, who }, [id], options) => {
  const seat = seatOf(who, options);
  const first = await getTask(store, id);
  const was = phaseOf(councilOf(first)).phase;
  const until = Date.now() + WAIT_MS;
  let task = first;
  while (Date.now() < until) {
    const council = councilOf(task);
    const now = phaseOf(council).phase;
    // Something for this seat to do or read, or nothing more at all.
    const mine = council.opinions.find((o) => o.seat === seat);
    const due =
      now !== was ||
      (now === "proposing" && !council.proposals.some((p) => p.seat === seat)) ||
      (now === "weighing" && !mine) ||
      (now === "debating" && Boolean(mine) && !mine?.reply) ||
      (now === "confirming" && Boolean(mine) && !mine?.confirm) ||
      now === "ready" ||
      now === "closed";
    if (due) {
      // With something to read (the options, the others' reasoning): the brief, which ends with what to do.
      const reads = now === "weighing" || (now === "debating" && !mine?.reply);
      console.info(reads ? briefFor(council, seat as never, task, Date.now(), await inForce(store)) : nextFor(council, seat as never, task.id));
      return 0;
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
    task = await getTask(store, id);
  }
  console.info(`Still ${phaseOf(councilOf(task)).phase}. Run it again: a6g council wait ${task.id} --seat ${seat}`);
  return 0;
};

// Why a council's question is no longer its to answer, as its task stands now, or null while it still is. The operator
// answered or decided while it sat; the task is done or rejected; someone else put the task to the operator meanwhile;
// or the question it was opened to advise on has left their inbox, or been put again in other words.
export function overtaken(task: Task, c: Council): string | null {
  if (task.status === "done" || task.status === "rejected") return `#${task.id} is ${task.status} now, and the question went with it`;
  const theirs = task.history.findLast((e) => e.by === OPERATOR && e.at >= c.openedAt);
  if (c.asked) {
    if (task.status === "question" && answersOn(task).length) return `the operator answered #${task.id} while the council sat, and their answer stands`;
    if (task.status !== "question")
      return theirs
        ? `the operator dealt with #${task.id} while the council sat (${theirs.what}), and that stands`
        : `#${task.id} is no longer with the operator (it's ${task.status} now)`;
    if (task.ask?.at !== c.asked) return `#${task.id} was put to the operator again, in other words, while the council sat`;
    return null;
  }
  if (task.status === "question")
    return `#${task.id} was raised to the operator by the ${task.ask?.by ?? "team"} while the council sat, and it stands as they asked it`;
  if (task.status === "blocked" && task.ask) return `#${task.id} was raised to the operator as a block while the council sat`;
  // The operator decided the task itself while it sat (approved it, sent it back): their word stands, whatever they
  // noted on it after.
  const moved = task.history.findLast((e) => e.by === OPERATOR && e.at >= c.openedAt && e.to);
  if (moved) return `the operator dealt with #${task.id} while the council sat (${moved.what}), and that stands`;
  // What the approver sent up has left the task (it was moved on, or sent up again in other words).
  if (c.sent && task.sentUp?.at !== c.sent) return `#${task.id} no longer waits on what the approver sent up (it's ${task.status} now)`;
  return null;
}

const close: Handler = async ({ home, team, store, who }, [id], options) => {
  if (who !== "planner") throw new Refused(`the planner closes a council; you're the ${who}`);
  const task = await getTask(store, id);
  const all = await store.tasks.all();
  const before = councilOf(task);
  // What's written is the council that was read: nobody closed it meanwhile, and nothing was added to it.
  const same = (t: Task): void => {
    const now = councilOf(t);
    if (now.outcome) throw new Refused(`council ${now.id} is closed already (${cameOf(now.outcome)})`);
    if (JSON.stringify(now) !== JSON.stringify(before))
      throw new Refused(`council ${now.id} changed while it was being closed: run a6g council close ${task.id} again`);
  };
  // The decision a settled council is recorded as: looked for first, so a close that marked the council settled and
  // then stopped (the record, or its id on the task, was never written) finishes when it's run again, once.
  const record = async (settled: Council, undo: string): Promise<{ id: string; filed: boolean }> => {
    const winner = settled.options.find((o) => o.key === settled.outcome?.recommended);
    const found = (await store.decisions.all()).find(
      (d) => d.council?.id === settled.id && d.council.openedAt === settled.openedAt && d.tasks.includes(task.id)
    );
    const made =
      found ??
      (await recordDecision(
        store,
        team.name,
        {
          question: settled.headline,
          decision: settledOn(settled) || (winner?.text ?? ""),
          because: (settled.outcome?.recommendation ?? "").replace(/^\([a-e]\)\s*/, ""),
          options: settled.options.map((o) => o.text),
          undo,
          tasks: [task.id],
        },
        { topic: settled.topic, stakes: settled.stakes, confidence: settled.confidence },
        who,
        team.operator,
        settled
      ));
    await update(store.tasks, task.id, (t) =>
      t.council?.id === settled.id && t.council.outcome && !t.council.outcome.decision
        ? withEvent(
            { ...t, council: { ...t.council, outcome: { ...t.council.outcome, decision: made.id } } },
            who,
            `council ${settled.id}: recorded as ${made.id}, flagged for the operator`
          )
        : t
    );
    return { id: made.id, filed: found ? true : fileDecision(home, made) };
  };
  // What the seats couldn't check, for the planner: what only the operator knows is raised with them, tied to what
  // was decided where something was.
  const unknownLines = (c: Council, decision: string | null): string[] => {
    const unknowns = tally(c).unknowns;
    if (!unknowns.length) return [];
    return [
      "What the seats couldn't check:",
      ...unknowns.map((u) => `  ${u.seat}: ${u.what}`),
      `Find out what the team can. What only the operator knows or holds, raise with them as a block${decision ? ` that follows from the decision (a6g task add "…" --decision ${decision}, then a6g task status <id> blocked …)` : " (a6g task status <id> blocked …)"}: don't build on a guess.`,
    ];
  };
  const settledWords = (settled: Council, made: { id: string; filed: boolean }, status: string): string => {
    const winner = settled.options.find((o) => o.key === settled.outcome?.recommended);
    return [
      settled.outcome?.led
        ? `The council didn't agree (${settled.outcome.why}), and ${settled.outcome.led}: (${winner?.key}) ${settledOn(settled) || winner?.text}, first on it.`
        : `Settled by the council: (${winner?.key}) ${settledOn(settled) || winner?.text}. ${settled.outcome?.why}.`,
      `Recorded as ${made.id}, flagged for the operator: they review it under Decided for you, with each seat's reasoning, and can overturn it. Name it in your next message to them.`,
      made.filed ? "Its line is in .a6g/decisions.md: commit it with your lane's files." : "Couldn't write .a6g/decisions.md: add its line yourself.",
      `It's a team decision in the task graph, dated, before #${task.id}. Work it adds or changes carries it, so what it led to can be read back: a6g task add "…" --decision ${made.id}, a6g task edit <id> --decision ${made.id}.`,
      ...unknownLines(settled, made.id),
      sentLine(settled, made.id) ?? `Carry on with #${task.id} as decided (it's ${status}).`,
    ].join("\n");
  };
  // What the approver sent up, settled: what the decision does to the task, by what the approver said each option
  // does. Read off the council itself, so a close that's finished by a second run says the same.
  const sentLine = (settled: Council, decision: string): string | null => {
    if (!settled.sent) return null;
    const key = settled.outcome?.recommended;
    if (key && key === settled.drops)
      return `The approver sent #${task.id} up, and (${key}) means it isn't built: reject it, naming the decision (a6g task status ${task.id} rejected --reason "${decision}: …").`;
    if (key && key === settled.builds)
      return settled.releasedBuild === key
        ? `The approver sent #${task.id} up as the operator's to approve, and under their agreement the council decided for them: (${key}) builds it as written. Bring it back for the approver, who may approve it now and judges the rest (a6g task status ${task.id} proposed), with a note naming ${decision}.`
        : `The approver sent #${task.id} up on its own call, and (${key}) builds it as written: bring it back for the approver, who judges the rest (a6g task status ${task.id} proposed), with a note naming ${decision}.`;
    return `The approver sent #${task.id} up. Act on it as decided: reshape it and bring it back for the approver (a6g task status ${task.id} proposed), block it on what it now waits for, or reject it; note ${decision} on it either way.`;
  };
  const undo = (optionText(options["undo"]) ?? "").replace(/\s+/g, " ").trim();
  if (undo.length > DECISION_LIMITS.undo) throw new Refused(`keep --undo to ${DECISION_LIMITS.undo} characters`);
  if (before.outcome?.result === "settled" && !before.outcome.decision) {
    // Marked settled a moment ago: another close is about to record it. Finishing it here as well could record it
    // twice; one that stopped for good is finished once that moment has passed.
    if (Date.now() - Date.parse(before.outcome.at) < FINISH_AFTER_MS)
      throw new Refused(
        `council ${before.id} is being closed by another command: if it didn't finish, run a6g council close ${task.id} again in a moment`
      );
    console.info(settledWords(before, await record(before, undo), task.status));
    return 0;
  }
  // The question stopped being the council's to answer while it sat: nothing is decided and nothing asked, whatever
  // phase it's in and whatever the seats found.
  const gone = overtaken(task, before);
  if (gone) {
    await update(store.tasks, task.id, (t) => {
      same(t);
      return withEvent({ ...t, council: standDown(before, gone, who) }, who, `council ${before.id} stood down: ${gone}`);
    });
    console.info(
      `Council ${before.id} stood down, and nothing is decided or asked: ${gone}. Act on #${task.id} as it stands. (What the seats found is kept with the task: a6g council show ${task.id}.)`
    );
    return 0;
  }
  // Whether a clear result settles it is judged again now: the operator may have changed the agreement while it sat,
  // and what it always asks about is theirs.
  const controls = await store.controls.all();
  const agreed = agreementOf(controls).agreement;
  const under = settlesUnder(agreed, before.topic, overturnedFor(agreed, await store.decisions.all(), controls, before.topic));
  // A guarded question is never settled under a hands-on agreement, whatever its topic. And one that was the team's
  // only by the agreement's last level is the operator's again once they've moved off that level.
  const now =
    under.settles && before.guarded && agreed.level === "hands-on"
      ? { settles: false, advises: `${before.guarded}, and their agreement is hands-on now: the council advises, and they decide` }
      : under.settles && before.released && !releases(agreed.level)
        ? {
            settles: false,
            advises: `the operator's agreement left this question to the team when the council opened, and at ${agreed.level} it's theirs again: the council advises, and they decide`,
          }
        : under;
  // Where the seats didn't agree, the lead decides on their ranking from yours-only up: never what's guarded, and
  // below the last level only a ranking half the seats made, with no seat saying it's the operator's.
  const unclear = leadDecides(agreed.level) ? `under the operator's ${agreed.level} agreement the lead planner decides on the council's ranking` : null;
  const live = before.settles && !now.settles ? { ...before, settles: false, ...(now.advises ? { advises: now.advises } : {}) } : before;
  const closed = closeCouncil(live, {
    recommendation: optionText(options["recommend"]) ?? "",
    lead: optionText(options["lead"]) ?? "",
    by: who,
    inForce: (await inForce(store, all)).map((p) => p.id),
    unclear,
    whatever: releases(agreed.level),
  });
  const outcome = closed.outcome;
  if (!outcome) throw new Refused("the council didn't close");
  // As the task stands when the write lands: still the council's question, in the place it was read in.
  const still = (t: Task): void => {
    same(t);
    const since = overtaken(t, before);
    if (since || t.status !== task.status)
      throw new Refused(`#${t.id} changed while the council was being closed${since ? ` (${since})` : ""}: run a6g council close ${t.id} again`);
  };
  if (outcome.result === "settled") {
    if (closed.stakes !== "low" && !undo)
      throw new Refused(
        `${outcome.led ? `the council didn't agree, and ${outcome.led}: (${outcome.recommended}) is first on it` : `the council agreed on (${outcome.recommended})`}, so it's settled and recorded for the operator to review: say how it's undone if they overturn it, --undo "…" (the stakes are ${closed.stakes})`
      );
    // The council first, so one close wins and no other records anything; then the decision, and its id on the task.
    await update(store.tasks, task.id, (t) => {
      still(t);
      const winner = closed.options.find((o) => o.key === outcome.recommended);
      return withEvent(
        { ...t, council: closed, ...(t.sentUp ? { sentUp: null } : {}) },
        who,
        `council ${closed.id} ${outcome.led ? "didn't agree, and the lead planner decided on its ranking" : "settled it"}: (${winner?.key}) ${settledOn(closed) || winner?.text}`
      );
    });
    console.info(settledWords(closed, await record(closed, undo), task.status));
    return 0;
  }
  // Raised to the operator, with the council on it: the ask is the council's own question, options and ranking. On a
  // question that was theirs already (it only advised), who raised it and when stay as they were.
  // What its options do to the task (--builds, --drops) is the asker's word on them, kept where the council weighed
  // the asker's own options (Council.builds): an option keeps its letter whatever a seat added after it, so the
  // operator's answer still moves the task itself.
  const from = closed.asked ? (task.ask ?? null) : closed.sent && task.sentUp?.at === closed.sent ? task.sentUp : null;
  const ask: Ask = {
    reason: closed.reason,
    recommendation: outcome.recommendation,
    headline: closed.headline,
    options: closed.options.map((o) => o.text),
    ...(closed.builds ? { builds: closed.builds } : {}),
    ...(closed.drops ? { drops: closed.drops } : {}),
    by: from ? from.by : who,
    at: nowIso(),
    topic: closed.topic,
    stakes: closed.stakes,
    confidence: closed.confidence,
    rule: askedBecause(closed),
    agreement: closed.agreement,
    council: closed.id,
    ...(closed.principle ? { principle: closed.principle } : {}),
  };
  const refusal = askRefusal(ask, who);
  if (refusal) throw new Refused(refusal);
  const journeyProof = journeyProofFor(home, team);
  await update(store.tasks, task.id, (t) => {
    still(t);
    const fields = { ask, council: closed, ...(t.sentUp ? { sentUp: null } : {}) };
    if (t.status === "question") return withEvent({ ...t, ...fields }, who, `council ${closed.id} weighed it: ${outcome.why}`);
    return move(t, "question", "status", who, { all, journeyProof }, { fields, why: `council ${closed.id}: ${outcome.why}` });
  });
  const counted = tally(closed);
  console.info(
    [
      `${closed.asked ? "With the operator, now with the council's ranking" : "Raised to the operator"}: ${closed.headline}`,
      `${outcome.verdict === "clear" ? `The council agreed, and it's theirs all the same${outcome.held ? ` (${outcome.held})` : ""}` : `The council didn't settle it${outcome.held ? ` (${outcome.held})` : ""}`}: ${outcome.why}.`,
      ...(counted.voters.length
        ? counted.ranked.map((key) => {
            const o = counted.options.find((x) => x.key === key);
            return `  (${key}) ${o?.text}: ${o?.score}${key === outcome.recommended ? " (recommended)" : ""}`;
          })
        : []),
      ...unknownLines(closed, null),
      counted.voters.length
        ? "Their inbox shows each option's score and each seat's reasoning. It goes in your next message to them, as any question does."
        : "No seat weighed it, so it reaches them as you put it, with your recommendation. It goes in your next message to them, as any question does.",
    ].join("\n")
  );
  return 0;
};

// The whole council. A councillor reads the others only once its own scores are in (its brief does the same), so it
// names its seat.
const show: Handler = async ({ store, who }, [id], options) => {
  const task = await getTask(store, id);
  const council = councilOf(task);
  if (who === "councillor") {
    const seat = seatOf(who, options);
    const phase = phaseOf(council).phase;
    if (!council.opinions.some((o) => o.seat === seat) && (phase === "proposing" || phase === "weighing"))
      throw new Refused(`you read the other seats once your own scores are in: a6g council brief ${task.id} --seat ${seat} says what's next`);
  }
  console.info(options["json"] ? JSON.stringify(council, null, 2) : councilText(council, task));
  return 0;
};

const list: Handler = async ({ store }) => {
  const sat = (await store.tasks.all()).filter((t) => t.council);
  console.info(
    sat.length
      ? sat
          .map((t) => {
            const c = t.council as Council;
            return `#${t.id} ${c.id} ${c.topic} · ${c.outcome ? cameOf(c.outcome) : phaseOf(c).phase} · ${c.headline}`;
          })
          .join("\n")
      : "no councils"
  );
  return 0;
};

const SEAT = ["seat"];
const SCORES = ["a", "b", "c", "d", "e", "confidence", "why"];
const LINES = ["from", "theirs", "unknown", "keeps", "follows"];
const CHANGE = KEYS.map((key) => `if-${key}`);
const OPTIONS: Record<string, string[]> = {
  open: ["topic", "stakes", "confidence", "headline", "options", "reason", "principle"],
  brief: SEAT,
  propose: [...SEAT, "option", "why", "none"],
  opinion: [...SEAT, ...SCORES, ...LINES],
  wait: SEAT,
  revise: [...SEAT, ...SCORES, ...CHANGE, "theirs", "keeps", "follows"],
  hold: [...SEAT, "why", ...CHANGE, "theirs"],
  confirm: [...SEAT, "accept", "decline", "confidence", "why"],
  close: ["recommend", "lead", "undo"],
  show: ["json", "seat"],
  list: [],
};
const COMMANDS: Record<string, Handler> = {
  open,
  brief,
  propose: proposeOption,
  opinion,
  wait,
  revise: answerOthers(false),
  hold: answerOthers(true),
  confirm: confirmChange,
  close,
  show,
  list,
};

export async function council(argv: string[]): Promise<number> {
  const [sub = "help", ...rest] = argv;
  const handler = COMMANDS[sub];
  if (!handler) {
    console.info(USAGE);
    return sub === "help" || sub === "--help" ? 0 : 2;
  }
  const { positional, options } = parseArgs(rest, { booleans: ["none", "json", "help", "accept", "decline"] });
  if (options["help"] === true) {
    console.info(USAGE);
    return 0;
  }
  try {
    const known = OPTIONS[sub] ?? [];
    const unknown = Object.keys(options).filter((key) => key !== "--" && !known.includes(key));
    if (unknown.length)
      throw new Refused(
        `a6g council ${sub} takes ${known.length ? known.map((k) => `--${k}`).join(", ") : "no options"}, not ${unknown.map((k) => `--${k}`).join(", ")}`
      );
    const { home, team, run } = teamSession();
    if (team.board.type !== "tasks") throw new Refused("this team's board is GitHub issues (team.json board), so it keeps no council");
    const store = await openTeamStore(team, run, home);
    try {
      return await handler({ home, team, store, who: actor() }, positional, options);
    } finally {
      await store.close();
    }
  } catch (error) {
    if (error instanceof Refused) {
      console.error(`council: ${error.message}`);
      return 2;
    }
    throw error;
  }
}
