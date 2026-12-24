// What each dollar a team spends was for: every request is its role's (the transcript's agent), and either a task's or,
// when no task is in hand, a reason's. A member on a task's branch works for that task. The rest work in the team's
// checkout on the integration branch, where the branch says nothing: the planner between events, the reviewers and the
// approver, the innovator, the council. For those, what they were told and what they then did says it: a turn opens on
// a message (the planner's tick, "the builder of #142 finished", "Review task 142 on branch …"), and an agent's own
// commands name the task it turns to (a6g task approve 142, git diff …a6g/b142-…). A request goes to the task the turn
// was about, or the last one the agent turned to in it; with none, to the reason the turn opened with.
//
// Read from the transcripts as they're counted (lib/usage.ts), so it costs nothing to keep and no agent reports it.

// Why a request with no task was made, by what opened its turn. Each has words for the operator (REASON_WORDS).
export const REASONS = [
  "tick",
  "start",
  "compaction",
  "members",
  "operator",
  "merges",
  "ideas",
  "business",
  "audits",
  "proposals",
  "council",
  "journeys",
  "direction",
  "environment",
  "setup",
  "other",
] as const;
export type Reason = (typeof REASONS)[number];
export const isReason = (value: unknown): value is Reason => typeof value === "string" && (REASONS as readonly string[]).includes(value);

export const REASON_WORDS: Record<Reason, { label: string; means: string }> = {
  tick: { label: "Routine check-ins", means: "the planner looking over the work when the watchdog wakes it, before it turns to a task" },
  start: { label: "Starting up", means: "a fresh planner reading the team's documents and log" },
  compaction: { label: "Catching up", means: "an agent's context filled: it was summarised, and the agent read itself back in" },
  members: { label: "Minding members", means: "the planner checking on members at work, or one that stopped" },
  operator: { label: "Your messages", means: "reading and acting on what you said" },
  merges: { label: "Merges", means: "the merge queue's word on a branch, read with no single task" },
  ideas: { label: "Idea passes", means: "the innovator's research for new work, before any of it is a task" },
  business: { label: "Business reads", means: "the business lead's reads with no single task" },
  audits: { label: "Page audits", means: "the UX specialist's passes over the pages, before any finding is a task" },
  proposals: { label: "Deciding on proposals", means: "the approver reading the queue, before it turns to one" },
  council: { label: "Councils", means: "council seats weighing a question with no task named" },
  journeys: { label: "Whole journeys", means: "walking finished journeys and checking how they fit, with no task named" },
  direction: { label: "Direction", means: "proposing where the product goes next" },
  environment: { label: "The environment", means: "keeping the team's app and harness running, with no task" },
  setup: { label: "Setting up", means: "the interview and the team's first documents" },
  other: { label: "Other work with no task", means: "a turn none of the above describes" },
};

// The roles that work for no task unless told one: what their turns are for when the words don't say.
const ROLE_REASON: Record<string, Reason> = {
  innovator: "ideas",
  "business-lead": "business",
  approver: "proposals",
  "ux-specialist": "audits",
  walker: "journeys",
  architect: "journeys",
  councillor: "council",
  scaffolder: "environment",
  setup: "setup",
};

export interface Context {
  task: string | null;
  reason: Reason | null;
}

const id = (text: string | undefined): string | null => (text && /^\d{1,9}$/.test(text) ? String(Number(text)) : null);
const first = (text: string, patterns: RegExp[]): string | null => {
  for (const pattern of patterns) {
    const found = id(pattern.exec(text)?.[1]);
    if (found) return found;
  }
  return null;
};

// A task's branch, wherever it's named: a6g/b142-…, a6g/t-142-…, a6g/sec142-… (lib/tasks/model.ts ticketOf makes them).
const BRANCH = /\ba6g\/(?:x-[a-z][a-z0-9-]*?-|[a-z]+-?)(\d+)(?:-|\b)/;

// The task a turn's opening message is about, from the factory's own words for it: a member's report, the merge
// queue's word, a review's or the approver's brief.
const PROMPT_TASK: RegExp[] = [
  // A member's thread finished: "Delegated task … (b1952 · Its title) [completed]".
  /^Delegated task \S+ \([a-z]+-?(\d+) · /,
  // "(a · Approve #1953: …)": the task is in the title.
  /^Delegated task \S+ \([a-z]* · [^)]*?#(\d+)/,
  /^merge-queue: .*?\bClosed: (\d+)/,
  /^merge-queue: \S*?a6g\/[a-z]+-?(\d+)/,
  /\b(?:review|round[- ]\d+ review|security review(?:, round \d+,)?) of task #?(\d+)/i,
  /^(?:review|security review) task #?(\d+)/i,
  /\bdecide on proposal #?(\d+)/i,
];
// Then the tasks it names, from the surest way of naming one to the loosest, each way on its own: one task named a
// way is the turn's; several are a turn about more than one (two branches to review, three proposals), which the
// task each then turns to says. A journey is named last: a brief that names one and a task is about the task.
const NAMED: RegExp[] = [/\btask #?(\d+)\b/gi, new RegExp(BRANCH.source, "g"), /#(\d+)\b/g, /\bjourney #?(\d+)\b/gi];
function named(text: string): string | null {
  for (const pattern of NAMED) {
    const ids = new Set([...text.matchAll(pattern)].flatMap((m) => id(m[1]) ?? []));
    if (ids.size === 1) return [...ids][0] ?? null;
    if (ids.size > 1) return null;
  }
  return null;
}
const promptTask = (text: string): string | null => first(text, PROMPT_TASK) ?? named(text);

// What a turn opens with, from the message that opened it (the planner's tick, a member's report, a reviewer's brief).
// `role` without the factory's prefix.
export function fromPrompt(text: string, role: string | null): Context {
  const head = text.slice(0, 1200);
  if (/^This session is being continued from a previous conversation/.test(head)) return { task: null, reason: "compaction" };
  if (/^Start the team\b|pick it up where your log leaves off|^Continue where you left off/.test(head)) return { task: null, reason: "start" };
  if (/^tick \(/.test(head)) return { task: null, reason: "tick" };
  if (/^Delegated task \S+ \(i · /.test(head) || /\b(?:[Ii]nnovation|[Ii]deas|[Gg]rowth) pass\b/.test(head)) return { task: null, reason: "ideas" };
  if (
    /\b(?:UX|ux) (?:audit|scoring|batch)|\b[Aa]udit (?:the )?(?:\w+ )?pages\b|\bscore (?:every|each) main page/.test(head) &&
    !/^Delegated task/.test(head)
  )
    return { task: null, reason: "audits" };
  if (/^(?:member waits|retired planner)\b|^Delegated task .*\[(?:failed|interrupted|cancelled)\]/.test(head) && !BRANCH.test(head))
    return { task: promptTask(head), reason: "members" };
  if (/^(?:The operator|Operator|From the operator|Reply from)\b|\bthe operator (?:replied|wrote|says|said|answered)\b/i.test(head))
    return { task: promptTask(head), reason: "operator" };
  const task = promptTask(head);
  if (task) return { task, reason: null };
  // A member's report on work that names no task.
  if (/^Delegated task /.test(head)) return { task: null, reason: "members" };
  if (/^merge-queue:/.test(head)) return { task: null, reason: "merges" };
  if (/\bdirection\b.*\bpropos/i.test(head)) return { task: null, reason: "direction" };
  if (/\bcouncil\b/i.test(head)) return { task: null, reason: "council" };
  return { task: null, reason: (role ? ROLE_REASON[role] : undefined) ?? "other" };
}

// Whether an agent's commands move what its turn is for. The planner and the approver go from task to task within a
// turn, so the task each turns to is the one it works for. Any other role works for what its turn was opened with: a
// reviewer reading a related task still reviews its own, and an idea pass that reads the tasks it builds on is still an
// idea pass. Only a turn that named neither (a builder told to claim the next task) is moved by what it then takes.
const PASSES: ReadonlySet<Reason> = new Set(["ideas", "business", "audits", "direction", "council", "compaction", "start"]);
export const commandsMove = (role: string | null, context: Context): boolean =>
  role === "planner" || role === "approver" || (!context.task && !(context.reason && PASSES.has(context.reason)));

// The task an agent turns to with a command, or null: what it shows, notes, moves, approves, reviews or merges.
const COMMAND_TASK: RegExp[] = [
  /\ba6g\s+task\s+(?:show|note|status|approve|reject|research|escalate|edit|score|answer|ask|claim|release|submit|screen|reopen)\s+#?(\d+)\b/,
  /\ba6g\s+(?:council\s+(?:open|close|show)|decision\s+(?:record|show|note))\b[^\n|;&]*?(?:--task\s+|\s)#?(\d+)\b/,
  /\ba6g\s+(?:merge|verdict\s+review)\s+a6g\/[a-z]+-?(\d+)\b/,
];
export function fromCommand(command: string): string | null {
  return first(command, COMMAND_TASK) ?? id(BRANCH.exec(command)?.[1]);
}

// The task a tool call turns to: a shell command's, or the member a planner starts (its title starts with the role's
// letter and the task: "b1952 · …").
export function fromToolUse(name: string, input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const fields = input as Record<string, unknown>;
  if (name === "Bash" && typeof fields["command"] === "string") return fromCommand(fields["command"]);
  if (name.endsWith("delegate_task")) {
    const title = typeof fields["title"] === "string" ? fields["title"] : "";
    return id(/^[a-z]+-?(\d+) · /.exec(title)?.[1]) ?? id(/#(\d+)\b/.exec(title)?.[1]) ?? null;
  }
  return null;
}

// The words of a user message that opened a turn, or null for a tool's result, Claude Code's own lines, and empty ones.
export function promptText(content: unknown): string | null {
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    if (content.some((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "tool_result")) return null;
    text = content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .join("\n");
  }
  text = text.trim();
  if (!text || /^<(?:command-|local-command-|system-reminder)/.test(text) || /^\[Request interrupted/.test(text)) return null;
  return text;
}

// The task named by the tool calls in an assistant message's content, the last one first (the one it turns to).
export function toolTask(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (let i = content.length - 1; i >= 0; i--) {
    const part = content[i] as { type?: unknown; name?: unknown; input?: unknown } | null;
    if (part && part.type === "tool_use" && typeof part.name === "string") {
      const task = fromToolUse(part.name, part.input);
      if (task) return task;
    }
  }
  return null;
}

// Whether a tool call of the planner's changed anything: it started, told or stopped a member, wrote a file, or ran a
// command that moves a task, a branch or a question on. Looking changes nothing, and neither does its log.
const LOOKS =
  /^(?:(?:status|teams|log|check|metrics|dispatch|handoffs|blast|doctor|help|prompt)\b|(?:task|request|council|decision|principle|direction|verdict|walk|release|merge|env|pages|e2e|harness|ready|finish|preflight|agreement|budget)(?:\s+(?:list|show|summary|pace|status|route|help|explain|check)\b|(?:\s+--(?:json|all|level\s+\w+))*\s*(?:$|[|;&>)\n])))/;
export function changesSomething(name: string, input: unknown): boolean {
  if (/^(?:Write|Edit|MultiEdit|NotebookEdit)$/.test(name) || /(?:delegate_task|_send|_interrupt|_respond|_start|_create|_archive)$/.test(name))
    return true;
  const command = name === "Bash" && input && typeof input === "object" ? (input as { command?: unknown }).command : null;
  if (typeof command !== "string") return false;
  return (
    /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|merge|push|rebase|revert|cherry-pick|reset|restore|apply|mv|rm)\b/.test(command) ||
    [...command.matchAll(/(?:^|[\s;&|(])a6g\s+(?=\w)/g)].some((m) => !LOOKS.test(command.slice(m.index + m[0].length)))
  );
}
