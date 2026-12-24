// Slack and Microsoft Teams as the factory calls them (lib/connect/slack.ts, teams.ts), kept in memory. Neither is the
// real service.
import "./helpers.ts";
import { type Call, fakeService, type Service } from "./connected.ts";

export interface Posted {
  ts: string;
  thread: string | null;
  user: string;
  bot: boolean;
  text: string;
  blocks: any[];
}
export interface FakeSlack extends Service {
  posts: Posted[];
  scopes: string[];
  // What Slack says is wrong with a call, by its method and form; a number is a status of its server's.
  wrong: (method: string, body: Record<string, string>) => string | number | null;
  // A person writes under a post.
  write(user: string, thread: string, text: string): void;
  // Every word of a post, as people see it.
  shown(post: Posted | undefined): string;
}
export const SLACK_TOKEN = "xoxb-0123456789-test";
export async function fakeSlack(): Promise<FakeSlack> {
  const posts: Posted[] = [];
  let clock = Date.now() / 1000;
  const next = (): string => (clock = Math.max(clock + 0.001, Date.now() / 1000)).toFixed(6);
  const service = await fakeService((call) => {
    const body = Object.fromEntries(new URLSearchParams(call.body));
    const no = (error: string, more = {}) => ({ body: { ok: false, error, ...more } });
    if (call.headers.authorization !== `Bearer ${SLACK_TOKEN}`) return no("invalid_auth");
    if (body["channel"] !== "C0SHOP") return no("channel_not_found");
    const method = call.path.replace("/api/", "");
    const wrong = fake.wrong(method, body);
    if (typeof wrong === "number") return { status: wrong };
    if (wrong) return no(wrong);
    const wants = method === "conversations.replies" ? "channels:history" : "chat:write";
    if (!fake.scopes.includes(wants)) return no("missing_scope", { needed: wants });
    if (method === "chat.postMessage") {
      const post = {
        ts: next(),
        thread: body["thread_ts"] ?? null,
        user: "UBOT",
        bot: true,
        text: body["text"] ?? "",
        blocks: JSON.parse(body["blocks"] ?? "[]"),
      };
      posts.push(post);
      return { body: { ok: true, ts: post.ts, channel: "C0SHOP" } };
    }
    if (method === "chat.update") {
      const post = posts.find((one) => one.ts === body["ts"]);
      if (!post) return no("message_not_found");
      Object.assign(post, { text: body["text"], blocks: JSON.parse(body["blocks"] ?? "[]") });
      return { body: { ok: true, ts: post.ts } };
    }
    const thread = posts.filter((one) => one.ts === body["ts"] || (one.thread === body["ts"] && Number(one.ts) > Number(body["oldest"] ?? 0)));
    // A page holds two, so the next is asked for.
    const at = Number(body["cursor"] ?? 0);
    const messages = thread.slice(at, at + 2).map((one) => ({ ts: one.ts, user: one.user, text: one.text, ...(one.bot ? { bot_id: "B1" } : {}) }));
    return { body: { ok: true, messages, response_metadata: { next_cursor: at + 2 < thread.length ? String(at + 2) : "" } } };
  });
  const fake: FakeSlack = {
    ...service,
    posts,
    scopes: ["chat:write", "channels:history"],
    wrong: () => null,
    write: (user, thread, text) => void posts.push({ ts: next(), thread, user, bot: false, text, blocks: [] }),
    shown: (post) => JSON.stringify(post?.blocks ?? []) + (post?.text ?? ""),
  };
  return fake;
}

export interface FakeTeams extends Service {
  cards: string[];
}
export async function fakeTeams(): Promise<FakeTeams> {
  const cards: string[] = [];
  const service = await fakeService((call: Call) => {
    if (!call.path.startsWith("/workflows/secret")) return { status: 404, body: { error: { message: "No such workflow" } } };
    const body = JSON.parse(call.body);
    const card = body.attachments?.[0]?.content;
    if (body.type !== "message" || card?.type !== "AdaptiveCard" || body.attachments[0].contentType !== "application/vnd.microsoft.card.adaptive")
      return { status: 400, body: { error: { message: "Bad card" } } };
    cards.push(card.body.map((block: any) => block.text ?? block.inlines.map((run: any) => run.text).join("")).join("\n"));
    return { status: 202 };
  });
  return { ...service, cards };
}
