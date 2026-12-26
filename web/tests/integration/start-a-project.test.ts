// Start a project as its admin's browser asks for it (tests/site.ts): what the form says of a budget, and what an ask made
// again after one stopped may name on the Mac it was for.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { renderToReadableStream } from "react-dom/server";
import { startControl, startingControl } from "../../../lib/tasks/controls.ts";
import type { StartAsk } from "../../../lib/tasks/start.ts";
import type { StartFormState } from "../../app/new/actions.ts";
import { percentWords } from "../../components/budget-words.ts";
import { as, closeSite, type Fields, sendOver, site, type Site, someone, type Someone, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
const LOFT = `m${"1".repeat(24)}`;
const projects = { dir: "~/code", repos: ["shop-two", "notes"], subscriptions: [{ name: "work", percent: 20 }], github: "octocat" };
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  const now = new Date();
  await s
    .authDb()
    .collection<{ _id: string }>("machines")
    .insertOne({
      _id: LOFT,
      userId: op.id,
      name: "loft",
      linkedAt: now,
      lastSeenAt: now,
      at: now,
      factory: "0.10.0",
      teams: [],
      projects,
      projectsKnown: true,
      tokenHash: "x",
    } as never);
});
after(closeSite);

const FIELDS = {
  machine: LOFT,
  repo: "new",
  create: "",
  title: "Shop two",
  name: "shop-two",
  goal: "A shop that takes orders.",
  technical: "yes",
  mode: "finish",
  approval: "operator",
  push: "none",
  level: "balanced",
  unit: "usd",
};
const start = async (fields: Fields): Promise<StartFormState & { redirected?: string }> => {
  const { startProjectAction } = await import("../../app/new/actions.ts");
  return sendOver(op, startProjectAction as never, {} as never, { ...FIELDS, code: op.code(), ...fields });
};
const stopped = async (team: string, repo: StartAsk["repo"], machine = LOFT, machineName = "loft"): Promise<void> => {
  const ask: StartAsk = { machine, machineName, title: team, repo, goal: "g", technical: true, limits: null, use: [] };
  await s.factory.storeFor(team).controls.create(startControl(team, "web:s1", ask));
  await s.factory
    .storeFor(team)
    .controls.create(startingControl(team, machineName, { of: "k1", step: "failed", stoppedAt: "repository", problem: "It stopped." }));
};

test("what a stopped start had is its own to ask for again; anyone else's isn't", async () => {
  // The Mac has a repository of that name: somebody's, as far as the site knows.
  assert.match((await start({ create: "shop-two" })).error ?? "", /loft has a repository named shop-two already/);
  // Made by the start before under this name, whether or not it got to a first commit.
  await stopped("shop-two", { create: "shop-two" });
  assert.match((await start({ create: "shop-two" })).redirected ?? "", /Asked\+loft\+to\+start\+Shop\+two/);
  // A repository that was there, which the Mac stopped offering once the team's checkout was beside it.
  await stopped("blog", { existing: "blog-engine" });
  assert.match((await start({ repo: "existing", existing: "blog-engine", name: "blog", title: "Blog" })).redirected ?? "", /Asked\+loft\+to\+start\+Blog/);
  assert.match(
    (await start({ repo: "existing", existing: "blog-engine", name: "other", title: "Other" })).error ?? "",
    /loft doesn't offer blog-engine now/
  );
  assert.match((await start({ repo: "existing", existing: "", name: "other", title: "Other" })).error ?? "", /^Choose the repository\.$/);
  // The Mac was linked again as another since: it's the same one, by its name.
  await stopped("wiki", { existing: "wiki-src" }, `m${"9".repeat(24)}`);
  assert.match((await start({ repo: "existing", existing: "wiki-src", name: "wiki", title: "Wiki" })).redirected ?? "", /Asked\+loft\+to\+start\+Wiki/);
});

test("a budget in percent says that it stops nothing before a week's been measured, and what a week comes to after", async () => {
  assert.match(percentWords(null), /three fifths.*stops nothing until the team's Mac has measured a week/);
  assert.match(percentWords(2100), /one is about \$2,?100 API-equivalent now/);
  // The form opens with the choice an ask before it made.
  await stopped("paced", { create: "paced" });
  const [ask] = await s.factory.storeFor("paced").controls.all();
  await s
    .graphDb()
    .collection("controls")
    .updateOne(
      { team: "paced", id: ask?.id },
      { $set: { "start.limits": { daily: 20, weekly: null, total: null, unit: "subscription", autoResume: false, since: ask?.at } } }
    );
  const { default: StartPage } = await import("../../app/new/page.tsx");
  // Its parts wait on what they read, so it's rendered as a stream, whole.
  const shown = await as(op, async () => {
    const stream = await renderToReadableStream(await StartPage({ searchParams: Promise.resolve({ again: "paced" }) }));
    await stream.allReady;
    return wordsOf(await new Response(stream).text());
  });
  assert.match(shown, /Percent of a subscription's week: 60 is three fifths.*stops nothing until/);
  assert.match(shown, /picks this up within a minute/);
});
