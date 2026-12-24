// Decisions on proposals: approving, rejecting, sending back for research and escalating to the operator. The CLI
// (a6g task approve/reject/research/escalate) and the web app both decide through here, by the move table in model.ts
// (who may decide what, from where), with the team's approval rules; each is checked again as it's written.
//
// On a team with a council the approver's escalation doesn't reach the operator by itself: it's held on the task
// (Task.sentUp) for the planner, whose council weighs it, and the council's close, the last step, settles it or raises
// it. So what's asked of the operator is decided once, with everything the team has said in front of it.
import { isTopic, releases, type Topic } from "./agreement.ts";
import { agreementOf } from "./controls.ts";
import { reviewOf } from "./decisions.ts";
import {
  type ApprovalRules,
  type Actor,
  type Approval,
  type Ask,
  askRefusal,
  BUILDS_NEEDED,
  fromStakeholder,
  move,
  moveRefusal,
  nowIso,
  OPERATOR,
  Refused,
  settledToBuild,
  SIZES,
  type Status,
  type Task,
  type Via,
} from "./model.ts";
import { rightRefusal } from "./organisation.ts";
import { type Store, update } from "./store.ts";

export type Decision = "approve" | "reject" | "research" | "escalate";
const TO: Record<Decision, Status> = { approve: "approved", reject: "rejected", research: "researching", escalate: "question" };
// An approval rule's escalation: work only the operator may approve, whatever anyone finds.
export const isApprovalRule = (rule: string | undefined): boolean => Boolean(rule?.startsWith("the approval rules:"));

// Why an escalation is the operator's, in words, as a planner's question carries the rule of the working agreement
// that asked it: the approval rule that sent it up, or the approver's own call. The agreement doesn't route these (who
// approves is team.json approval); the operator's inbox says so beside each. None for the operator's own.
// Sent up on the approver's own judgment, which no approval rule made the operator's.
export const OWN_CALL = "the approver's own call: a change of scope, or something it judged the operator's";
export function escalationRule(t: Task, who: Actor, approval: ApprovalRules): string | undefined {
  if (who === OPERATOR) return undefined;
  if (fromStakeholder(t) && t.screen?.verdict === "risky") return "the approval rules: work screened risky is the operator's to approve";
  if (fromStakeholder(t) && (approval.stakeholders ?? "operator") === "operator")
    return "the approval rules: work made of a stakeholder's words is the operator's to approve (team.json approval.stakeholders)";
  if (approval.mode === "thresholds" && t.score && SIZES[t.score.size] > SIZES[approval.maxSize])
    return `the approval rules: size ${t.score.size} is over this team's ${approval.maxSize} (team.json approval)`;
  return OWN_CALL;
}

// `who` decides on task `id`. An approval may carry a note; the others need one (why it's rejected, what to find
// out, what the operator has to decide). An escalation raises it to the operator, so it carries the team's
// recommendation too (the operator escalating to themselves needn't give one). Throws a Refused saying why when it
// can't.
export async function decide(
  store: Store,
  id: string,
  decision: Decision,
  {
    who,
    approval,
    text = "",
    recommendation = "",
    headline,
    options,
    builds,
    drops,
    marked = false,
    topic,
    principle,
    council = false,
    approvals = [],
  }: {
    who: Actor;
    // Whose yes this is, where the team's organisation says who may approve: the web app's to know, checked here.
    approvals?: Approval[] | undefined;
    approval: ApprovalRules;
    // The principle that would settle the question and others like it (Ask.principle).
    principle?: string | undefined;
    // The team has a council: the approver's escalation is held for it (Task.sentUp), and its close raises or settles it.
    council?: boolean;
    text?: string;
    recommendation?: string;
    headline?: string | undefined;
    options?: string[] | undefined;
    // An escalation's options, marked by what they do to the task (model.ts Ask.builds); `marked`: --builds was said,
    // be it a letter or none.
    builds?: string | undefined;
    drops?: string | undefined;
    marked?: boolean;
    topic?: string | undefined;
  }
): Promise<Task> {
  // The move rules read the whole graph, the task among it: one read, and the write tries that copy first.
  const all = await store.tasks.all();
  const task = all.find((t) => t.id === id.replace(/^#/, ""));
  if (!task) throw new Refused(`no task ${id}`);
  if (who === OPERATOR) {
    const withheld = rightRefusal(await store.organisation(), "proposals", approvals, nowIso(), { one: decision !== "approve" });
    if (withheld) throw new Refused(withheld);
  }
  const held = decision === "escalate" && council && who !== OPERATOR;
  const to = held ? "researching" : TO[decision];
  const via: Via = decision;
  // A council's settlement on building work only the operator approves lets the approver approve it only while it
  // still stands: the agreement is still at the level that left such work to the team, and the operator hasn't
  // overturned the decision it was recorded as.
  let settledBuild: ((t: Task) => boolean) | undefined;
  if (decision === "approve" && who !== OPERATOR && settledToBuild(task)) {
    const controls = await store.controls.all();
    const made = (await store.decisions.all()).find((d) => d.id === task.council?.outcome?.decision);
    const stands = releases(agreementOf(controls).agreement.level) && made !== undefined && reviewOf(made, controls)?.verdict !== "overturned";
    settledBuild = (t) => stands && t.id === task.id && settledToBuild(t);
  }
  const ctx = { all, approval, ...(settledBuild ? { settledBuild } : {}) };
  const refusal = moveRefusal(task, to, via, who, ctx);
  if (refusal) throw new Refused(refusal);
  if (decision !== "approve" && !text.trim()) throw new Refused("say why");
  // An escalation may say what it's about, so the operator's answers to it count by topic like any question's.
  if (topic !== undefined && (decision !== "escalate" || !isTopic(topic)))
    throw new Refused("--topic says what an escalation is about: one of the agreement's topics");
  const about: { topic?: Topic } = isTopic(topic) ? { topic } : {};
  const rule = decision === "escalate" ? escalationRule(task, who, approval) : undefined;
  const why: { rule?: string } = rule ? { rule } : {};
  // What only the operator may approve is put to them so that their yes approves it: without that, their answer sent
  // the work back to an approver who could only escalate it again.
  if (decision === "escalate" && who !== OPERATOR) {
    const unasked = askRefusal(
      {
        reason: text,
        recommendation,
        ...(headline === undefined ? {} : { headline }),
        ...(options === undefined ? {} : { options }),
        ...(builds === undefined ? {} : { builds }),
        ...(drops === undefined ? {} : { drops }),
        ...(principle?.trim() ? { principle: principle.trim() } : {}),
      },
      who
    );
    if (unasked) throw new Refused(unasked);
    if (rule && isApprovalRule(rule) && !options?.length)
      throw new Refused(
        `this one is the operator's to approve (${rule.replace(/^the approval rules: /, "")}): put the choice to them as options, and say which approves it, so their answer does: --options "Build it as proposed | Not now" --builds a --drops b`
      );
    if (options?.length && !marked) throw new Refused(BUILDS_NEEDED);
  }
  const ask: Ask | null =
    decision === "escalate"
      ? {
          reason: text.trim(),
          recommendation: recommendation.trim(),
          ...(headline?.trim() ? { headline: headline.trim() } : {}),
          ...(options?.length ? { options } : {}),
          ...(builds ? { builds } : {}),
          ...(drops ? { drops } : {}),
          by: who,
          at: nowIso(),
          ...about,
          ...why,
          ...(principle?.trim() ? { principle: principle.trim().replace(/\s+/g, " ") } : {}),
        }
      : null;
  return update(
    store.tasks,
    task.id,
    (t) =>
      decision === "approve"
        ? move(t, to, via, who, ctx, {
            fields: { approval: { by: who, at: nowIso(), note: text, ...(approvals.length ? { people: approvals } : {}) } },
            why: text || undefined,
          })
        : move(t, to, via, who, ctx, {
            fields: {
              notes: [...t.notes, { at: nowIso(), by: who, text }],
              ...(ask ? (held ? { sentUp: ask } : { ask }) : {}),
            },
            why: held ? `sent up, for the council first: ${text}` : text,
          }),
    task
  );
}
