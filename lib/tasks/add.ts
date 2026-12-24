// Adding a task to the graph, as the factory's commands and its web app both do: the planner's work and the operator's
// are proposals (the operator's may go in approved), and everyone else's goes to triage for the planner, with a
// severity when it's a bug or a UX finding and a body that says what happened. Free of the CLI, so the web app runs the
// same code.
import {
  type Actor,
  type Approval,
  designOpen,
  type FeatureRequest,
  type Kind,
  MERGE,
  newTask,
  nowIso,
  OPERATOR,
  Refused,
  type Screen,
  type Severity,
  type Status,
  type Task,
  type Verdict,
  withEvent,
} from "./model.ts";
import { newWhole } from "./journey.ts";
import { rightRefusal } from "./organisation.ts";
import { type Store, update } from "./store.ts";

export interface TaskInput {
  title: string;
  kind: Kind;
  severity?: Severity | null;
  body?: string;
  area?: string | null;
  files?: string[];
  parent?: string | null;
  after?: string[];
  request?: string | null;
  // The operator's own task, approved as it's added (a6g task add --approved).
  approved?: boolean;
  // Whose yes that is, where the team's organisation says who may approve (organisation.ts).
  approvals?: Approval[];
  // The person who added or suggested it from the web app, as their stakeholder id, never a name (Article 8).
  from?: string | null;
  // The team decision it follows from (Task.decision).
  decision?: string | null;
  // The planner's screen of this task itself, where it's made of a request (a6g task add --screen): what this part
  // alone would need. A request screened risky doesn't pass its verdict on: each task made of it says its own.
  screen?: { verdict: Verdict; note: string } | null;
  // On a team whose journeys are whole, the roles with a seat on a journey's panel (journey.ts seatsOf): a journey
  // added there keeps a record, and is held to it. Null on any other team.
  seats?: string[] | null;
  // The line of the app checklist it's for: a6g ready --file's alone (lib/ready.ts), never an option of a6g task add.
  line?: string | null;
  criteria?: string[];
}

// Who proposes work rather than filing it for triage.
export const proposes = (who: Actor): boolean => who === OPERATOR || who === "planner";

// The status a task `who` adds starts in.
export const startsAs = (who: Actor, approved = false): Status => (proposes(who) ? (who === OPERATOR && approved ? "approved" : "proposed") : "triage");

// `who` adds a task to `team`'s graph. Throws a Refused saying why when it can't.
export async function addTask(store: Store, team: string, input: TaskInput, who: Actor): Promise<Task> {
  const title = input.title.trim();
  if (!title) throw new Refused("give the task a title: what should be true");
  const status = startsAs(who, input.approved);
  const severity = input.severity ?? null;
  const body = input.body ?? "";
  // A member's finding goes to triage, and says how bad it is and what happened; the planner's work is a proposal.
  if (!proposes(who) && ["bug", "ux"].includes(input.kind) && !severity) throw new Refused("a finding says how bad it is: --sev blocker|major|minor");
  if (!proposes(who) && body.length < 20) throw new Refused("say what happened and what should happen, with steps: --body or --body-file");
  // A direction proposal is asked for, never added: a6g direction ask (direction.ts) checks it's due and one at a time.
  if (input.kind === "direction")
    throw new Refused("a direction proposal is asked for with a6g direction ask (or on the web app's Direction page), not added as a task");
  const all = await store.tasks.all();
  // The design check-in holds feature work while it's open: one at a time, and never a member's to add.
  if (input.kind === "design") {
    if (!proposes(who) && who !== MERGE) throw new Refused(`the design check-in is the planner's to add (or the operator's); you're the ${who}`);
    const open = designOpen(all);
    if (open) throw new Refused(`#${open.id} is the design check-in already (${open.status}): add to it with a note, or raise it`);
  }
  const byId = new Map(all.map((t) => [t.id, t]));
  const parent = input.parent?.replace(/^#/, "") || null;
  if (parent && byId.get(parent)?.kind !== "journey")
    throw new Refused(`--parent names a journey; #${parent} ${byId.has(parent) ? "isn't one" : "doesn't exist"}`);
  const after = [...new Set((input.after ?? []).map((id) => id.replace(/^#/, "")).filter(Boolean))];
  for (const id of after) if (!byId.has(id)) throw new Refused(`--after: no task ${id}`);
  const decision = input.decision?.trim().replace(/^#/, "") || null;
  if (decision) {
    if (!proposes(who)) throw new Refused(`saying which decision work follows from is the planner's; you're the ${who}`);
    if (!(await store.decisions.get(decision))) throw new Refused(`--decision: no decision ${decision} (a6g decision list)`);
  }
  const request = input.request ?? null;
  let promoted: FeatureRequest | null = null;
  if (request) {
    if (!proposes(who)) throw new Refused(`promoting a feature request is the planner's; you're the ${who}`);
    promoted = await store.requests.get(request);
    if (!promoted) throw new Refused(`no feature request ${request}`);
    // The planner makes work of a stakeholder's words only once it has screened them; the operator decides for itself.
    if (who !== OPERATOR && !promoted.screen)
      throw new Refused(`screen request ${request} first: a6g request screen ${request} clear|risky --note "what you checked"`);
    // A risky request is risky for what some part of it asks. Each task made of it is screened for what that task
    // alone would need, so a part that needs none of it isn't held as the operator's with the part that does.
    if (who !== OPERATOR && promoted.screen?.verdict === "risky" && !input.screen)
      throw new Refused(
        `request ${request} was screened risky (${promoted.screen.note}). Say what this task alone would need: --screen risky --screen-note "<which of it this part needs>", or --screen clear --screen-note "<what you checked: it needs none of it>". A clear part is the approver's to decide like any proposal; a risky one is the operator's`
      );
  }
  if (input.screen && !request) throw new Refused("--screen is for a task made of a request (--request rN): the team's own work isn't screened");
  if (input.screen && who !== "planner") throw new Refused(`screening a stakeholder's words is the planner's; you're the ${who}`);
  if (input.screen && !input.screen.note.trim()) throw new Refused('say what you checked, and for risky what this task would need: --screen-note "…"');
  const screen: Screen | null = input.screen
    ? { verdict: input.screen.verdict, by: who, at: nowIso(), note: input.screen.note.trim() }
    : (promoted?.screen ?? null);
  const fields = newTask({
    team,
    title,
    kind: input.kind,
    status,
    severity,
    body,
    area: input.area ?? null,
    files: input.files ?? [],
    parent,
    after,
    request,
    by: who,
    ...(input.from ? { from: input.from } : {}),
    ...(decision ? { decision } : {}),
    ...(screen ? { screen } : {}),
    ...(input.kind === "journey" && input.seats ? { journey: newWhole(input.seats) } : {}),
    ...(input.line ? { line: input.line } : {}),
    ...(input.criteria?.length ? { criteria: input.criteria } : {}),
  });
  if (status === "approved") {
    const at = nowIso();
    const withheld = rightRefusal(await store.organisation(), "proposals", input.approvals, at);
    if (withheld) throw new Refused(withheld);
    fields.approval = {
      by: OPERATOR,
      at,
      note: "added approved by the operator",
      ...(input.approvals?.length ? { people: input.approvals } : {}),
    };
  }
  // Who it came from, in its history too: the history is what the planner and the operator read back.
  if (input.from) fields.history = fields.history.map((e) => ({ ...e, what: `${e.what}, from the web app by stakeholder ${input.from}` }));
  if (decision) fields.history = fields.history.map((e) => ({ ...e, what: `${e.what}, following decision ${decision}` }));
  const task = await store.tasks.create(fields);
  if (promoted)
    await update(store.requests, promoted.id, (r) =>
      withEvent({ ...r, status: "promoted", tasks: [...new Set([...r.tasks, task.id])] }, who, `${r.status} → promoted: task ${task.id}`, {
        from: r.status,
        to: "promoted",
      })
    );
  return task;
}
