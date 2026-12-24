// What a card says of the last ask made from it: a check given and a commit allowed are done by the team's Mac a moment
// later, and whoever was named to give them may not see the overview's Controls, where it's said otherwise. And that a
// check of the team's own shows on the front page's open row.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement, type ReactNode } from "react";
import { actedControl, type Control } from "../../../lib/tasks/controls.ts";
import { newTask, type Task } from "../../../lib/tasks/model.ts";
import { closeSite, page, send, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
let task: Task;
const SHA = "3f9c2e1d0aa1b2c3d4e5f60718293a4b5c6d7e8f";
const check = {
  check: "words",
  title: "The legal words",
  before: "merging" as const,
  subject: "a6g/b1-terms",
  sha: SHA,
  brief: "Read it.",
  at: new Date().toISOString(),
};
const store = () => s.factory.storeFor("shop");
const controls = (): Promise<Control[]> => store().controls.all();
const drawn = async (node: ReactNode): Promise<string> => wordsOf(await page(op, { default: async () => node }, {}));
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  await teamAt("shop", { status: { at: new Date().toISOString(), state: "active", planner: "running", members: {}, held: {} } });
  task = await store().tasks.create({
    ...newTask({ team: "shop", title: "Rewrite the terms", kind: "feature", status: "approved", by: "planner" }),
    status: "review",
    branch: "a6g/b1-terms",
    sha: SHA,
    yourChecks: [check],
  });
});
after(closeSite);

test("a check's card says it's on its way, then why its Mac couldn't, and asks again for another version", async () => {
  const { GiveCheck } = await import("../../components/give-check.tsx");
  const card = async (one = check) => drawn(createElement(GiveCheck, { team: "shop", task, check: one, controls: await controls() }));
  assert.match(await card(), /It passes/);
  const give = (verdict: string, note = "") =>
    send(op, s.teamActions.checkAction, { team: "shop", id: task.id, check: "words", sha: SHA, verdict, note, code: op.code() });
  assert.ok((await give("pass")).ok);
  const asked = await card();
  assert.match(asked, /"?The legal words(&quot;|")? passed on a6g\/b1-terms at 3f9c2e1d0 .*asked .*The team's Mac does it within a minute\./);
  assert.doesNotMatch(asked, /It passes/, "nothing to press twice");
  assert.match((await give("issues", "The refund part.")).error ?? "", /asked already/);
  const [ask] = await controls();
  await store().controls.create(actedControl("shop", "mac", { of: ask?.id ?? "", outcome: "failed", said: "a6g/b1-terms has moved since" }));
  assert.match(await card(), /failed .*a6g\/b1-terms has moved since .*It passes/);
  // What was said of another commit isn't said of this one.
  assert.doesNotMatch(await card({ ...check, sha: "a".repeat(40) }), /has moved since/);
});

test("so does the card of a commit to allow", async () => {
  const { AllowCommit } = await import("../../components/allow-commit.tsx");
  const held = await store().tasks.create({
    ...newTask({ team: "shop", title: "Drop the old test", kind: "test", status: "approved", by: "planner" }),
    status: "blocked",
    ask: { reason: "r", recommendation: "Allow it", headline: "h", by: "planner", at: check.at, allow: { branch: "a6g/t2-drop", sha: SHA } },
  });
  const card = async () => drawn(createElement(AllowCommit, { team: "shop", task: held, controls: await controls() }));
  assert.match(await card(), /^Allow this commit…/);
  assert.ok((await send(op, s.teamActions.allowAction, { team: "shop", id: held.id, sha: SHA, why: "covered elsewhere", code: op.code() })).ok);
  assert.match(await card(), /^Asked to allow a6g\/t2-drop at 3f9c2e1d0 to check less .*within a minute\.$/);
  const ask = (await controls()).findLast((c) => c.action === "allow");
  await store().controls.create(actedControl("shop", "mac", { of: ask?.id ?? "", outcome: "failed", said: "the branch is gone" }));
  assert.match(await card(), /the branch is gone .*Allow this commit…/);
});

test("the front page's open row lists it with what waits, and leads to where it's given", async () => {
  const front = await import("../../app/page.tsx");
  const { renderToReadableStream } = await import("react-dom/server");
  const { as } = await import("../site.ts");
  const stream = await renderToReadableStream(await as(op, () => front.default({ searchParams: Promise.resolve({}) })));
  await stream.allReady;
  const html = await new Response(stream).text();
  assert.match(html, new RegExp(`href="/t/shop/inbox#check-shop-${task.id}-words"`));
  assert.match(wordsOf(html), /Rewrite the terms.* your check: The legal words/);
});
