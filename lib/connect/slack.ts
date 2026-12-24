// Slack, for a team's questions, approvals and reports (./chat.ts): one channel, through the bot of a Slack app of the
// operator's own (a6g connect slack), with the scopes chat:write and channels:history (groups:history for a private
// channel). Answers are read from each question's thread. Buttons come with them once the app's interactivity points at
// this machine's listener (a6g connect events --from slack); without that there are none, since nothing would hear them.
//
// Web API: https://docs.slack.dev/reference/methods
import { type Settings, settingOf } from "./connections.ts";
import { type Chat, ChatProblem, type Post, type Said } from "./chat.ts";
import { call, json, retryAfter, saidBy } from "./http.ts";
import { whoseOf } from "./problem.ts";

// Only the tests answer in its place, on this machine.
const API = (): string => {
  const other = process.env.A6G_SLACK_URL;
  return other && /^http:\/\/127\.0\.0\.1:\d+$/.test(other) ? other : "https://slack.com";
};
// Slack reads &, < and > as its own marks: <!channel> would call everyone, and <url|words> hide where a link goes.
export const escaped = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const unescaped = (text: string): string =>
  text.replace(/<((?:https?|mailto):[^|>]+)(?:\|[^>]*)?>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"); // prettier-ignore
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// A section holds 3,000 characters, and an escaped one is up to five.
const HEAD = 590;

const WRONG: Record<string, string> = {
  invalid_auth: "Slack refused the bot's token",
  token_revoked: "the bot's token was taken back",
  account_inactive: "the bot was removed from the workspace",
  channel_not_found: "the bot can't see that channel: invite it there (/invite), and give the channel's id, as in C0123ABCD",
  not_in_channel: "the bot isn't in that channel: invite it there (/invite)",
  is_archived: "that channel is archived",
};
// Slack's word for something wrong with the one message, and with who we are; any other could be either.
const ITEM =
  /^(?:thread_not_found|message_not_found|cannot_reply_to_message|msg_too_long|msg_blocks_too_long|no_text|invalid_blocks\w*|invalid_ts\w*|markdown_text_\w+)$/;
const OURS =
  /^(?:missing_scope|ratelimited|not_authed|token_expired|not_allowed_token_type|no_permission|access_denied|accesslimited|ekm_access_denied|team_access_not_granted|org_login_required|restricted_action\w*)$/;

export function slack(settings: Settings, token: string, buttons: boolean): Chat {
  const channel = settingOf(settings, "channel") ?? "";
  const ask = async <T>(method: string, body: Record<string, unknown>): Promise<T> => {
    // Read methods take a form; every method here does.
    const form = new URLSearchParams(Object.entries(body).map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)]));
    const answer = await call(`${API()}/api/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8", Authorization: `Bearer ${token}` },
      body: form.toString(),
    });
    if (answer.status === 429) throw new ChatProblem(`Slack asks us to wait ${Math.ceil((retryAfter(answer) ?? 60_000) / 1000)} s`, "service");
    const said = json<T & { ok: boolean; error?: string; needed?: string }>(answer);
    if (!answer.ok || !said) throw new ChatProblem(saidBy(answer) || "Slack's answer didn't read", answer.ok ? "either" : whoseOf(answer));
    if (!said.ok) {
      const wrong = said.error ?? "it failed";
      throw new ChatProblem(
        wrong === "missing_scope" ? `the bot lacks the scope ${said.needed ?? "it needs"}` : (WRONG[wrong] ?? `Slack: ${wrong}`),
        ITEM.test(wrong) ? "item" : OURS.test(wrong) || WRONG[wrong] ? "service" : "either"
      );
    }
    return said;
  };
  const words = (text: string) => ({ type: "section", text: { type: "plain_text", text: clip(text, 3000), emoji: false } });
  const blocksOf = (post: Post, over = false) => [
    { type: "section", text: { type: "mrkdwn", text: `*${escaped(clip(post.head, HEAD).replace(/[*\n]/g, " "))}*` } },
    ...(over ? [] : post.parts.map(words)),
    ...(over || !post.options.length ? [] : [words(post.options.map((one) => `(${one.option}) ${one.text}`).join("\n"))]),
    ...(over || !buttons || !post.about || !post.buttons.length
      ? []
      : [
          {
            type: "actions",
            elements: post.buttons.map((one) => ({
              type: "button",
              text: { type: "plain_text", text: clip(one.text, 75), emoji: false },
              action_id: `answer-${one.option}`,
              value: `${post.about} ${one.option}`,
            })),
          },
        ]),
    {
      type: "context",
      elements: [
        { type: "mrkdwn", text: `${over ? "This waits on you no more." : escaped(post.how)}${post.link ? ` <${post.link}|Open it on the site>` : ""}` },
      ],
    },
  ];

  return {
    title: "Slack",
    how: (_code, options) => `Answer in this thread${options ? ": a letter, “recommended”, or your own words." : ", in your own words."}`,
    post: async (post) => (await ask<{ ts: string }>("chat.postMessage", { channel, text: escaped(clip(post.head, 3000)), blocks: blocksOf(post) })).ts,
    say: async (thread, text) => {
      await ask("chat.postMessage", { channel, text: escaped(clip(text, 3000)), ...(thread ? { thread_ts: thread } : {}) });
    },
    replies: async (thread, since) => {
      const out: Said[] = [];
      let cursor = "";
      for (let page = 0; page < 10; page++) {
        const found = await ask<{
          messages?: { ts: string; user?: string; text?: string; bot_id?: string; subtype?: string }[];
          response_metadata?: { next_cursor?: string };
        }>("conversations.replies", { channel, ts: thread, oldest: since, limit: "100", ...(cursor ? { cursor } : {}) });
        for (const one of found.messages ?? [])
          if (Number(one.ts) > Number(since) && one.ts !== thread && one.user && !one.bot_id && !one.subtype && one.text?.trim())
            out.push({ id: one.ts, who: one.user, text: unescaped(one.text), at: Number(one.ts) * 1000 });
        cursor = found.response_metadata?.next_cursor ?? "";
        if (!cursor) break;
      }
      return out.sort((a, b) => a.at - b.at);
    },
    settle: async (thread, post) => {
      try {
        await ask("chat.update", { channel, ts: thread, text: escaped(clip(post.head, 3000)), blocks: blocksOf(post, true) });
      } catch (error) {
        // A post someone deleted, or one the workspace no longer lets us change, has nothing left to settle.
        if (!/message_not_found|edit_window_closed|cant_update/.test((error as Error).message)) throw error;
      }
    },
    report: async (subject, markdown) => {
      try {
        // The planner's own Markdown. Slack's marks for calling people stay words.
        const text = clip(markdown.replace(/<(?=[!@#])/g, "<\u200b"), 11_000);
        await ask("chat.postMessage", {
          channel,
          text: escaped(clip(subject, 3000)),
          blocks: [
            { type: "section", text: { type: "mrkdwn", text: `*${escaped(clip(subject, HEAD).replace(/[*\n]/g, " "))}*` } },
            { type: "markdown", text },
          ],
        });
        return null;
      } catch (error) {
        return (error as Error).message;
      }
    },
  };
}
