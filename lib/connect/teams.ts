// Microsoft Teams, for a team's questions, approvals and reports (./chat.ts): cards into one channel through the address of
// a Workflows webhook made there, which is itself the key. That way goes only in, so answers come back by an outgoing
// webhook of the operator's (a6g connect events --from teams): they write to its name, starting with the question's code.
//
// Cards: https://adaptivecards.microsoft.com, webhooks: https://learn.microsoft.com/microsoftteams/platform/webhooks-and-connectors
import { type Settings, settingOf } from "./connections.ts";
import { type Chat, ChatProblem, type Post } from "./chat.ts";
import { call, saidBy } from "./http.ts";
import { whoseOf } from "./problem.ts";

// Teams takes a message of up to 28 KB.
const MOST_BYTES = 26_000;

export function teams(settings: Settings, address: string, answers: boolean): Chat {
  const name = settingOf(settings, "bot") ?? "a6g";
  const send = async (body: unknown[], actions: unknown[] = []): Promise<void> => {
    const card = {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            type: "AdaptiveCard",
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            version: "1.4",
            body,
            ...(actions.length ? { actions } : {}),
          },
        },
      ],
    };
    const text = JSON.stringify(card);
    if (Buffer.byteLength(text) > MOST_BYTES) throw new ChatProblem("it's more than Teams takes in one message", "item");
    const answer = await call(address, { method: "POST", headers: { "Content-Type": "application/json" }, body: text });
    // One address takes them all: one that's gone is gone for the rest too.
    if (!answer.ok)
      throw new ChatProblem(saidBy(answer), [400, 413].includes(answer.status) ? "item" : whoseOf(answer) === "item" ? "service" : whoseOf(answer));
  };
  // Runs of text show words as they are: a TextBlock would make links and headings of them.
  const words = (text: string, more: Record<string, unknown> = {}) => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text, ...more }] });
  const bodyOf = (post: Post) => [
    words(post.head, { weight: "Bolder" }),
    ...post.parts.map((part) => words(part)),
    ...post.options.map((one) => words(`(${one.option}) ${one.text}`)),
    words(post.how, { isSubtle: true }),
  ];

  return {
    title: "Microsoft Teams",
    how: (code, options) =>
      answers
        ? `Answer with: @${name} ${code} ${options ? "and a letter, “recommended”, or your own words." : "and your own words."}`
        : "Answer it on the site, or with a6g task answer.",
    post: async (post) => {
      await send(bodyOf(post), post.link ? [{ type: "Action.OpenUrl", title: "Open it on the site", url: post.link }] : []);
      return "";
    },
    say: async (_thread, text) => await send([words(text)]),
    report: async (subject, markdown) => {
      try {
        const lines = markdown.length > 18_000 ? `${markdown.slice(0, 18_000)}…` : markdown;
        await send([words(subject, { weight: "Bolder" }), { type: "TextBlock", text: lines, wrap: true }]);
        return null;
      } catch (error) {
        return (error as Error).message;
      }
    },
  };
}
