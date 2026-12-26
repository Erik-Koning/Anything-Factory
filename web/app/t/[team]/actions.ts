"use server";
// A team's writes. Each checks the session and the person's role for the team (an admin's second factor too) before
// it reads or writes anything, then calls the factory's own code.
import { budgetRefusal } from "../../../../lib/layers.ts";
import { describeLoops, loopLimitsOf } from "../../../../lib/loops.ts";
import { refresh, revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { ActionResult } from "../../../components/action-result.ts";
import { JOINS, listed, whyOff } from "../../../components/mac-standing.ts";
import { clip, withNotice } from "../../../components/ui.tsx";
import { agreementFrom, DEFAULT_AGREEMENT, isLevel, isReserved, LEVEL_NAMES, levelAt, TOPICS } from "../../../../lib/tasks/agreement.ts";
import { DIRECTION_LIMITS, DIRECTION_VERDICTS, type DirectionVerdict, VERDICT_WORDS } from "../../../../lib/tasks/direction.ts";
import { answerOutcome, waitsOnOperator } from "../../../../lib/tasks/answer.ts";
import { IDEAS_AREA } from "../../../../lib/tasks/model.ts";
import {
  can,
  DECISION_ID,
  decisionProblem,
  isDecision,
  isKind,
  isSeverity,
  LIMITS,
  requestProblem,
  TASK_ID,
  taskIds,
  taskProblem,
  TEAM_PARAM,
} from "../../../server/access.ts";
import { notGranted } from "../../../server/db.ts";
import { contactOfForm, levelRefusal, readsAgreement } from "../../../server/decided.ts";
import {
  accountsAfter,
  ACTION_WORDS,
  actionFromWeb,
  addTaskFromWeb,
  agreementFromWeb,
  answerAsOperator,
  answerDirectionAsOperator,
  askDirectionFromWeb,
  budgetFromWeb,
  controlsOf,
  decideAsOperator,
  decisionsOf,
  describeHold,
  type HoldScope,
  inUnit,
  isHoldScope,
  isTeamAction,
  levelFromWeb,
  limitsOf,
  machineLimitsFromWeb,
  macFromWeb,
  macWithdrawnFromWeb,
  pauseFromWeb,
  Refused,
  restoreFromWeb,
  resumeFromWeb,
  retiredOf,
  retireFromWeb,
  reviewFromWeb,
  sendRequest,
  stakeholderOf,
  storeFor,
  subscriptionsFromWeb,
  tasksFor,
  type TeamDoc,
  teamDoc,
  withdrawPrincipleAsOperator,
} from "../../../server/factory.ts";
import { answerText, asRecommended, shownAs, waitingOf } from "../../../server/inbox.ts";
import { organisationOfTeam } from "../../../server/organisations.ts";
import { linkedMachines } from "../../../server/machines.ts";
import { othersLeave } from "../../../server/mac-asks.ts";
import { macsOn } from "../../../server/macs.ts";
import {
  busyWith,
  goneWords,
  joining,
  joinsFrom,
  leads,
  nameOf,
  noLead,
  noLeave,
  noLimit,
  noSubscriptions,
  type NotNow,
  type OnTeam,
  ownRepo,
  seenAt,
} from "../../../server/macs-view.ts";
import { memberships, takeRequestAllowance } from "../../../server/people.ts";
import { askerCan, Waits, WENT_WRONG, yesTo } from "../../../server/approvals.ts";
import { checkCode } from "../../../server/step-up.ts";
import { type MacAsk, macAskWords, macOf, macOpen, macsOf, macStepWords, macWithdraws } from "../../../../lib/tasks/mac.ts";
import { mapAskOf, mapAskWords } from "../../../../lib/tasks/map.ts";
import { noForget } from "../../../../lib/tasks/on-team.ts";
import { aboutWords, type CheckAsk, checkAskWords, yourChecks } from "../../../../lib/tasks/your-checks.ts";
import { offSite, quietSince } from "../../../server/views.ts";
import { allowed, allowedRight, allowedToStop, authHeaders, getViewer, NotAllowed, record } from "../../../server/viewer.ts";

const text = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

// What an action did, into the audit log beside the page it renders rather than before it: the write starts at once,
// and after() holds the request open until it's in (audit() logs one that fails, as before).
const logged = (...entry: Parameters<typeof record>): void => after(record(...entry));

// What an action that didn't go ahead says: why it was refused; or, for one that takes a second person's yes, that it
// was asked and waits for them (server/approvals.ts), which isn't a refusal, and is in the log already.
const outcomeOf = (error: unknown): ActionResult => (error instanceof Waits ? { ok: error.message } : { error: reasonOf(error) });

// A refusal in words; anything else is logged and said plainly.
function reasonOf(error: unknown): string {
  if (error instanceof NotAllowed || error instanceof Refused) return error.message;
  console.error(error);
  return WENT_WRONG;
}
// All an ask does, a line each, for the second person whose yes it takes (server/approvals.ts).
const lines = (...each: (string | null | undefined | false)[]): string => each.filter(Boolean).join("\n");

export interface RequestFormState {
  error: string | null;
  title: string;
  body: string;
}

// A request from the form, from the person's own stakeholder record on the team.
export async function sendRequestAction(_previous: RequestFormState, form: FormData): Promise<RequestFormState> {
  const team = text(form, "team");
  const title = text(form, "title");
  const body = text(form, "body");
  const again = (error: string): RequestFormState => ({ error, title, body });
  let id: string;
  try {
    if (!TEAM_PARAM.test(team)) return again("No such team.");
    const viewer = await allowed("requests:send", team);
    const problem = requestProblem(title, body);
    if (problem) return again(problem);
    if (!(await teamDoc(team))) return again("No such team.");
    if (!(await takeRequestAllowance(viewer.userId, LIMITS.requestsPerDay)))
      return again(`You've sent ${LIMITS.requestsPerDay} requests and suggestions today, the most a day; send this one tomorrow.`);
    const label = viewer.admin ? "operator" : ((await memberships({ userId: viewer.userId, team }))[0]?.label ?? "stakeholder");
    const from = await stakeholderOf(team, viewer, label);
    id = (await sendRequest(team, { title, body, from: from.id, admin: viewer.admin })).id;
    logged(viewer, { action: "request.sent", outcome: "ok", team, target: `${id} ${title.trim()}` });
  } catch (error) {
    return again(reasonOf(error));
  }
  redirect(withNotice(`/t/${team}/requests/${id}`, { ok: "Request sent. The planner reads it and answers here." }));
}

export interface TaskFormState {
  error: string | null;
  title: string;
  body: string;
  kind: string;
  severity: string;
  parent: string;
  after: string;
  approved: boolean;
}

// A task from the form: an admin adds it as the operator (proposed, or approved as it's added); a member suggests it
// for the planner to triage. Either way the task records who it came from, by their stakeholder record. Suggestions
// count towards the person's daily limit.
export async function addTaskAction(_previous: TaskFormState, form: FormData): Promise<TaskFormState> {
  const team = text(form, "team");
  const fields = {
    title: text(form, "title"),
    body: text(form, "body"),
    kind: text(form, "kind"),
    severity: text(form, "severity"),
    parent: text(form, "parent"),
    after: text(form, "after"),
    approved: text(form, "approved") === "yes",
  };
  const again = (error: string): TaskFormState => ({ error, ...fields });
  let task: { id: string; status: string };
  try {
    if (!TEAM_PARAM.test(team)) return again("No such team.");
    // An admin adds; anyone else may only suggest, whatever the form says. Agreeing to what someone else asked to add
    // approved (server/approvals.ts) adds it as they'd have: all it takes of the second person is that right.
    const agreeing = fields.approved && (await askerCan(form, "tasks:add", team));
    const admin = agreeing || can(await getViewer(), "tasks:add", team);
    const viewer = agreeing ? await allowedRight("proposals", team) : await allowed(admin ? "tasks:add" : "tasks:suggest", team);
    const problem = taskProblem(fields, !admin);
    if (problem) return again(problem);
    // Approving it as it's added is approving a proposal: whoever holds that does.
    if (admin && fields.approved) await allowedRight("proposals", team);
    if (fields.parent && !TASK_ID.test(fields.parent.replace(/^#/, ""))) return again("Choose a journey from the list.");
    if (!(await teamDoc(team))) return again("No such team.");
    const after = admin ? (taskIds(fields.after) ?? []) : [];
    if (after.length) {
      const known = new Set((await tasksFor(team)).map((t) => t.id));
      const missing = after.filter((id) => !known.has(id));
      if (missing.length) return again(`There's no task ${missing.map((id) => `#${id}`).join(", ")} on this team.`);
    }
    if (!admin && !(await takeRequestAllowance(viewer.userId, LIMITS.requestsPerDay)))
      return again(`You've sent ${LIMITS.requestsPerDay} requests and suggestions today, the most a day; send this one tomorrow.`);
    // Whoever adds it, admin or member, is on the task as their stakeholder record, as a request's sender is.
    const label = admin ? "operator" : ((await memberships({ userId: viewer.userId, team }))[0]?.label ?? "stakeholder");
    const from = (await stakeholderOf(team, viewer, label)).id;
    // An innovation pass the admin asks for: research in the ideas area, which the planner hands to the innovator.
    const ideas = admin && fields.kind === "ideas";
    task = await addTaskFromWeb(
      team,
      {
        title: fields.title,
        body: fields.body,
        ...(ideas ? { area: IDEAS_AREA } : {}),
        kind: ideas ? "research" : isKind(fields.kind, !admin) ? fields.kind : "feature",
        severity: isSeverity(fields.severity) && (admin || fields.kind === "bug" || fields.kind === "ux") ? fields.severity : null,
        parent: admin ? fields.parent || null : null,
        after,
        approved: admin && fields.approved,
        ...(admin && fields.approved
          ? {
              approvals: await yesTo(viewer, team, "proposals", {
                action: "addTaskAction",
                form,
                says: `add “${fields.title.trim()}”, approved`,
                detail: lines(
                  `Kind: ${ideas ? "ideas, for the innovator" : isKind(fields.kind, false) ? fields.kind : "feature"}`,
                  isSeverity(fields.severity) && `Severity: ${fields.severity}`,
                  fields.parent && `Part of the journey #${fields.parent.replace(/^#/, "")}`,
                  after.length > 0 && `After ${after.map((id) => `#${id}`).join(", ")}`,
                  `\n${fields.body}`
                ),
              }),
            }
          : {}),
      },
      { admin, from }
    );
    logged(viewer, {
      action: admin ? "task.added" : "task.suggested",
      outcome: "ok",
      team,
      target: `#${task.id} ${fields.title.trim()}`,
      detail: task.status,
    });
  } catch (error) {
    if (error instanceof Waits) redirect(withNotice(`/t/${team}`, { ok: error.message }));
    return again(reasonOf(error));
  }
  const said =
    task.status === "triage"
      ? `Suggested as #${task.id}. The planner triages it.`
      : `#${task.id} added, ${task.status === "approved" ? "approved" : "proposed"}.`;
  redirect(withNotice(`/t/${team}/tasks/${task.id}`, { ok: said }));
}

const DONE: Record<string, string> = { approve: "approved", reject: "rejected", research: "sent back for research", escalate: "escalated" };

// An admin decides on a proposal, as the operator, by the factory's move table and the team's approval rules. The page
// stays where it is, refreshed, and says what happened in a toast.
export async function decideAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  const decision = text(form, "decision");
  const note = text(form, "text");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    viewer = await allowedRight("proposals", team);
    if (!TASK_ID.test(id) || !isDecision(decision)) throw new Refused("That isn't a decision on a task.");
    const problem = decisionProblem(decision, note);
    if (problem) throw new Refused(problem);
    // The page's own copy of the task (its version, in the form): the planner can edit a proposal while the page is
    // open, and a decision is on what was read. The page comes back with the task as it stands. The task is read
    // beside the team's approval rules.
    const seen = text(form, "seen");
    // What an organisation has someone answer for is what they read: an approval that doesn't say what that was isn't one.
    if (!seen && decision === "approve" && (await organisationOfTeam(team))) throw new Refused(`Approve #${id} from its page, so it's as you read it.`);
    const [current, settings] = await Promise.all([seen ? storeFor(team).tasks.get(id) : Promise.resolve(null), teamDoc(team)]);
    if (seen && String(current?.version) !== seen)
      throw new Refused(`#${id} changed after this page was loaded. It's shown as it stands now: read it again, then decide.`);
    const approvals = await yesTo(viewer, team, "proposals", {
      action: "decideAction",
      form,
      says: `${decision} #${id}${current ? ` ${current.title}` : ""}`,
      detail: note,
      task: id,
      one: decision !== "approve",
    });
    const task = await decideAsOperator(team, id, decision, note, settings, approvals);
    result = { ok: `#${task.id} ${DONE[decision]}.` };
    logged(viewer, {
      action: "task.decided",
      outcome: "ok",
      team,
      target: `#${task.id} ${task.title}`,
      detail: `${decision}${note.trim() ? `: ${note.trim()}` : ""}`,
    });
  } catch (error) {
    result = outcomeOf(error);
    // A refusal to someone allowed to decide is worth keeping (the move table said no); one to anyone else, too.
    if (result.error)
      logged(viewer ?? (await getViewer()), {
        action: "task.decided",
        outcome: "refused",
        team,
        target: TASK_ID.test(id) ? `#${id}` : null,
        detail: `${decision}: ${result.error}`,
      });
  }
  // What waits on the operator changed: the header's and the tab's counts with it.
  revalidatePath("/", "layout");
  refresh();
  return result;
}

export interface AnswerFormState {
  error: string | null;
  pick: string;
  extra: string;
  // Said once it's sent (components/answer-form.tsx shows it in a toast).
  ok?: string;
}

// An admin answers what waits on them (a question, or blocked work), as the operator: the option they chose and what
// they added, read against the task as it is now. The task stays where it is; the planner acts on the answer.
export async function answerAction(_previous: AnswerFormState, form: FormData): Promise<AnswerFormState> {
  const team = text(form, "team");
  const id = text(form, "id");
  const pick = text(form, "pick");
  const extra = text(form, "extra");
  const again = (error: string): AnswerFormState => ({ error, pick, extra });
  if (!TEAM_PARAM.test(team)) return again("No such team.");
  let viewer = null;
  // A team no Mac runs gets it once one does (server/views.ts quietSince).
  let waits = false;
  // The principle this answer confirmed, by its id, when it did.
  let confirmed: string | null = null;
  try {
    viewer = await allowedRight("proposals", team);
    if (!TASK_ID.test(id)) return again("That isn't a task.");
    if (extra.length > LIMITS.note) return again(`Keep it to ${LIMITS.note.toLocaleString("en")} characters.`);
    // The task, and the team's settings for what the page says after, read together.
    const [task, doc] = await Promise.all([storeFor(team).tasks.get(id), teamDoc(team).catch(() => null)]);
    if (!task) return again(`There's no task #${id} on this team.`);
    waits = doc ? quietSince(doc) !== null : false;
    const waiting = waitingOf(task, [task]);
    // The form answers the question it was drawn with (its token; the form for adding to an answer offers nothing
    // and sends none). One the team changed since comes back as it stands, with nothing chosen: the options an answer
    // is read against here would otherwise be ones the operator never saw.
    const shown = text(form, "shown");
    if ((pick || shown) && shown !== shownAs(waiting)) {
      logged(viewer, {
        action: "task.answered",
        outcome: "refused",
        team,
        target: `#${id} ${task.title}`,
        detail: "the question changed after the page was loaded",
      });
      revalidatePath("/", "layout");
      return { error: `The team changed #${id} after this page was loaded. It's shown as it stands now: read it again, then answer.`, pick: "", extra };
    }
    const said = answerText(pick, extra, waiting);
    if ("problem" in said) return again(said.problem);
    // The team's recommendation as it stood (the one it gave when it raised the task, not one read out of the task's
    // words; the recommendation, or the option it names, with nothing added) is answered as that: the factory writes
    // its words and marks the answer so. Anything else is the operator's own answer, in the form's words.
    const recommended = waiting.recommendationFrom === "asked" && asRecommended(pick, extra, waiting);
    // The tick beside the recommendation: the principle the question carries, as this page showed it (the form's
    // token covers it), confirmed with this answer.
    const principle = recommended && text(form, "principle") === "1" ? waiting.principle : null;
    // An answer that takes the option which builds the work approves it.
    const builds = answerOutcome(task, { text: said.text, ...(recommended ? { took: "recommendation" as const } : {}) }) === "build";
    if (builds && !shown && (await organisationOfTeam(team)))
      throw new Refused(`Answer #${id} from its page, so it's as you read it: this answer has it built.`);
    const approvals = await yesTo(viewer, team, "proposals", {
      action: "answerAction",
      form,
      says: `answer #${id} ${task.title}`,
      detail: lines(
        recommended ? `Go with the recommendation: ${waiting.recommendation ?? ""}` : said.text,
        builds && "This approves it: the team builds it.",
        principle && `And from now on the team decides others like it by this: ${principle}`
      ),
      task: id,
      of: [task.title, task.body, task.kind],
      one: !builds,
    });
    const answered = await answerAsOperator(
      team,
      id,
      recommended ? "" : said.text,
      recommended,
      waiting.recommendation ?? undefined,
      task,
      principle,
      approvals
    );
    confirmed = answered.notes.at(-1)?.principle ? `p${id}` : null;
    logged(viewer, {
      action: "task.answered",
      outcome: "ok",
      team,
      target: `#${id} ${task.title}`,
      detail: `${clip(answered.notes.at(-1)?.text ?? said.text, 300)}${confirmed ? ` (confirmed the principle ${confirmed})` : ""}`,
    });
  } catch (error) {
    if (error instanceof Waits) return { error: null, pick: "", extra: "", ok: error.message };
    const reason = reasonOf(error);
    logged(viewer ?? (await getViewer()), {
      action: "task.answered",
      outcome: "refused",
      team,
      target: TASK_ID.test(id) ? `#${id}` : null,
      detail: reason,
    });
    return again(reason);
  }
  revalidatePath("/", "layout");
  refresh();
  return {
    error: null,
    pick: "",
    extra: "",
    ok: `${
      waits
        ? `Answer sent on #${id}. No Mac runs the team now: the planner gets it once one does.`
        : `Answer sent on #${id}. The planner gets it within a minute and moves #${id} on.`
    }${confirmed ? ` The team decides the next question like it by ${confirmed}, and flags it for you.` : ""}`,
  };
}

// What a pause, a stop or a resume asked for, in words.
function controlWords(control: { kind: string; scope: HoldScope | null; tasks: string[]; journeys: string[]; until?: "reset" | null }): string {
  if (control.kind === "resume") return "resume";
  const until = control.until === "reset" ? ", until its usage limit resets" : "";
  if (control.scope === "now" || !control.scope) return `stop${until}`;
  return `pause after ${describeHold({ scope: control.scope, tasks: control.tasks, journeys: control.journeys })}${until}`;
}

// Whether no Mac runs the team now (server/views.ts quietSince): what's asked of it waits for one.
async function noMac(team: string): Promise<boolean> {
  const doc = await teamDoc(team).catch(() => null);
  return doc !== null && quietSince(doc) !== null;
}

// When the team's Mac applies what was asked: within a minute, or once one runs it.
const applies = async (team: string): Promise<string> =>
  (await noMac(team)) ? "No Mac runs the team now: it applies once one does." : "The team's Mac applies it within a minute.";

// An admin stops, pauses or resumes the team, as the operator: "stop" is a pause now (nothing starts or merges;
// members finish their turn), "pause" waits for the work or journeys under way. With `until` "reset", the pause ends
// when the usage limit the team waits on resets (its lead resumes it then); a stop asked of a team stopped already
// only changes that. The lead's watchdog applies it within a minute; the page refreshes in place and says so in a toast.
export async function controlAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const kind = text(form, "kind");
  const scope = kind === "stop" ? "now" : text(form, "scope");
  const note = text(form, "note").trim();
  const until = text(form, "until") === "reset" ? ("reset" as const) : null;
  const journeys = form.getAll("journey").filter((value): value is string => typeof value === "string" && TASK_ID.test(value));
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  const action = kind === "resume" ? "team.resumed" : "team.paused";
  let result: ActionResult;
  let viewer = null;
  try {
    // Resuming is a right of its own; stopping never waits on one: whoever runs the team, or may resume it, stops it.
    const person = kind === "resume" ? await allowedRight("run", team) : await allowedToStop(team);
    viewer = person;
    if (kind !== "pause" && kind !== "stop" && kind !== "resume") throw new Refused("That isn't a stop, a pause or a resume.");
    if (kind !== "resume" && !isHoldScope(scope)) throw new Refused("Choose when the team pauses.");
    if (note.length > LIMITS.note) throw new Refused(`Keep the note to ${LIMITS.note} characters.`);
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    // Only where it will be read: a lead on an earlier factory version would leave the team paused for good.
    if (until && kind !== "resume" && !doc.status?.untilReset)
      throw new Refused(
        "The team's Mac runs a factory version that can't end a pause at the usage limit's reset. Upgrade it, or resume the team yourself."
      );
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const control =
      kind !== "resume" && isHoldScope(scope)
        ? await pauseFromWeb(team, { scope, journeys, note, from, until })
        : await resumeFromWeb(team, {
            note,
            from,
            yes: () => yesTo(person, team, "run", { action: "controlAction", form, says: "resume the team", detail: note, one: true }),
          });
    const what = controlWords(control);
    result = { ok: `Asked to ${what}. ${await applies(team)}` };
    logged(viewer, { action, outcome: "ok", team, target: control.id, detail: `${what}${note ? `: ${note}` : ""}` });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error)
      logged(viewer ?? (await getViewer()), { action, outcome: "refused", team, target: null, detail: `${kind} ${scope}: ${result.error}`.trim() });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// An admin asks the team's lead to do something at once (lib/tasks/controls.ts TEAM_ACTIONS): restart the planner or
// the environment, upgrade the factory, wake the team, or delete it. Deleting takes the team's name, typed, and a code
// from the authenticator; the rest complete at once. The lead's watchdog starts each within a minute and says what came
// of it, which the overview shows.
export async function teamAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const action = text(form, "action");
  const note = text(form, "note").trim();
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  const audit = isTeamAction(action) ? (`team.${action}` as const) : "team.action";
  let result: ActionResult;
  let viewer = null;
  try {
    const person =
      action === "interrupt" ? await allowedToStop(team) : await allowedRight("run", team, action === "unregister" ? "team:retire" : "team:control");
    viewer = person;
    if (!isTeamAction(action)) throw new Refused("That isn't something the team's Mac can do.");
    // A commit is allowed from the question that carries it (allowAction), never on its own.
    if (action === "allow") throw new Refused("Allow a commit from the question that asks for it, in Waiting on you.");
    // A change to who does each hand-off says what it changes, and takes a code.
    if (action === "map") throw new Refused("Change who does each hand-off from the team's map.");
    if (action === "check") throw new Refused("Give a check from Waiting on you.");
    if (note.length > LIMITS.note) throw new Refused(`Keep the note to ${LIMITS.note} characters.`);
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    if (action === "unregister") {
      if (text(form, "confirm").trim() !== team) throw new Refused(`Type the team's name, ${team}, to delete it.`);
      const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
      if (wrong) throw new Refused(wrong);
    }
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const yes = () => yesTo(person, team, "run", { action: "teamAction", form, says: ACTION_WORDS[action].asked, one: true });
    // Read while its Macs are still on it.
    const macs = action === "unregister" ? await macsOn(doc) : [];
    const control = await actionFromWeb(team, { action, note, from, ...(action === "interrupt" ? {} : { yes }) });
    const others = action === "unregister" ? await othersLeave(doc, macs, from, yes) : null;
    result = {
      ok:
        others !== null
          ? [
              `Deleted from the site, and stopped. ${await applies(team)} It's taken off its Mac then, its files and history kept.`,
              others.asked.length ? `${listed(others.asked)} ${others.asked.length === 1 ? "was" : "were"} asked to leave it too.` : "",
              others.there.length
                ? `${listed(others.there)} can't be asked from here, and ${others.there.length === 1 ? "starts" : "start"} nobody more for it: a6g unregister ${team} there takes it off.`
                : "",
            ]
              .filter(Boolean)
              .join(" ")
          : action === "interrupt"
            ? (await noMac(team))
              ? "Stopped. No Mac runs the team now: its work is interrupted once one does."
              : "Stopped. Within a minute its Mac interrupts every member at work and the planner's turn; the overview says what it stopped."
            : `${ACTION_WORDS[action].asked}. ${await applies(team)}`,
    };
    logged(viewer, { action: audit, outcome: "ok", team, target: control.id, detail: note || ACTION_WORDS[action].asked });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: audit, outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// An admin changes who does each hand-off (the team's map, lib/tasks/map.ts), as the operator, with a code from their
// authenticator, or asks for a change to be tried on the team's history first, which changes nothing and takes none. The
// form says what changes as JSON, held here to the map the team's Mac last reported, and by the Mac to the one in force:
// it checks the change again, writes it to the team's file and commits it, within a minute.
export async function mapAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const trying = text(form, "only") === "try";
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("rules", team);
    viewer = person;
    const view = (await teamDoc(team))?.status?.map;
    if (!view) throw new Refused("The team's Mac hasn't said who does each hand-off yet: it does once its factory version reads the map.");
    let raw: unknown;
    try {
      raw = JSON.parse(text(form, "ask").slice(0, 20_000));
    } catch {
      throw new Refused("Choose what changes first.");
    }
    const { only: _only, ...change } = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
    const map = mapAskOf({ ...change, ...(trying ? { only: "try" } : {}) }, view);
    if (typeof map === "string") throw new Refused(`${map[0]?.toUpperCase()}${map.slice(1)}.`);
    const words = mapAskWords(map, view).join("; ");
    if (!trying) {
      const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
      if (wrong) throw new Refused(wrong);
    }
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const control = await actionFromWeb(team, {
      action: "map",
      note: "",
      from,
      map,
      ...(trying
        ? {}
        : { yes: () => yesTo(person, team, "rules", { action: "mapAction", form, says: "change who does each hand-off", detail: words, coded: true }) }),
    });
    result = {
      ok: trying
        ? `Trying it on the team's history, which changes nothing. ${(await noMac(team)) ? "No Mac runs the team now: what it finds shows here once one does." : "What it finds shows here within a minute or two."}`
        : `Asked: ${words}. ${await applies(team)}`,
    };
    logged(viewer, { action: "team.map", outcome: "ok", team, target: control.id, detail: `${trying ? "tried: " : ""}${words}` });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: "team.map", outcome: "refused", team, target: null, detail: result.error });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// The operator gives one of the team's own checks (lib/tasks/your-checks.ts): it passes, with a code from their
// authenticator, since the work then goes on; or it goes back, with what's wrong. It's about exactly what the page showed.
export async function checkAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  const note = text(form, "note").trim();
  const verdict = text(form, "verdict") === "pass" ? "pass" : "issues";
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("proposals", team);
    viewer = person;
    if (!TASK_ID.test(id)) throw new Refused("That isn't a task.");
    if (verdict === "issues" && !note) throw new Refused("Say what's wrong, so it can be put right.");
    if (note.length > LIMITS.note) throw new Refused(`Keep it to ${LIMITS.note.toLocaleString("en")} characters.`);
    if (verdict === "pass") {
      const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
      if (wrong) throw new Refused(wrong);
    }
    const task = await storeFor(team).tasks.get(id);
    if (!task) throw new Refused(`There's no task #${id} on this team.`);
    const due = yourChecks(task).find((c) => c.check === text(form, "check"));
    if (!due) throw new Refused(`#${id} doesn't wait on that check any more.`);
    if (due.sha !== text(form, "sha")) throw new Refused(`#${id} changed after this page was loaded. It's shown as it stands now: look at it again.`);
    const ask: CheckAsk = { task: id, check: due.check, title: due.title, subject: due.subject, sha: due.sha, verdict, note };
    const words = checkAskWords(ask);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const control = await actionFromWeb(team, {
      action: "check",
      note,
      from,
      check: ask,
      yes: () =>
        yesTo(person, team, "proposals", {
          action: "checkAction",
          form,
          says: `${verdict === "pass" ? "pass" : "send back"} "${due.title}" on ${aboutWords(ask)} (#${id})`,
          detail: note,
          task: id,
          ...(verdict === "pass" ? { coded: true } : { one: true }),
        }),
    });
    result = { ok: `Asked to record that ${words}. ${await applies(team)}` };
    logged(viewer, {
      action: "team.check",
      outcome: "ok",
      team,
      target: `#${id} ${task.title}`,
      detail: `${words}${note ? `: ${clip(note, 300)}` : ""} (${control.id})`,
    });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error)
      logged(viewer ?? (await getViewer()), {
        action: "team.check",
        outcome: "refused",
        team,
        target: TASK_ID.test(id) ? `#${id}` : null,
        detail: result.error,
      });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// An admin allows the commit a question carries (a branch that checks less, lib/tasks/model.ts Ask.allow), as the
// operator would with a6g harness allow: the team's lead allows it within a minute and answers the question with it,
// which the planner hears and queues the merge again. The page's copy of the commit (the form's) must still be the
// question's: one the team raised again since is read again first. Their reason goes with the allowance.
export async function allowAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  const sha = text(form, "sha");
  const why = text(form, "why").trim().replace(/\s+/g, " ");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("allow", team);
    viewer = person;
    if (!TASK_ID.test(id)) throw new Refused("That isn't a task.");
    if (!why) throw new Refused("Say why it may: it's kept with the allowance.");
    if (why.length > LIMITS.note) throw new Refused(`Keep the reason to ${LIMITS.note.toLocaleString("en")} characters.`);
    // Letting the tests check less is a guardrail lifted: a code from the authenticator, as for the budget and secrets.
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const task = await storeFor(team).tasks.get(id);
    if (!task) throw new Refused(`There's no task #${id} on this team.`);
    const allow = task.ask?.allow;
    if (!waitsOnOperator(task) || !allow) throw new Refused(`#${id} doesn't wait on you to allow a commit now: the planner moved it on.`);
    if (allow.sha !== sha)
      throw new Refused(`The team raised #${id} again with another commit after this page was loaded. It's shown as it stands now: read it again.`);
    const short = allow.sha.slice(0, 9);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const control = await actionFromWeb(team, {
      action: "allow",
      note: why,
      from,
      allow: { task: id, branch: allow.branch, sha: allow.sha, why },
      yes: () =>
        yesTo(person, team, "allow", {
          action: "allowAction",
          form,
          says: `allow ${allow.branch} at ${short} to check less (#${id})`,
          detail: lines(why, `The commit: ${allow.sha}`),
          task: id,
          coded: true,
        }),
    });
    result = {
      ok: (await noMac(team))
        ? `Asked to allow ${allow.branch} at ${short}. No Mac runs the team now: it's allowed once one does.`
        : `Asked to allow ${allow.branch} at ${short}. Its Mac allows it within a minute, and the planner hears of it as your answer to #${id} and queues the merge again.`,
    };
    logged(viewer, {
      action: "team.allow",
      outcome: "ok",
      team,
      target: `#${id} ${task.title}`,
      detail: `${allow.branch} at ${short}: ${clip(why, 300)} (${control.id})`,
    });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error)
      logged(viewer ?? (await getViewer()), {
        action: "team.allow",
        outcome: "refused",
        team,
        target: TASK_ID.test(id) ? `#${id}` : null,
        detail: result.error ?? "",
      });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// An admin takes a team off the site, or puts one back, as the operator. Nothing on any Mac changes: the site stops
// listing it, or lists it again (server/factory.ts).
export async function siteAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const kind = text(form, "kind");
  const note = text(form, "note").trim();
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  const action = kind === "restore" ? "team.restored" : "team.retired";
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("run", team, "team:retire");
    viewer = person;
    if (kind !== "retire" && kind !== "restore") throw new Refused("That isn't taking the team off the site or putting it back.");
    if (note.length > LIMITS.note) throw new Refused(`Keep the note to ${LIMITS.note} characters.`);
    if (!(await teamDoc(team))) throw new Refused("No such team.");
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const yes = () => yesTo(person, team, "run", { action: "siteAction", form, says: `${kind} the team`, one: true });
    const control = kind === "retire" ? await retireFromWeb(team, { note, from, yes }) : await restoreFromWeb(team, { from, yes });
    result = {
      ok:
        kind === "retire"
          ? "Taken off the site. Its pages still open from a link, and you can put it back from here."
          : "Back on the site: on Teams, and in Waiting on you when it asks.",
    };
    logged(viewer, { action, outcome: "ok", team, target: control.id, detail: kind === "retire" ? note || "taken off the site" : "put back" });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action, outcome: "refused", team, target: null, detail: `${kind}: ${result.error}` });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// A limit as it was typed: dollars, or percent of a subscription's week; null for none.
function amountIn(typed: string, unit: "usd" | "subscription", what: string): number | null {
  const value = typed.trim().replace(/^\$/, "").replace(/%$/, "");
  if (!value) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > (unit === "subscription" ? 10_000 : 1_000_000))
    throw new Refused(unit === "subscription" ? `${what} is a percentage, from 0 to 10,000.` : `${what} is dollars, from 0 to 1,000,000.`);
  return n === 0 ? null : Math.round(n * 100) / 100;
}
const inWords = (n: number | null, unit: "usd" | "subscription"): string => (n === null ? "none" : unit === "subscription" ? `${n}%` : `$${n}`);

// An admin sets the team's budget, as the operator, with a code from their authenticator. Each limit is dollars
// (API-equivalent), blank for none; the lead's watchdog holds the team to it from its next run.
export async function budgetAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  const amounts = { daily: text(form, "daily").trim(), weekly: text(form, "weekly").trim(), total: text(form, "total").trim() };
  try {
    const person = await allowedRight("rules", team);
    viewer = person;
    // Dollars, or percent of a subscription's week (over 100 for more than one subscription's worth).
    const unit = text(form, "unit") === "subscription" ? "subscription" : "usd";
    const amount = (key: keyof typeof amounts): number | null => amountIn(amounts[key], unit, `The ${key} budget`);
    const limits = { daily: amount("daily"), weekly: amount("weekly"), total: amount("total") };
    // When spending that goes nowhere is stopped: blank is the factory's, 0 turns it off, dollars otherwise.
    const loops: { task?: number | null; team?: number | null } = {};
    for (const [field, key, what] of [
      ["loopTask", "task", "a task"],
      ["loopTeam", "team", "the team"],
    ] as const) {
      const value = text(form, field).trim().replace(/^\$/, "");
      if (!value) continue;
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0 || n > 100_000) throw new Refused(`What stops ${what} is dollars, from 0 (off) to 100,000.`);
      loops[key] = n === 0 ? null : Math.round(n * 100) / 100;
    }
    if (!(await teamDoc(team))) throw new Refused("No such team.");
    const past = budgetRefusal(await organisationOfTeam(team), { ...limits, unit });
    if (past) throw new Refused(past);
    // The limits on single subscriptions, which the form shows: said before the code is spent.
    const dropAccounts = text(form, "dropAccounts") === "yes";
    const { names, stay, refusal } = accountsAfter(limitsOf(await storeFor(team).controls.all()), unit, dropAccounts);
    if (refusal) throw new Refused(refusal);
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const money = (n: number | null): string => inWords(n, unit);
    const own = limits.daily !== null || limits.weekly !== null || limits.total !== null;
    const said = [
      own
        ? `${money(limits.daily)} a day, ${money(limits.weekly)} a week, ${money(limits.total)} in all${unit === "subscription" ? " of a subscription's week" : ""}`
        : "no budget",
      Object.keys(loops).length ? describeLoops(loopLimitsOf({ loops })) : null,
      names ? `the limits on ${names} ${stay ? "stay" : "are gone"}` : null,
    ]
      .filter(Boolean)
      .join("; ");
    const control = await budgetFromWeb(team, {
      ...limits,
      unit,
      autoResume: text(form, "autoResume") === "yes",
      restart: text(form, "restart") === "yes",
      loops,
      dropAccounts,
      from,
      yes: () =>
        yesTo(person, team, "rules", {
          action: "budgetAction",
          form,
          says: `set the budget: ${said}`,
          detail: lines(
            `When it pauses the team for a day or a week, the team ${text(form, "autoResume") === "yes" ? "starts again by itself when the next one starts" : "waits for someone to resume it"}.`,
            text(form, "restart") === "yes" && "What's counted “in all” starts again from nothing.",
            `${describeLoops(loopLimitsOf({ loops })).replace(/^s/, "S")}.`
          ),
          coded: true,
        }),
    });
    result = { ok: `${own ? "The budget is" : "The team has"} ${said}. The team's Mac holds it to that from its next run.` };
    logged(viewer, { action: "team.budget", outcome: "ok", team, target: control.id, detail: said, trail: said });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: "team.budget", outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  refresh();
  return result;
}

// An admin chooses the Claude subscriptions the team runs on, as the operator, with a code from their authenticator:
// every role's list, or one role's own, in order (none clears it). Which login a team's agents use, and so whose limits
// they spend, changes only for someone holding their second factor at that moment. The lead's watchdog writes the list
// and moves the roles within a minute (lib/steer.ts). With `machine`, those of another of the team's Macs, which takes them
// itself.
export async function subscriptionsAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  const role = text(form, "role").trim() || null;
  const use = form.getAll("use").filter((value): value is string => typeof value === "string");
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("rules", team);
    viewer = person;
    if (use.length > 8 || use.some((name) => !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)))
      throw new Refused("Choose the subscriptions from the team's Mac's own.");
    if (role !== null && !/^[a-z][a-z0-9-]{0,40}$/.test(role)) throw new Refused("Choose a role from the list.");
    const on = await macNamed(team, text(form, "machine"));
    const refused = on && noSubscriptions(on.team, on.mac, on.macs);
    if (refused) throw new Refused(told(refused));
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    // The lead's own are the team's, whichever way they were asked for.
    const { machine, record } = on && !leads(on.team, on.mac, on.macs) ? on.mac : {};
    const there = machine && record ? { id: machine.id, record } : undefined;
    const whose = role ? `The ${role === "planner" ? "planner" : `${role}s`}` : "The team";
    const where = there ? ` on ${there.record.name}` : "";
    const said = use.length
      ? `${whose} ${role && role !== "planner" ? "run" : "runs"} on ${use.join(", then ")}${where}`
      : role
        ? `${whose} ${role === "planner" ? "follows" : "follow"} the team's list${where}`
        : `The team runs on ${there?.record.name ?? "its Mac"}'s own login`;
    const control = await subscriptionsFromWeb(team, {
      role,
      use,
      from,
      ...(there ? { on: there } : {}),
      yes: () => yesTo(person, team, "rules", { action: "subscriptionsAction", form, says: `change the subscriptions: ${said}`, coded: true }),
    });
    result = { ok: `${said}. ${there ? "It" : "The team's Mac"} applies it within a minute, and moves each role once nothing of it is at work.` };
    logged(viewer, { action: "team.subscriptions", outcome: "ok", team, target: control.id, detail: said });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error)
      logged(viewer ?? (await getViewer()), { action: "team.subscriptions", outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  refresh();
  return result;
}

// The Mac of the team that a form names by the app's id for it, with the others it's judged beside; null when it names none.
async function macNamed(team: string, id: string): Promise<{ team: TeamDoc; mac: OnTeam; macs: OnTeam[] } | null> {
  const doc = await teamDoc(team);
  if (!doc) throw new Refused("No such team.");
  if (!id) return null;
  const macs = await macsOn(doc);
  const mac = macs.find(({ machine }) => machine?.id === id);
  if (!mac) throw new Refused("That Mac isn't on the team any more.");
  return { team: doc, mac, macs };
}
// Why something can't be asked of a Mac now, as a toast has room for: the page shows the command apart.
const told = ({ why, command }: NotNow): string => (command ? `${why.replace(/:$/, "")}: ${command}` : why);

// What the team may spend on one of its Macs, a day and a week, by an admin with a code: at a limit that Mac starts nobody
// more until the next day or week does, and the others go on (lib/budget.ts machinesSpent). It's named as its record has it,
// linked here or not, since each Mac holds itself to the budget it reads.
export async function machineLimitsAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("rules", team);
    viewer = person;
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    const macs = await macsOn(doc);
    const name = text(form, "name");
    const mac = macs.find((one) => nameOf(one) === name);
    if (!mac) throw new Refused("That Mac isn't on the team any more.");
    const refused = noLimit(doc, mac);
    if (refused) throw new Refused(told(refused));
    const unit = inUnit(limitsOf(await storeFor(team).controls.all())) ?? (text(form, "unit") === "subscription" ? "subscription" : "usd");
    // A budget takes nought for none; here that would let a Mac spend freely when it was meant to spend nothing.
    if ([text(form, "daily"), text(form, "weekly")].some((typed) => /^\s*\$?\s*0+(\.0*)?\s*%?\s*$/.test(typed)))
      throw new Refused(`Nought isn't a limit. Leave it blank for none; to have nobody start on ${name}, take it off the team.`);
    const daily = amountIn(text(form, "daily"), unit, "A day's limit");
    const weekly = amountIn(text(form, "weekly"), unit, "A week's limit");
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const said =
      daily === null && weekly === null
        ? `no limit of its own on ${name}`
        : `at most ${inWords(daily, unit)} a day and ${inWords(weekly, unit)} a week on ${name}${unit === "subscription" ? ", of a subscription's week" : ""}`;
    const control = await machineLimitsFromWeb(
      team,
      {
        machine: name,
        daily,
        weekly,
        unit,
        from,
        yes: () => yesTo(person, team, "rules", { action: "machineLimitsAction", form, says: `set what it may spend on one Mac: ${said}`, coded: true }),
      },
      macs.flatMap(({ record }) => record ?? [])
    );
    result = { ok: `The team has ${said}. ${name} holds to it from its next run.` };
    logged(viewer, { action: "team.budget", outcome: "ok", team, target: control.id, detail: said, trail: said });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: "team.budget", outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  refresh();
  return result;
}

// An admin asks one Mac to build for the team, to leave it or to lead it (lib/tasks/mac.ts), with a code, since it makes
// that Mac run the team's code, or stop. Only one of the person's own Macs is put on a team, as with a project to start;
// one that's on it already may be asked by whoever runs the team.
export async function macAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  const what = text(form, "do");
  let result: ActionResult;
  let viewer = null;
  let joined = false;
  try {
    const person = await allowedRight("run", team);
    viewer = person;
    const ask = what === "join" ? await joinAsked(person.userId, team, form) : await macAsked(team, what, form);
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const words = macAskWords(ask);
    const control = await macFromWeb(team, ask, {
      from,
      yes: () => yesTo(person, team, "run", { action: "macAction", form, says: `ask ${words}`, one: true, coded: true }),
    });
    result = { ok: `Asked ${words}. It looks every minute, and says here how it goes.` };
    joined = ask.do === "join";
    logged(viewer, { action: "team.mac", outcome: "ok", team, target: control.id, detail: words, trail: words });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: "team.mac", outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  if (joined) redirect(withNotice(`/t/${team}`, result) + "#macs");
  refresh();
  return result;
}
// To leave or to lead: a Mac that's on the team, and can.
async function macAsked(team: string, what: string, form: FormData): Promise<MacAsk> {
  if (what !== "leave" && what !== "lead") throw new Refused("Say whether the Mac is to join the team, leave it or lead it.");
  const on = await macNamed(team, text(form, "machine"));
  if (!on?.mac.machine) throw new Refused("Choose the Mac.");
  const { mac, macs } = on;
  const stop = text(form, "stop") === "now" ? "now" : "finish";
  const busy = busyWith(macOf(await controlsOf(team), on.mac.machine.id), what === "leave" && stop === "now");
  if (what === "lead" && offSite(on.team, retiredOf(await controlsOf(team)))) throw new Refused("The team is off this site: put it back first.");
  const refused = (what === "leave" ? noLeave(on.team, mac, macs) : noLead(on.team, mac, macs)) ?? busy;
  if (refused) throw new Refused(told(refused));
  const its = { machine: on.mac.machine.id, name: nameOf(mac) };
  return what === "lead" ? { do: "lead", ...its } : { do: "leave", ...its, stop };
}
// To join: a Mac of the person's that can be asked, the team's code from where the form said it comes, and their word that
// it may run there, where it isn't that Mac's own account's.
async function joinAsked(userId: string, team: string, form: FormData): Promise<MacAsk> {
  const doc = await teamDoc(team);
  if (!doc) throw new Refused("No such team.");
  const [macs, linked, controls] = await Promise.all([macsOn(doc), linkedMachines(), controlsOf(team)]);
  const from = joinsFrom(doc, macs, offSite(doc, retiredOf(controls)) !== null);
  if ("why" in from) throw new Refused(told(from));
  const mine = linked.filter((machine) => machine.userId === userId);
  const { able, others, asked } = joining(mine, macs, macsOf(controls));
  const id = text(form, "machine");
  const mac = able.find((one) => one.id === id);
  if (!mac) {
    const not = others.find((one) => one.id === id);
    const name = mine.find((one) => one.id === id)?.name;
    throw new Refused(
      not
        ? `${not.name} can't be asked now. ${whyOff(not, JOINS)}`
        : name && asked.includes(name)
          ? `${name} was asked to join the team already.`
          : name
            ? `${name} is on the team already.`
            : "Choose a Mac of yours that takes work from here."
    );
  }
  if (text(form, "repo") !== from.repo || text(form, "branch") !== from.branch)
    throw new Refused(`The team's code is ${from.repo} on ${from.branch} now, which isn't what this page showed. Look at it again.`);
  const trusted = text(form, "trusted") === "yes";
  if (!trusted && !ownRepo(from.repo, mac.github)) throw new Refused(`Tick that you trust ${from.repo}'s code to run on ${mac.name}.`);
  const use = form.getAll("use").filter((value): value is string => typeof value === "string");
  const known = linked.find((one) => one.id === id)?.projects?.subscriptions.map((sub) => sub.name) ?? [];
  const unknown = use.filter((name) => !known.includes(name));
  if (unknown.length) throw new Refused(`${mac.name} has no subscription named ${unknown.join(", ")}.`);
  return { do: "join", machine: mac.id, name: mac.name, repo: from.repo, branch: from.branch, use, ...(trusted ? { trusted } : {}) };
}

// Takes back what one Mac was asked, `of` naming the ask the person saw: until the Mac is at what it can't leave half done.
// One that has stopped is cleared away the same way; a Mac that was leaving goes on building for the team. It takes no code,
// as withdrawing a start takes none: nothing runs that didn't before.
export async function withdrawMacAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const of = text(form, "of");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("run", team);
    viewer = person;
    const state = macsOf(await controlsOf(team)).find(({ control }) => control.id === of);
    if (!state || state.withdrawn) throw new Refused("That ask isn't the one that stands any more: look at how the Macs are first.");
    const { name, do: what } = state.ask;
    if (!macWithdraws(state)) throw new Refused(`It's too late to withdraw that: ${name} is at "${macStepWords(state).toLowerCase()}".`);
    const open = macOpen(state);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const words = `${open ? "withdrew" : "cleared"} the ask of ${macAskWords(state.ask)}`;
    const control = await macWithdrawnFromWeb(team, of, {
      from,
      yes: () => yesTo(person, team, "run", { action: "withdrawMacAction", form, says: words, one: true }),
    });
    result = {
      ok:
        what === "leave" && state.step !== "refused" && state.step !== "expired"
          ? `${name} stays on the team: members start there again within a minute.`
          : !open
            ? "Cleared from this page."
            : what === "join"
              ? `Withdrawn: ${name} isn't put on the team.`
              : `Withdrawn: ${name} doesn't take the lead.`,
    };
    logged(viewer, { action: "team.mac", outcome: "ok", team, target: control.id, detail: words, trail: words });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: "team.mac", outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  refresh();
  return result;
}

// Takes a Mac that's gone for good off the team's list, with a code: only its record goes, since nobody can ask that Mac
// anything (lib/tasks/on-team.ts noForget). If it's on again after all, it puts itself back.
export async function forgetMacAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const name = text(form, "name");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    const person = await allowedRight("run", team);
    viewer = person;
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    const macs = await macsOn(doc);
    // Another may have its name since, once nobody had heard from it for long enough.
    const named = macs.filter((one) => nameOf(one) === name && one.record);
    const mac = named.find((one) => goneWords(one)) ?? named[0];
    if (!mac?.record) throw new Refused("That Mac isn't on the team any more.");
    const seen = seenAt(mac) ?? mac.record.seen;
    const refused = noForget(team, { ...mac.record, seen }, leads(doc, mac, macs), Date.now());
    if (refused) throw new Refused(refused);
    const wrong = await checkCode(viewer.userId, text(form, "code").replace(/\s+/g, ""), await authHeaders());
    if (wrong) throw new Refused(wrong);
    const words = `take ${name}, which is gone, off the team`;
    const yes = await yesTo(person, team, "run", { action: "forgetMacAction", form, says: words, one: true, coded: true });
    try {
      await storeFor(team).machines?.remove(mac.record.machine);
    } catch (error) {
      if (!notGranted(error)) throw error;
      throw new Refused(
        `This site's database user may not take a Mac off a team, so ${name} is still on it. Give that user remove on the task database's machines (web/README.md, Atlas), or, at a terminal of another of the team's Macs: a6g unregister ${team} --machine ${name}`
      );
    }
    // What it was asked and never did isn't waited for either.
    const asked = mac.machine ? macOf(await controlsOf(team), mac.machine.id) : null;
    if (asked && macWithdraws(asked))
      await macWithdrawnFromWeb(team, asked.control.id, { from: (await stakeholderOf(team, viewer, "operator")).id, yes: () => Promise.resolve(yes) });
    result = { ok: `${name} is off the team. If it's on again after all, it puts itself back within a few minutes.` };
    logged(viewer, { action: "team.mac", outcome: "ok", team, target: name, detail: words, trail: words });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error) logged(viewer ?? (await getViewer()), { action: "team.mac", outcome: "refused", team, target: null, detail: result.error ?? "" });
  }
  refresh();
  return result;
}

// An admin reviews what the team decided in the operator's place: agrees with it, or overturns it and says what to do
// instead. A control, like a pause: the lead's watchdog writes it onto the record and passes an overturn to the planner
// within a minute.
export async function reviewAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  const verdict = text(form, "verdict");
  const note = text(form, "note").trim();
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    viewer = await allowedRight("proposals", team);
    if (!DECISION_ID.test(id) || (verdict !== "agreed" && verdict !== "overturned")) throw new Refused("That isn't a review of a decision.");
    if (verdict === "overturned" && !note) throw new Refused("Say what to do instead: the planner acts on your words.");
    if (note.length > LIMITS.note) throw new Refused(`Keep it to ${LIMITS.note.toLocaleString("en")} characters.`);
    if (!(await teamDoc(team))) throw new Refused("No such team.");
    const decision = (await decisionsOf(team)).find((d) => d.id === id);
    if (!decision) throw new Refused(`There's no decision ${id} on this team.`);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const approvals = await yesTo(viewer, team, "proposals", { action: "reviewAction", form, says: `${verdict} ${id}`, one: true });
    await reviewFromWeb(team, { id, verdict, note, from, approvals });
    result = {
      ok: verdict === "agreed" ? `Agreed with ${id}.` : `Overturned ${id}. The planner gets what you wrote within a minute, and undoes it.`,
    };
    logged(viewer, {
      action: "decision.reviewed",
      outcome: "ok",
      team,
      target: `${id} ${clip(decision.question, 160)}`,
      detail: `${verdict}${note ? `: ${clip(note, 300)}` : ""}`,
    });
  } catch (error) {
    result = { error: reasonOf(error) };
    logged(viewer ?? (await getViewer()), {
      action: "decision.reviewed",
      outcome: "refused",
      team,
      target: DECISION_ID.test(id) ? id : null,
      detail: `${verdict}: ${result.error}`,
    });
  }
  // What's left to review changed: the tab's count with it.
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// A principle the operator confirmed with an answer, withdrawn: the team stops deciding by it from now on.
export async function withdrawPrincipleAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let result: ActionResult;
  let viewer = null;
  try {
    viewer = await allowedRight("proposals", team);
    if (!/^p\d{1,9}$/.test(id)) throw new Refused("That isn't a principle.");
    if (!(await teamDoc(team))) throw new Refused("No such team.");
    const approvals = await yesTo(viewer, team, "proposals", { action: "withdrawPrincipleAction", form, says: `withdraw ${id}`, one: true });
    const ended = await withdrawPrincipleAsOperator(team, id, approvals);
    result = { ok: `Withdrawn. The team no longer decides by ${id}; what it settled stays under Decided for you.` };
    logged(viewer, { action: "principle.withdrawn", outcome: "ok", team, target: id, detail: clip(ended.text, 300) });
  } catch (error) {
    result = { error: reasonOf(error) };
    logged(viewer ?? (await getViewer()), {
      action: "principle.withdrawn",
      outcome: "refused",
      team,
      target: /^p\d{1,9}$/.test(id) ? id : null,
      detail: result.error,
    });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// The slider on the agreement's page: the level alone, changed at once, the rest of the agreement as it stands.
export interface LevelFormState {
  error: string | null;
  // The level the slider shows when the form is made again: what was asked for, or what's now in force.
  level: string;
  ok?: string;
}
export async function levelAction(_previous: LevelFormState, form: FormData): Promise<LevelFormState> {
  const team = text(form, "team");
  // The slider posts its stop (1 to 5), which is what it shows whether or not scripts ran; the level's name is the
  // fallback, as a form without the slider posts it.
  const level = levelAt(text(form, "step")) ?? text(form, "level");
  const again = (error: string): LevelFormState => ({ error, level });
  if (!TEAM_PARAM.test(team)) return again("No such team.");
  let viewer = null;
  let said: string;
  try {
    const person = await allowedRight("rules", team);
    viewer = person;
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    if (!readsAgreement(doc)) throw new Refused("This team's factory version doesn't read the agreement yet: upgrade it first (a6g upgrade).");
    if (!isLevel(level)) throw new Refused("Choose one of the slider's five stops.");
    // A factory version that doesn't know a level reads it as its default, which asks more than the operator meant.
    const unread = levelRefusal(doc, level);
    if (unread) throw new Refused(unread);
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const { control, changes } = await levelFromWeb(team, {
      level,
      from,
      yes: (changes) =>
        yesTo(person, team, "rules", {
          action: "levelAction",
          form,
          says: `change how much the team decides itself to “${LEVEL_NAMES[level]}”`,
          detail: lines(...changes),
        }),
    });
    said = changes.join("; ");
    logged(viewer, { action: "team.agreement", outcome: "ok", team, target: control.id, detail: said });
  } catch (error) {
    if (error instanceof Waits) return { ...again(""), error: null, ok: error.message };
    const reason = reasonOf(error);
    logged(viewer ?? (await getViewer()), { action: "team.agreement", outcome: "refused", team, target: null, detail: reason });
    return again(reason);
  }
  revalidatePath("/", "layout");
  refresh();
  return { error: null, level, ok: `The agreement changed: ${clip(said, 200)}. The team follows it from now on.` };
}

export interface AgreementFormState {
  error: string | null;
  // Each topic the agreement may set, as it's set (TopicSetting): "follow", "ask", "council" or "decide".
  topics: Record<string, string>;
  notes: string;
  // How often a message may reach the operator: "team" (the team's own settings), "digest" or "priority"; and a
  // digest's window, in hours.
  messages: string;
  every: string;
  // Direction proposals: "default" (as the team's mode has them), "on", "asked" or "off"; and the cycles between steps
  // back.
  direction: string;
  directionEvery: string;
  // Said once it's changed (components/agreement-form.tsx shows it in a toast).
  ok?: string;
}

// An admin changes the team's working agreement, as the operator. The commands that ask the operator or decide for
// them read the newest agreement, and the lead's watchdog tells the planner within a minute. What was chosen and typed
// comes back with a refusal, so nothing is lost.
export async function agreementAction(_previous: AgreementFormState, form: FormData): Promise<AgreementFormState> {
  const team = text(form, "team");
  // The level isn't this form's: the slider sets it on its own (levelAction), and what's in force stays.
  const topics = Object.fromEntries(TOPICS.filter((topic) => !isReserved(topic)).map((topic) => [topic, text(form, `topic-${topic}`) || "follow"]));
  const notes = text(form, "notes");
  const messages = text(form, "messages") || "team";
  const every = text(form, "every");
  const direction = text(form, "direction") || "default";
  const directionEvery = text(form, "direction-every") || "3";
  const again = (error: string): AgreementFormState => ({ error, topics, notes, messages, every, direction, directionEvery });
  if (!TEAM_PARAM.test(team)) return again("No such team.");
  let viewer = null;
  let said: string;
  try {
    const person = await allowedRight("rules", team);
    viewer = person;
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    if (!readsAgreement(doc)) throw new Refused("This team's factory version doesn't read the agreement yet: upgrade it first (a6g upgrade).");
    const often = contactOfForm(messages, every);
    if ("problem" in often) throw new Refused(often.problem);
    const proposals = direction === "default" ? null : { reviews: direction, every: directionEvery };
    // Checked before anything is read: any level stands in for the one in force, which isn't this form's to say.
    const made = agreementFrom({ level: DEFAULT_AGREEMENT.level, topics, notes, contact: often.contact, direction: proposals });
    if ("problem" in made) throw new Refused(made.problem);
    // Whether anything changed is judged where it's recorded (agreementFromWeb): the same agreement is recorded again
    // when it leaves to the council a topic the council only advises on since an overturn.
    const from = (await stakeholderOf(team, viewer, "operator")).id;
    const { control, changes } = await agreementFromWeb(team, {
      topics,
      notes,
      contact: often.contact,
      direction: proposals,
      from,
      yes: (changes) =>
        yesTo(person, team, "rules", {
          action: "agreementAction",
          form,
          says: "change the working agreement",
          detail: lines(...changes, notes.trim() ? `\nIts standing instructions, as they'd read:\n${notes.trim()}` : "\nWith no standing instructions."),
        }),
    });
    said = changes.join("; ");
    logged(viewer, { action: "team.agreement", outcome: "ok", team, target: control.id, detail: said });
  } catch (error) {
    if (error instanceof Waits) return { ...again(""), error: null, ok: error.message };
    const reason = reasonOf(error);
    logged(viewer ?? (await getViewer()), { action: "team.agreement", outcome: "refused", team, target: null, detail: reason });
    return again(reason);
  }
  revalidatePath("/", "layout");
  refresh();
  return {
    error: null,
    topics,
    notes,
    messages,
    every,
    direction,
    directionEvery,
    ok: `The agreement changed: ${clip(said, 200)}. The team follows it from now on.`,
  };
}

// The operator answers a direction proposal (lib/tasks/direction.ts): accept it (in its wording or theirs), accept its
// smaller step, not now (for how many days), or no (and why). Signed in as someone who may decide for the team is
// enough. The answer is on the draft they read (`seen`): one the team changed since is refused, to be read again.
export async function directionAnswerAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const id = text(form, "id");
  const verdict = text(form, "verdict");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let viewer = null;
  let result: ActionResult;
  try {
    viewer = await allowedRight("direction", team);
    if (!TASK_ID.test(id)) throw new Refused("That isn't a proposal.");
    if (!(DIRECTION_VERDICTS as readonly string[]).includes(verdict))
      throw new Refused("Choose your answer: accept it, its smaller step, not now, or no.");
    const wording = text(form, "wording").trim();
    const reason = text(form, "reason").trim();
    if (reason.length > DIRECTION_LIMITS.reason) throw new Refused(`Keep the reason to ${DIRECTION_LIMITS.reason} characters.`);
    const accepts = verdict === "accept" || verdict === "smaller";
    // The draft they read, where someone answers for it or a second person has to read what they'd put in force.
    const draft = accepts && (await organisationOfTeam(team)) ? (await storeFor(team).tasks.get(id))?.proposal?.draft : null;
    if (draft && text(form, "seen") !== draft.at) throw new Refused(`the team changed #${id}'s proposal since you read it: read it again, then answer`);
    const becomes = wording || (verdict === "smaller" ? draft?.smaller?.becomes : draft?.becomes);
    const approvals = await yesTo(viewer, team, "direction", {
      action: "directionAnswerAction",
      form,
      says: `${VERDICT_WORDS[verdict as DirectionVerdict].toLowerCase()} for the direction proposal #${id}`,
      detail: lines(
        accepts && `The direction from now on: “${becomes ?? ""}”`,
        verdict === "accept" && draft?.now && `In place of: “${draft.now}”`,
        reason
      ),
      task: id,
      one: !accepts,
    });
    const task = await answerDirectionAsOperator(team, id, {
      approvals,
      verdict: verdict as DirectionVerdict,
      wording: verdict === "accept" || verdict === "smaller" ? wording || null : null,
      until: verdict === "later" ? text(form, "days") || null : null,
      reason,
      seen: text(form, "seen"),
    });
    const said = VERDICT_WORDS[verdict as DirectionVerdict];
    result = {
      ok:
        task.status === "approved"
          ? `${said}. It's in force now: the planner hears within a minute, writes it into the direction and files its first journeys.`
          : `${said}. The team keeps on as it is${verdict === "later" ? ", and proposes nothing like it before then" : ""}.`,
    };
    logged(viewer, {
      action: "direction.answered",
      outcome: "ok",
      team,
      target: `#${id} ${task.title}`,
      detail: clip(task.notes.at(-1)?.text ?? said, 300),
    });
  } catch (error) {
    result = outcomeOf(error);
    if (result.error)
      logged(viewer ?? (await getViewer()), {
        action: "direction.answered",
        outcome: "refused",
        team,
        target: TASK_ID.test(id) ? `#${id}` : null,
        detail: `${verdict}: ${result.error}`,
      });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}

// The operator asks for a direction pass: the team proposes where the product goes next, one at a time.
export async function directionAskAction(form: FormData): Promise<ActionResult> {
  const team = text(form, "team");
  const focus = text(form, "focus");
  if (!TEAM_PARAM.test(team)) return { error: "No such team." };
  let viewer = null;
  let result: ActionResult;
  try {
    viewer = await allowedRight("direction", team);
    if (focus.length > DIRECTION_LIMITS.focus) throw new Refused(`Keep the focus to ${DIRECTION_LIMITS.focus} characters.`);
    const doc = await teamDoc(team);
    if (!doc) throw new Refused("No such team.");
    const task = await askDirectionFromWeb(team, { focus, mode: doc.mode });
    result = { ok: `Asked for (#${task.id}). The planner starts the innovator on it at its next turn; it's here once it's drafted.` };
    logged(viewer, { action: "direction.asked", outcome: "ok", team, target: `#${task.id}`, detail: focus.trim() || "no focus" });
  } catch (error) {
    result = { error: reasonOf(error) };
    logged(viewer ?? (await getViewer()), { action: "direction.asked", outcome: "refused", team, target: null, detail: result.error });
  }
  revalidatePath("/", "layout");
  refresh();
  return result;
}
