// A team in the chat its operator reads already: Slack (./slack.ts) or Microsoft Teams (./teams.ts). What waits on them
// is posted there, a question or a proposal only they may approve, and the planner's reports; and what they answer
// there is their answer, as if given on the site.
//
// Whose word counts: only the people named when it was connected, by their id in that chat, which the chat itself signs
// or answers for; anyone else's is passed over. What they may do there is what the site asks no authenticator code for:
// a commit to allow or a secret to set is shown, and answered on the site. An answer is held to the question as it was
// posted: one the team changed since isn't answered unread, and neither is one too long to be shown there whole. Words
// that could mean either decide nothing: approving takes that word alone, or its button.
import { join } from "node:path";
import { readAppLink } from "../app.ts";
import type { Channel } from "../channels.ts";
import { loadTeam } from "../config.ts";
import { answersOn, nowIso, OPERATOR, Refused, type Task, waitingSince } from "../tasks/model.ts";
import { type Organisation, rightRefusal } from "../tasks/organisation.ts";
import { waitsOnOperator } from "../tasks/answer.ts";
import { decide } from "../tasks/decide.ts";
import { plain } from "../untrusted.ts";
import { readJson, writeJson } from "../util.ts";
import { answerSeen, optionsOf, seenOf } from "./api.ts";
import { apart, type Failures } from "./apart.ts";
import { connectionOf, listOf, readKeyOf, type Settings, workOf } from "./connections.ts";
import { CallProblem } from "./problem.ts";
import type { Run } from "./run.ts";
import { slack } from "./slack.ts";
import { teams } from "./teams.ts";

// What's posted: words only, each shown as it is, whatever it has in it.
export interface Post {
  head: string;
  parts: string[];
  options: { option: string; text: string }[];
  how: string;
  link: string | null;
  // For a button: what it answers, the question's whole fingerprint in it, or null where it can't be answered there.
  about: string | null;
  buttons: { option: string; text: string }[];
}
export interface Said {
  // Its place in the thread, which later ones are after.
  id: string;
  who: string;
  text: string;
  at: number;
}
export interface Chat {
  title: string;
  // How a person answers a post there; `code` names the question.
  how(code: string, options: boolean): string;
  // Posts it, and gives its thread ("" where the chat says none).
  post(post: Post): Promise<string>;
  say(thread: string, words: string): Promise<void>;
  // What people wrote under a post after `since`, oldest first. Only where the chat can be read.
  replies?(thread: string, since: string): Promise<Said[]>;
  // Shows that a post waits no more.
  settle?(thread: string, post: Post): Promise<void>;
  report(subject: string, markdown: string): Promise<string | null>;
}
export class ChatProblem extends CallProblem {}
export type ChatKind = "slack" | "teams";

export const chatOf = (kind: ChatKind, team: string, settings: Settings, key: string): Chat =>
  kind === "slack"
    ? slack(settings, key, listOf(connectionOf(team, "events"), "from").includes("slack"))
    : teams(settings, key, listOf(connectionOf(team, "events"), "from").includes("teams"));

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const isTheirs = (settings: Settings, who: string): boolean => listOf(settings, "people").some((one) => one.toLowerCase() === who.toLowerCase());

interface Asked {
  seen: string;
  thread: string;
  // The last thing under it that was dealt with.
  last: string;
  post: Post;
  // Someone who isn't one of the operator's people was told so.
  told?: true;
}
interface State {
  asked: Record<string, Asked>;
  // Those that wait no more, by thread, until their post says so.
  over?: Record<string, Post>;
  failed?: Failures;
}
const stateFile = (team: string, kind: ChatKind): string => join(workOf(team, kind), "state.json");
const MOST = 10;

// What waits on the operator that chat can carry: questions, and proposals on a team where they decide each one.
const isProposal = (t: Task, decides: boolean): boolean =>
  decides && t.status === "proposed" && t.kind !== "journey" && t.kind !== "design" && t.kind !== "direction";
// Only the site takes these, with a code (a commit to allow, a secret), or has verdicts of its own (a direction).
const onSite = (t: Task): boolean => Boolean(t.ask?.allow || t.ask?.secret) || t.kind === "direction";
// Nor can an answer in a chat carry whose it is, so where the team's organisation says who answers it, or asks for two, it's
// theirs on the site: why, or null. Two are for a yes that has the work built; the rest takes one.
const keptFor = (organisation: Organisation | null, t: Task, proposal: boolean): string | null =>
  rightRefusal(organisation, "proposals", null, nowIso(), { one: !proposal && !t.ask?.builds });
export const codeOf = (t: Task): string => `${t.id}-${seenOf(t).slice(0, 6)}`;

// What a post shows of one, whole: the most any chat here shows of each piece.
const LIMITS = { head: 580, part: 2500, options: 2900 };
const wordsOf = (t: Task, proposal: boolean): { head: string; parts: string[]; options: { option: string; text: string }[] } => {
  const { ask } = t;
  // The team's words, as the site shows them where it put no question of its own.
  const reason = ask?.reason ?? t.notes.findLast((n) => n.kind !== "answer")?.text ?? t.body;
  const short = ask?.headline ?? (reason.length <= 300 ? reason : "");
  const parts = proposal ? [t.body] : [short === reason ? "" : reason, ask?.recommendation ? `The team recommends: ${ask.recommendation}` : ""];
  return {
    head: proposal ? `To approve: #${t.id} ${t.title}` : `#${t.id} ${t.title}: ${short || "a question"}`,
    parts: parts.map((part) => part.trim()).filter(Boolean),
    options: proposal ? [] : optionsOf(t),
  };
};
// Nobody answers what they couldn't read to its end.
function shownWhole(t: Task, proposal: boolean): boolean {
  const { head, parts, options } = wordsOf(t, proposal);
  const listed = options.reduce((sum, one) => sum + one.text.length + 5, 0);
  return head.length <= LIMITS.head && parts.every((part) => part.length <= LIMITS.part) && listed <= LIMITS.options;
}
const whereWhole = (t: Task, site: boolean): string =>
  `read it whole and answer it ${site ? "on the site" : `on the team's machine: a6g task show ${t.id}`}`;

// `kept`: why it's only answered on the site, from keptFor.
export function postOf(t: Task, chat: Pick<Chat, "how" | "title">, link: string | null, proposal: boolean, kept: string | null = null): Post {
  const { head, parts, options } = wordsOf(t, proposal);
  const whole = shownWhole(t, proposal);
  return {
    head: clip(head, LIMITS.head),
    parts: parts.map((part) => clip(part, LIMITS.part)),
    options: options.map((one) => ({ ...one, text: clip(one.text, Math.floor(LIMITS.options / options.length) - 5) })),
    how: onSite(t)
      ? `This one is answered on the site${t.kind === "direction" ? "" : ", with your authenticator's code"}, not here.`
      : kept
        ? `This one is answered on the site, not here: ${kept}.`
        : !whole
          ? `It's too long to show here to its end, so it isn't answered here: ${whereWhole(t, link !== null)}.`
          : proposal
            ? `${chat.how(codeOf(t), false)} Say approve, or reject and why.`
            : chat.how(codeOf(t), options.length > 0),
    link,
    about: onSite(t) || kept || !whole ? null : `${t.id}-${seenOf(t)}`,
    buttons: proposal ? [{ option: "approve", text: "Approve" }] : options.map((one) => ({ option: one.option, text: `(${one.option}) ${one.text}` })),
  };
}

// A person's words on a proposal. Only the bare word approves it: "yes, but not the export" asks for something else. What
// follows "reject" is why. Null: neither, for them to say again.
export function readVerdict(words: string): { verdict: "approve" | "reject"; why: string } | null {
  const text = words.trim();
  if (/^(?:approved?|yes)\s*[.!]*$/i.test(text)) return { verdict: "approve", why: "" };
  const no = /^reject(?:ed)?(?![\w?])[\s,.:;!–—-]*([\s\S]*)$/i.exec(text);
  return no ? { verdict: "reject", why: (no[1] ?? "").trim() } : null;
}

// A person's words as an answer: a letter alone, a letter and more, the recommendation, or their own words. Only a letter
// alone builds or drops the task it's about; with more after it, it's the planner's to read (lib/tasks/answer.ts).
export function readAnswer(words: string, options: { option: string }[]): { option?: string; text: string } {
  const text = words.trim();
  const letters = options.map((one) => one.option).join("");
  const lettered = letters ? new RegExp(`^\\(?([${letters}])\\)?(?:[.):,\\s]+([\\s\\S]*))?$`, "i").exec(text) : null;
  // "a cheaper one would do" is words: a letter starts an answer only with a mark after it, or alone.
  if (lettered && (!lettered[2] || /^\(?[a-z][).:,]/i.test(text))) {
    return { option: (lettered[1] ?? "").toLowerCase(), text: (lettered[2] ?? "").trim() };
  }
  if (/^(?:recommended|(?:go with|take) (?:it|your recommendation|the recommendation))[.!]?$/i.test(text)) return { option: "recommended", text: "" };
  return { text };
}

// Takes one answer; what to say back, in the thread it came from.
async function take(run: Run, asked: { task: string; seen: string }, words: string, at: number, option?: string): Promise<string> {
  const t = await run.store.tasks.get(asked.task);
  const team = loadTeam(run.home, { strict: false });
  if (!t) return `There's no #${asked.task} any more.`;
  const proposal = isProposal(t, team.approval.mode === "operator");
  if (onSite(t)) return `#${t.id} is answered on the site, not here.`;
  const kept = keptFor(await run.store.organisation(), t, proposal);
  if (kept) return `#${t.id} is answered on the site, not here: ${kept}.`;
  if (!shownWhole(t, proposal)) return `#${t.id} is too long to show here to its end: ${whereWhole(t, Boolean(readAppLink()))}.`;
  if ((waitsOnOperator(t) || proposal) && !seenOf(t).startsWith(asked.seen))
    return `The team changed #${t.id} since that was posted. It's posted again as it stands: read it, then answer there.`;
  try {
    if (proposal) {
      const read = option === "approve" ? { verdict: "approve" as const, why: "" } : readVerdict(words);
      if (!read) return "That could be read either way, so nothing is decided. Say only approve, or reject and why.";
      if (read.verdict === "reject" && !read.why) return "Say why too: reject, and the reason. The team plans by it.";
      const done = await decide(run.store, t.id, read.verdict, { who: OPERATOR, approval: team.approval, text: read.why });
      return `#${done.id} is ${done.status}.`;
    }
    const answer = option ? { option, text: words } : readAnswer(words, optionsOf(t));
    const answered = await answerSeen(run.store, { id: t.id, seen: seenOf(t), ...answer, since: at });
    const text = answered.notes.at(-1)?.text ?? "";
    return `Your answer to #${t.id}: “${clip(plain(text), 300)}”. ${answered.status === t.status ? "The team has it." : `It's ${answered.status} now.`}`;
  } catch (error) {
    if (error instanceof Refused) return `${error.message[0]?.toUpperCase()}${error.message.slice(1)}.`;
    throw error;
  }
}

// Said there if it can be. What it answers is done already, so a reply that can't go never has it done again.
async function reply(run: Run, kind: ChatKind, say: () => Promise<void>): Promise<void> {
  try {
    await say();
  } catch (error) {
    run.log(`${kind}: a reply didn't go: ${(error as Error).message.split("\n")[0]}`);
  }
}

export async function runChat(run: Run, kind: ChatKind, settings: Settings): Promise<void> {
  const key = readKeyOf(run.team, kind);
  if (!key) throw new ChatProblem("its key isn't in the machine's secret store any more: connect it again");
  const chat = chatOf(kind, run.team, settings, key);
  const file = stateFile(run.team, kind);
  const state = readJson<State>(file, { asked: {} });
  const site = readAppLink()?.url;
  const decides = loadTeam(run.home, { strict: false }).approval.mode === "operator";
  const keep = (): void => writeJson(file, state);
  const things = apart((state.failed ??= {}), run.now, { say: (text) => run.log(`${kind}: ${text}`), keep });

  // What was said under each since the last look.
  for (const [id, asked] of Object.entries(state.asked)) {
    const { replies } = chat;
    if (!replies || !asked.thread) continue;
    await things.each(`under ${id} ${asked.thread}`, `the answers to #${id}`, async () => {
      for (const one of await replies(asked.thread, asked.last)) {
        let back: string | null;
        if (isTheirs(settings, one.who)) {
          back = await take(run, { task: id, seen: asked.seen }, one.text, one.at);
          run.log(`${kind}: an answer to #${id} from one of the operator's people`);
          run.fresh();
        } else {
          back = asked.told ? null : "Only the people this team is connected to answer here.";
          asked.told = true;
        }
        asked.last = one.id;
        keep();
        if (back) await reply(run, kind, () => chat.say(asked.thread, back));
      }
    });
  }

  const waiting = new Map(
    (await run.tasks())
      .filter((t) => (waitsOnOperator(t) && !answersOn(t).length) || isProposal(t, decides))
      .sort((a, b) => waitingSince(a).localeCompare(waitingSince(b)))
      .map((t) => [t.id, t])
  );
  const organisation = waiting.size ? await run.store.organisation() : null;
  const post = (t: Task): Post =>
    postOf(t, chat, site ? `${site}/t/${run.team}/tasks/${t.id}` : null, isProposal(t, decides), keptFor(organisation, t, isProposal(t, decides)));
  // Answered or decided, there or elsewhere; or asked again in other words; or whether it's answered there has changed.
  const over = (state.over ??= {});
  for (const [id, asked] of Object.entries(state.asked)) {
    const now = waiting.get(id);
    if (now && seenOf(now) === asked.seen && Boolean(post(now).about) === Boolean(asked.post.about)) continue;
    if (chat.settle && asked.thread) over[asked.thread] = asked.post;
    delete state.asked[id];
    keep();
  }
  for (const [thread, was] of Object.entries(over)) {
    const id = `over ${thread}`;
    if (!(await things.each(id, `showing that “${clip(was.head, 60)}” waits no more`, async () => await chat.settle?.(thread, was)))) {
      if (!state.failed[id]?.aside) continue;
    }
    delete over[thread];
    keep();
  }
  let posted = 0;
  for (const t of waiting.values()) {
    if (state.asked[t.id] || posted >= MOST) continue;
    const seen = seenOf(t);
    const went = await things.each(`post ${t.id} ${seen}`, `posting #${t.id}`, async () => {
      const words = post(t);
      const thread = await chat.post(words);
      state.asked[t.id] = { seen, thread, last: thread, post: words };
      keep();
    });
    if (went) posted++;
  }
  things.end();
}

// An event the listener took from the chat, its signature checked (intake.ts): a button pressed, or a message to the
// team's name there.
export async function takeChat(run: Run, kind: ChatKind, body: string): Promise<void> {
  const settings = run.connections[kind];
  const key = settings ? readKeyOf(run.team, kind) : null;
  if (!settings || !key) return run.log(`${kind}: an event came from it, and it isn't connected: a6g connect ${kind} --team ${run.team}`);
  const said = kind === "slack" ? pressed(body) : wrote(body);
  if (!said) return;
  const chat = chatOf(kind, run.team, settings, key);
  if (!isTheirs(settings, said.who)) return run.log(`${kind}: passed over an answer from someone who isn't one of the operator's people`);
  if (!said.code) return await reply(run, kind, () => chat.say(said.thread, "Start with the code beside the question, as in 12-3f9a01 b."));
  const [task = "", code = ""] = said.code.split("-");
  // A code typed by hand is only the start of the fingerprint, which a changed question could be made to share: it stands
  // for the question as it was last posted, whole.
  const posted = readJson<State>(stateFile(run.team, kind), { asked: {} }).asked[task]?.seen;
  const seen = posted?.startsWith(code) ? posted : "gone";
  const back = await take(run, { task, seen }, said.text, said.at, said.option);
  run.log(`${kind}: an answer to #${task} from one of the operator's people`);
  run.fresh();
  await reply(run, kind, () => chat.say(said.thread, back));
}

interface Event {
  who: string;
  code: string | null;
  option?: string;
  text: string;
  thread: string;
  at: number;
}
// Slack's block_actions, sent as a form.
function pressed(body: string): Event | null {
  try {
    const event = JSON.parse(new URLSearchParams(body).get("payload") ?? "") as {
      type?: string;
      user?: { id?: string };
      actions?: { value?: string; action_ts?: string }[];
      message?: { ts?: string };
    };
    const [, code, option] = /^(\d+-[0-9a-f]{16}) (\w+)$/.exec(event.actions?.[0]?.value ?? "") ?? [];
    if (event.type !== "block_actions" || !event.user?.id || !code || !option) return null;
    return { who: event.user.id, code, option, text: "", thread: event.message?.ts ?? "", at: Number(event.actions?.[0]?.action_ts ?? 0) * 1000 };
  } catch {
    return null;
  }
}
// A message to Teams' outgoing webhook: "<at>a6g</at> 12-3f9a01 b", in Teams' HTML.
function wrote(body: string): Event | null {
  try {
    const event = JSON.parse(body) as { text?: string; timestamp?: string; from?: { aadObjectId?: string } };
    const text = (event.text ?? "")
      .replace(/<at>[^<]*<\/at>/g, " ")
      .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .trim();
    if (!event.from?.aadObjectId || !text) return null;
    const [, code = null, words = text] = /^#?(\d+-[0-9a-f]{6})\b[\s:,.]*([\s\S]*)$/i.exec(text) ?? [];
    return { who: event.from.aadObjectId, code: code?.toLowerCase() ?? null, text: words, thread: "", at: Date.parse(event.timestamp ?? "") || 0 };
  } catch {
    return null;
  }
}

// The planner's reports, through the same chats: channels of this team's own beside the operator's (lib/channels.ts).
export function chatChannels(team: string): Channel[] {
  return (["slack", "teams"] as const).flatMap((kind) => {
    const settings = connectionOf(team, kind);
    const key = settings ? readKeyOf(team, kind) : null;
    if (!settings || !key) return [];
    const chat = chatOf(kind, team, settings, key);
    return [{ name: kind, to: chat.title, connectedAt: settings.connectedAt, send: (subject: string, text: string) => chat.report(subject, text) }];
  });
}
