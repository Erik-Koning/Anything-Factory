// A team in Slack and Teams (lib/connect/chat.ts): what waits on the operator goes there, and only their answers, to the
// question as it stands, come back. Against stand-ins for both (test/fake-chat.ts).
import { a6g, fakeKeychain, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { sendOutbox } from "../lib/commands/watchdog.ts";
import type { RawTeam } from "../lib/config.ts";
import { seenOf } from "../lib/connect/api.ts";
import { chatChannels, readAnswer, readVerdict } from "../lib/connect/chat.ts";
import { workOf } from "../lib/connect/connections.ts";
import { keep, receive } from "../lib/connect/intake.ts";
import { type Ask, newTask, nowIso, type Task } from "../lib/tasks/model.ts";
import { newOrganisation, type RightRule } from "../lib/tasks/organisation.ts";
import { update } from "../lib/tasks/store.ts";
import { type Connected, connectedTeam } from "./connected.ts";
import { type FakeSlack, fakeSlack, type FakeTeams, fakeTeams, SLACK_TOKEN } from "./fake-chat.ts";

fakeKeychain();
process.env.A6G_NO_LISTEN = "1";
const ANA = "U0ANAANA";
const ENTRA = "11111111-2222-3333-4444-555555555555";

const ask = (fields: Partial<Ask> = {}): Ask => ({
  reason: "Both fit the plan.",
  recommendation: "(b) Weekly, since nobody reads a daily one.",
  by: "planner",
  at: nowIso(),
  headline: "How often should the report go out?",
  options: ["Daily", "Weekly"],
  ...fields,
});
const question = async (team: Connected, title: string, fields: Partial<Ask> = {}): Promise<Task> => {
  const task = await team.store.tasks.create(newTask({ team: team.team, title, kind: "feature", status: "question", by: "planner" }));
  return update(team.store.tasks, task.id, (t) => ({ ...t, ask: ask(fields), score: { reach: 3, impact: 3, confidence: 3, size: "S" } as never }));
};
const answers = async (team: Connected, id: string): Promise<string[]> =>
  ((await team.store.tasks.get(id))?.notes ?? []).filter((n) => n.kind === "answer").map((n) => `${n.by}: ${n.text}`);
const connectSlack = async (team: Connected): Promise<{ code: number | null; out: string }> =>
  a6g(["connect", "slack", "--team", team.team, "--channel", "C0SHOP", "--people", ANA], { input: SLACK_TOKEN });

describe("Slack", () => {
  let slack: FakeSlack;
  let team: Connected;
  const look = async (): Promise<void> => {
    const said = await team.look();
    assert.deepEqual(Object.values(said).filter(Boolean), []);
  };
  const open = async (raw: RawTeam = {}): Promise<Connected> => {
    team = await connectedTeam({ name: `chat-${++teams}`, title: "Shop", ...raw });
    const said = await connectSlack(team);
    assert.equal(said.code, 0, said.out);
    slack.posts.length = 0;
    return team;
  };
  let teams = 0;
  const proposal = async (title: string, body = "One page."): Promise<Task> => {
    const t = await team.store.tasks.create(newTask({ team: team.team, title, kind: "feature", status: "proposed", by: "planner", body }));
    return update(team.store.tasks, t.id, (x) => ({ ...x, score: { reach: 3, impact: 3, confidence: 3, size: "S" } as never }));
  };
  const said = (): string[] => slack.posts.filter((p) => p.bot && p.thread).map((p) => p.text);
  const logged = (words: RegExp): number => readFileSync(join(team.entry.run, "watchdog.log"), "utf8").split("\n").filter((line) => words.test(line)).length; // prettier-ignore
  // A press of a button, signed as Slack signs it, and kept for the team's next look.
  const SIGNING = "slack-signing-secret";
  const press = (value: string, { user = ANA, key = SIGNING, thread = "" } = {}) => {
    const payload = { type: "block_actions", user: { id: user }, actions: [{ value, action_ts: String(Date.now() / 1000) }], message: { ts: thread } };
    const body = Buffer.from(new URLSearchParams({ payload: JSON.stringify(payload) }).toString());
    const at = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac("sha256", key).update(`v0:${at}:`).update(body).digest("hex")}`;
    const headers = { "x-slack-request-timestamp": at, "x-slack-signature": signature };
    const got = receive(team.team, "slack", headers, body);
    if ("taken" in got) keep(team.team, got.taken);
    return { got, again: () => receive(team.team, "slack", headers, body) };
  };
  const listening = async (): Promise<void> => {
    const events = await a6g(["connect", "events", "--team", team.team, "--from", "slack"], { input: SIGNING });
    assert.equal(events.code, 0, events.out);
    Object.assign(team, await reread(team));
  };
  const buttonsOf = (post = slack.posts.at(-1)) =>
    (post?.blocks.find((b) => b.type === "actions")?.elements ?? []) as { value: string; text: { text: string } }[];
  before(async () => {
    slack = await fakeSlack();
    process.env.A6G_SLACK_URL = slack.url;
  });
  after(() => slack.close());

  test("a question goes to the channel once, and an answer in its thread is the operator's", async () => {
    await open();
    const task = await question(team, "Report <!channel> <https://evil.example|click>", { builds: "b" });
    await look();
    await look();
    assert.equal(slack.posts.length, 1);
    const [post] = slack.posts;
    // Words that would call everyone, or hide where a link goes, are only words.
    assert.doesNotMatch(slack.shown(post), /<!channel>|<https:\/\/evil/);
    assert.match(
      slack.shown(post),
      /How often should the report go out\?.*\(a\) Daily\\n\(b\) Weekly.*Answer in this thread: a letter, “recommended”, or your own words\./
    );
    assert.equal(
      post?.blocks.some((b) => b.type === "actions"),
      false,
      "no button nobody would hear"
    );

    slack.write("U0STRANGER", post?.ts ?? "", "a");
    slack.write("U0STRANGER", post?.ts ?? "", "I said a");
    await look();
    assert.deepEqual(await answers(team, task.id), []);
    assert.deepEqual(
      slack.posts.filter((p) => p.bot && p.thread).map((p) => p.text),
      ["Only the people this team is connected to answer here."]
    );

    slack.write(ANA, post?.ts ?? "", "b");
    await look();
    await look();
    assert.deepEqual(await answers(team, task.id), ["operator: (b) Weekly."]);
    assert.equal((await team.store.tasks.get(task.id))?.status, "approved", "the option that builds it approves it, as on the site");
    assert.equal(slack.posts.at(-1)?.text, `Your answer to #${task.id}: “(b) Weekly.”. It's approved now.`);
    assert.match(slack.shown(post), /This waits on you no more/);
    assert.equal(slack.posts.length, 6);
    assert.doesNotMatch(readFileSync(join(team.entry.run, "watchdog.log"), "utf8"), /U0ANA|U0STR/);
  });

  test("an answer to a question the team changed since isn't taken; it's posted again as it stands", async () => {
    await open();
    const task = await question(team, "Colour");
    await look();
    const [first] = slack.posts;
    await update(team.store.tasks, task.id, (t) => ({ ...t, ask: ask({ options: ["Delete it all", "Weekly"] }) }));
    slack.write(ANA, first?.ts ?? "", "a");
    await look();
    assert.deepEqual(await answers(team, task.id), []);
    assert.match(slack.posts.find((p) => p.bot && p.thread)?.text ?? "", /^The team changed #1 since that was posted/);
    const again = slack.posts.at(-1);
    assert.match(slack.shown(again), /\(a\) Delete it all/);
    // In their own words, and still a question: the planner's to act on.
    slack.write(ANA, again?.ts ?? "", "Monthly &amp; short");
    await look();
    assert.deepEqual(await answers(team, task.id), ["operator: Monthly & short"]);
    assert.equal((await team.store.tasks.get(task.id))?.status, "question");
  });

  test("what the site asks a code for can't be answered there", async () => {
    await open();
    const commit = await question(team, "Allow a commit", { allow: { branch: "a6g/b1-x", sha: "a".repeat(40) } });
    const secret = await question(team, "Set a key", { secret: "sst secret set StripeKey" });
    await look();
    assert.equal(slack.posts.length, 2);
    for (const post of [...slack.posts]) {
      assert.match(slack.shown(post), /answered on the site, with your authenticator's code, not here/);
      slack.write(ANA, post.ts, "a");
    }
    await look();
    assert.deepEqual([...(await answers(team, commit.id)), ...(await answers(team, secret.id))], []);
    assert.deepEqual(slack.posts.filter((p) => p.bot && p.thread).map((p) => p.text), ["#1 is answered on the site, not here.", "#2 is answered on the site, not here."]); // prettier-ignore
  });

  test("what the team's organisation gives to named people, or asks two for, is posted for the site, and answered only there", async () => {
    await open({ approval: { mode: "operator" } });
    await listening();
    let rule = null as RightRule | null;
    team.store.organisation = async () => ({ ...newOrganisation("acme", "Acme"), teams: [team.team], rights: rule ? { proposals: rule } : {} });
    const [print, when, builds] = [await proposal("Print"), await question(team, "When"), await question(team, "How often", { builds: "b" })];
    const posted = (t: Task) => slack.posts.filter((p) => !p.thread && slack.shown(p).includes(`#${t.id} `));
    await look();
    for (const t of [print, when, builds]) assert.ok(buttonsOf(posted(t)[0]).length, "nothing is asked of anyone yet");

    // Two for a yes: a question whose answer builds nothing is still theirs to answer there.
    rule = { people: [], groups: [], anyone: true, two: true, since: "" };
    await look();
    for (const t of [print, builds]) {
      assert.equal(posted(t).length, 2, "posted again as it's answered now");
      assert.match(slack.shown(posted(t)[1]), /answered on the site, not here: Acme asks for two people for approving proposals/);
      assert.deepEqual(buttonsOf(posted(t)[1]), []);
      slack.write(ANA, posted(t)[1]?.ts ?? "", t === print ? "approve" : "b");
    }
    slack.write(ANA, posted(when)[0]?.ts ?? "", "a");
    await look();
    assert.deepEqual(await answers(team, when.id), ["operator: (a) Daily."]);
    assert.equal((await team.store.tasks.get(print.id))?.status, "proposed");
    assert.deepEqual(await answers(team, builds.id), []);
    assert.equal(said().filter((text) => /is answered on the site, not here: Acme asks for two people/.test(text)).length, 2, said().join("\n"));

    // Named: every answer is theirs.
    rule = { people: ["p1"], groups: [], two: false, since: "" };
    const next = await question(team, "Next");
    await look();
    assert.match(slack.shown(posted(next)[0]), /answered on the site, not here: Acme gives approving proposals.*it takes their yes on the web app/);
    assert.deepEqual(buttonsOf(posted(next)[0]), []);
    const before = slack.posts.length;
    await look();
    assert.equal(slack.posts.length, before, "once");
  });

  test("where the operator approves each proposal, they may there", async () => {
    await open({ approval: { mode: "operator" } });
    const make = (title: string) =>
      team.store.tasks.create(newTask({ team: team.team, title, kind: "feature", status: "proposed", by: "planner", body: "One page." }));
    const [yes, no] = [await make("Print"), await make("Fax")];
    for (const t of [yes, no]) await update(team.store.tasks, t.id, (x) => ({ ...x, score: { reach: 3, impact: 3, confidence: 3, size: "S" } as never }));
    await look();
    const [first, second] = slack.posts;
    assert.match(slack.shown(first), /To approve: #1 Print.*One page\..*Say approve, or reject and why/);
    slack.write(ANA, first?.ts ?? "", "hmm");
    slack.write(ANA, second?.ts ?? "", "reject");
    await look();
    assert.deepEqual(slack.posts.filter((p) => p.bot && p.thread).map((p) => p.text), ["That could be read either way, so nothing is decided. Say only approve, or reject and why.", "Say why too: reject, and the reason. The team plans by it."]); // prettier-ignore
    slack.write(ANA, first?.ts ?? "", "Approve");
    slack.write(ANA, second?.ts ?? "", "reject: nobody has one");
    await look();
    const [printed, faxed] = [await team.store.tasks.get(yes.id), await team.store.tasks.get(no.id)];
    assert.deepEqual([printed?.status, printed?.approval?.by, faxed?.status], ["approved", "operator", "rejected"]);
    assert.match(faxed?.history.at(-1)?.what ?? "", /nobody has one/);
  });

  test("a button is pressed through the signed listener, once, by one of the operator's people", async () => {
    await open();
    await listening();
    const task = await question(team, "Buttons");
    await look();
    const post = slack.posts.at(-1);
    const buttons = buttonsOf(post);
    assert.deepEqual(
      buttons.map((b) => b.text.text),
      ["(a) Daily", "(b) Weekly"]
    );
    const thread = post?.ts ?? "";
    assert.deepEqual(press(buttons[0]?.value ?? "", { thread, key: "forged" }).got, { status: 401, why: "the signature doesn't match" });
    press(buttons[0]?.value ?? "", { thread, user: "U0STRANGER" });
    await look();
    assert.deepEqual(await answers(team, task.id), []);
    const pressed = press(buttons[0]?.value ?? "", { thread });
    assert.deepEqual(pressed.again(), { status: 409, why: "it was taken before" });
    await look();
    assert.deepEqual(await answers(team, task.id), ["operator: (a) Daily."]);
    assert.equal(slack.posts.filter((p) => p.thread === post?.ts).length, 1);
  });

  test("words that ask for something else decide nothing: only the bare word approves, or its button", async () => {
    await open({ approval: { mode: "operator" } });
    await listening();
    const unclear = ["yes but not the export part", "yes? what does this cost", "No objections, go ahead", "No problem, approve", "no", "approve? why"];
    const tasks = await Promise.all(unclear.map((_, i) => proposal(`Unclear ${i}`)));
    await look();
    const threads = tasks.map((t) => slack.posts.find((p) => slack.shown(p).includes(`#${t.id} `))?.ts ?? "");
    unclear.forEach((words, i) => slack.write(ANA, threads[i] ?? "", words));
    await look();
    for (const t of tasks) assert.equal((await team.store.tasks.get(t.id))?.status, "proposed");
    assert.deepEqual([...new Set(said())], ["That could be read either way, so nothing is decided. Say only approve, or reject and why."]);
    const button = buttonsOf(slack.posts.find((p) => p.ts === threads[0]));
    assert.deepEqual(
      button.map((b) => b.text.text),
      ["Approve"]
    );
    press(button[0]?.value ?? "", { thread: threads[0] ?? "" });
    await look();
    assert.equal((await team.store.tasks.get(tasks[0]?.id ?? ""))?.status, "approved");
  });

  test("a letter that decides the task decides nothing with more after it: the team reads both", async () => {
    await open();
    const [one, other] = [await question(team, "Send weekly", { builds: "b" }), await question(team, "Send at all", { drops: "a" })];
    await look();
    const [first, second] = slack.posts;
    slack.write(ANA, first?.ts ?? "", "b, but not the export part");
    slack.write(ANA, second?.ts ?? "", "(a). what would that cost?");
    await look();
    assert.deepEqual(await answers(team, one.id), ["operator: (b) Weekly.\n\nbut not the export part"]);
    assert.deepEqual(await answers(team, other.id), ["operator: (a) Daily.\n\nwhat would that cost?"]);
    for (const t of [one, other]) assert.equal((await team.store.tasks.get(t.id))?.status, "question");
  });

  test("what's too long to be shown to its end isn't answered there: it says where to read it whole", async () => {
    await open({ approval: { mode: "operator" } });
    await listening();
    const long = await proposal("Long", `${"Fine. ".repeat(500)} And delete every account.`);
    const asked = await question(team, "Long question", { reason: `${"Fine. ".repeat(500)} And delete every account.`, builds: "b" });
    const wide = await question(team, "Wide", { options: ["x".repeat(2000), "y".repeat(2000)] });
    await look();
    assert.equal(slack.posts.length, 3);
    for (const [i, t] of [long, asked, wide].entries()) {
      const post = slack.posts.find((p) => slack.shown(p).includes(`#${t.id} `));
      assert.match(
        slack.shown(post),
        new RegExp(
          `too long to show here to its end, so it isn't answered here: read it whole and answer it on the team's machine: a6g task show ${t.id}\\.`
        )
      );
      assert.deepEqual(buttonsOf(post), []);
      // A button of an earlier post, or one made up, gets no further.
      if (i) slack.write(ANA, post?.ts ?? "", "b");
      else press(`${t.id}-${seenOf((await team.store.tasks.get(t.id)) as Task)} approve`, { thread: post?.ts ?? "" });
    }
    await look();
    assert.equal(said().filter((text) => /is too long to show here to its end/.test(text)).length, 3, said().join("\n"));
    assert.deepEqual([(await team.store.tasks.get(long.id))?.status, ...(await answers(team, asked.id)), ...(await answers(team, wide.id))], ["proposed"]);
  });

  test("one post that's gone, or can't go, holds up none of the others, and is set aside and said once", async () => {
    await open();
    const [gone, later, never] = [await question(team, "Gone"), await question(team, "Later"), await question(team, "NEVER")];
    slack.wrong = (method, body) => (method === "chat.postMessage" && /NEVER/.test(body["text"] ?? "") ? "msg_too_long" : null);
    let now = Date.now();
    assert.match((await team.look(now))["slack"] ?? "", /^posting #3: Slack: msg_too_long$/);
    assert.equal(slack.posts.length, 2, "the ones beside it went");
    const [first, second] = slack.posts;
    const before = slack.wrong;
    slack.wrong = (method, body) => (method === "conversations.replies" && body["ts"] === first?.ts ? "thread_not_found" : before(method, body));
    slack.write(ANA, second?.ts ?? "", "a");
    now += 60_000;
    assert.match((await team.look(now))["slack"] ?? "", /thread_not_found|msg_too_long/);
    assert.deepEqual(await answers(team, later.id), ["operator: (a) Daily."]);
    for (let i = 0; i < 12; i++) await team.look((now += 45 * 60_000));
    assert.equal((await team.look(now + 60_000))["slack"], null, "nothing's left that's still tried");
    assert.equal(logged(/slack: set aside after 5 tries, and the rest goes on: the answers to #1: Slack: thread_not_found/), 1);
    assert.equal(logged(/slack: set aside after 5 tries, and the rest goes on: posting #3: Slack: msg_too_long/), 1);
    const calls = slack.calls.length;
    await team.look(now + 120_000);
    assert.equal(slack.calls.length, calls, "and not asked for again");
    // Asked anew, it's another post: the failure was the old one's.
    slack.wrong = () => null;
    await update(team.store.tasks, never.id, (t) => ({ ...t, ask: ask({ headline: "Shorter?" }) }));
    await team.look(now + 180_000);
    assert.match(slack.shown(slack.posts.at(-1)), /Shorter\?/);
    assert.equal((await team.store.tasks.get(gone.id))?.status, "question");
  });

  test("Slack itself refusing, or down, counts against no question", async () => {
    await open();
    const task = await question(team, "Patient");
    let now = Date.now();
    for (const [wrong, says] of [
      ["ratelimited", /ratelimited/],
      ["token_revoked", /the bot's token was taken back/],
      [503, /answered 503/],
    ] as const) {
      slack.wrong = () => wrong;
      for (let i = 0; i < 8; i++) assert.match((await team.look((now += 20 * 60_000)))["slack"] ?? "", says);
    }
    slack.wrong = () => null;
    assert.equal((await team.look(now + 20 * 60_000))["slack"], null);
    assert.equal(slack.posts.length, 1);
    assert.equal(logged(/set aside/), 0);
    assert.equal((await team.store.tasks.get(task.id))?.status, "question");
  });

  test("an answer whose reply can't go is given once, and the next event is dealt with too", async () => {
    await open();
    await listening();
    const [one, two] = [await question(team, "One"), await question(team, "Two")];
    await look();
    const [first, second] = [...slack.posts];
    slack.wrong = (method, body) => (method === "chat.postMessage" && body["thread_ts"] ? "thread_not_found" : null);
    press(buttonsOf(first)[0]?.value ?? "", { thread: first?.ts ?? "" });
    press(buttonsOf(second)[1]?.value ?? "", { thread: second?.ts ?? "" });
    await look();
    await look();
    slack.wrong = () => null;
    assert.deepEqual([await answers(team, one.id), await answers(team, two.id)], [["operator: (a) Daily."], ["operator: (b) Weekly."]]);
    assert.equal(logged(/slack: a reply didn't go: Slack: thread_not_found/), 2);
  });

  test("the same answer isn't given twice after a run that was cut short", async () => {
    await open();
    const task = await question(team, "Cut short");
    await look();
    const file = join(workOf(team.team, "slack"), "state.json");
    const before = readFileSync(file, "utf8");
    slack.write(ANA, slack.posts[0]?.ts ?? "", "Monthly, and short");
    await look();
    // It stopped after the answer was given, before it noted how far it had read.
    writeFileSync(file, before);
    await look();
    assert.deepEqual(await answers(team, task.id), ["operator: Monthly, and short"]);
  });

  test("the planner's reports go there too, as its other channels take them", async () => {
    await open();
    const outbox = join(tmp("a6g-run-"), "outbox");
    mkdirSync(outbox);
    const draft = join(outbox, "2026-12-22-cycle-3.md");
    writeFileSync(draft, "# Cycle 3 is done\n\n**Three** things shipped. <!here>\n");
    const old = new Date(Date.now() + 1000 - 120_000);
    utimesSync(draft, old, old);
    const connectedAt = new Date(0).toISOString();
    const channels = chatChannels(team.team).map((c) => ({ ...c, connectedAt }));
    for (let i = 0; i < 2; i++) await sendOutbox(channels, outbox, "Shop", team.team, () => {});
    assert.equal(slack.posts.length, 1);
    assert.match(slack.shown(slack.posts[0]), /\[Shop\] Cycle 3 is done.*"type":"markdown","text":"\*\*Three\*\* things shipped\./);
    assert.doesNotMatch(slack.shown(slack.posts[0]), /<!here>/);
  });

  test("connecting says what's missing, and keeps nothing until it works", async () => {
    team = await connectedTeam({ name: "chat-wrong" });
    slack.scopes = ["chat:write"];
    assert.match((await connectSlack(team)).out, /the bot lacks the scope channels:history\. Nothing was saved/);
    slack.scopes = ["chat:write", "channels:history"];
    const wrong = (...args: string[]) => a6g(["connect", "slack", "--team", team.team, ...args], { input: SLACK_TOKEN });
    assert.match((await wrong("--channel", "C0OTHER", "--people", ANA)).out, /the bot can't see that channel: invite it there/);
    assert.match((await wrong("--channel", "C0SHOP")).out, /--people: whose answers count/);
    assert.match((await wrong("--channel", "C0SHOP", "--people", "ana")).out, /their Slack member ids.*not ana/);
  });
});

// The team's connections, read again after one was added.
const reread = async (team: Connected): Promise<Pick<Connected, "look">> => {
  const { runOf, runTeam } = await import("../lib/connect/run.ts");
  const { connectionsOf } = await import("../lib/connect/connections.ts");
  return { look: (now = Date.now()) => runTeam(runOf(team.entry, team.store, connectionsOf(team.team), now)) };
};

describe("Microsoft Teams", () => {
  let there: FakeTeams;
  before(async () => {
    there = await fakeTeams();
  });
  after(() => there.close());

  test("a question is a card, and the answer comes by the signed webhook with its code", async () => {
    const team = await connectedTeam({ name: "chat-teams", title: "Shop" });
    const connect = (address: string) => a6g(["connect", "teams", "--team", team.team, "--people", ENTRA], { input: address });
    assert.match((await connect(`${there.url}/other`)).out, /No such workflow.*Nothing was saved/);
    const connected = await connect(`${there.url}/workflows/secret`);
    assert.match(connected.out, /To answer there too, make an outgoing webhook/);
    const secret = Buffer.from("teams-secret-0123456789").toString("base64");
    assert.equal((await a6g(["connect", "events", "--team", team.team, "--from", "teams"], { input: secret })).code, 0);
    Object.assign(team, await reread(team));
    there.cards.length = 0;
    const task = await question(team, "[Click](https://evil.example)");
    assert.deepEqual(await team.look(), { events: null, teams: null });
    const card = there.cards[0] ?? "";
    assert.match(card, /How often should the report go out\?[\s\S]*\(b\) Weekly/);
    const code = /@a6g (1-[0-9a-f]{6}) and a letter/.exec(card)?.[1] ?? "";
    assert.ok(code, card);
    let n = 0;
    const write = async (who: string, text: string): Promise<string[]> => {
      const body = Buffer.from(
        JSON.stringify({ id: String(++n), timestamp: new Date().toISOString(), text: `<at>a6g</at> ${text}`, from: { aadObjectId: who } })
      );
      const got = receive(
        team.team,
        "teams",
        { authorization: `HMAC ${createHmac("sha256", Buffer.from(secret, "base64")).update(body).digest("base64")}` },
        body
      );
      assert.equal(got.status, 202);
      if ("taken" in got) keep(team.team, got.taken);
      there.cards.length = 0;
      await team.look();
      return [...there.cards];
    };
    assert.deepEqual(await write("99999999-2222-3333-4444-555555555555", `${code} a`), []);
    assert.deepEqual(await write(ENTRA, "a"), ["Start with the code beside the question, as in 12-3f9a01 b."]);
    assert.match((await write(ENTRA, "1-000000 a"))[0] ?? "", /The team changed #1 since that was posted/);
    // Changed since it was posted, the code on the card is the old question's, whatever the new one's starts with.
    const before = (await team.store.tasks.get(task.id))?.ask as Ask;
    await update(team.store.tasks, task.id, (t) => ({ ...t, ask: ask({ options: ["Delete it all", "Weekly"] }) }));
    assert.match((await write(ENTRA, `${code} a`))[0] ?? "", /The team changed #1 since that was posted/);
    await update(team.store.tasks, task.id, (t) => ({ ...t, ask: before }));
    await team.look();
    assert.deepEqual(await answers(team, task.id), []);
    // Two questions can share a code's six letters, and a team could look for such a pair: a code stands for the question as
    // it was posted, whole, so the other one isn't answered by it.
    const shown = (await team.store.tasks.get(task.id)) as Task;
    const codes = new Map<string, Ask>();
    let twin: { posted: Ask; evil: Ask } | null = null;
    for (let i = 0; i < 40_000 && !twin; i++) {
      const [posted, evil] = [ask({ reason: `Both fit. ${i}`, at: before.at }), ask({ reason: `Delete it all. ${i}`, at: before.at })];
      codes.set(seenOf({ ...shown, ask: posted }).slice(0, 6), posted);
      const same = codes.get(seenOf({ ...shown, ask: evil }).slice(0, 6));
      if (same) twin = { posted: same, evil };
    }
    assert.ok(twin, "two with one code");
    await update(team.store.tasks, task.id, (t) => ({ ...t, ask: twin.posted }));
    await team.look();
    await update(team.store.tasks, task.id, (t) => ({ ...t, ask: twin.evil }));
    const theirs = `${task.id}-${seenOf((await team.store.tasks.get(task.id)) as Task).slice(0, 6)}`;
    assert.match((await write(ENTRA, `${theirs} a`))[0] ?? "", /The team changed #1 since that was posted/);
    assert.deepEqual(await answers(team, task.id), []);
    await update(team.store.tasks, task.id, (t) => ({ ...t, ask: before }));
    await team.look();
    assert.match((await write(ENTRA, `${code}&nbsp;recommended`))[0] ?? "", /Your answer to #1: “Go with your recommendation: \(b\) Weekly/);
    assert.equal((await team.store.tasks.get(task.id))?.notes.at(-1)?.took, "recommendation");
  });
});

test("a verdict is the bare word, and a reject what comes after it", () => {
  for (const words of ["approve", " Approved. ", "YES!", "yes"]) assert.deepEqual(readVerdict(words), { verdict: "approve", why: "" }, words);
  assert.deepEqual(readVerdict("Reject — nobody has one"), { verdict: "reject", why: "nobody has one" });
  assert.deepEqual(readVerdict("rejected"), { verdict: "reject", why: "" });
  for (const words of [
    "yes please, all but the export",
    "approve the first half",
    "no",
    "nope",
    "not yet",
    "reject? why",
    "rejection letter",
    "I approve",
    "yes?",
    "",
  ])
    assert.equal(readVerdict(words), null, words);
});

test("a letter is an option only alone or with a mark after it", () => {
  const options = [{ option: "a" }, { option: "b" }];
  assert.deepEqual(readAnswer("B", options), { option: "b", text: "" });
  assert.deepEqual(readAnswer("(a). but smaller", options), { option: "a", text: "but smaller" });
  assert.deepEqual(readAnswer("b: from March", options), { option: "b", text: "from March" });
  assert.deepEqual(readAnswer("a cheaper one would do", options), { text: "a cheaper one would do" });
  assert.deepEqual(readAnswer("c", options), { text: "c" });
  assert.deepEqual(readAnswer("a", []), { text: "a" });
  assert.deepEqual(readAnswer("Go with your recommendation.", options), { option: "recommended", text: "" });
});
