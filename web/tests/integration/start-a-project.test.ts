// Start a project as its admin's browser asks for it (tests/site.ts): what the form says of a budget, and what an ask made
// again after one stopped may name on the Mac it was for.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { renderToReadableStream } from "react-dom/server";
import { startControl, startingControl } from "../../../lib/tasks/controls.ts";
import type { StartAsk } from "../../../lib/tasks/start.ts";
import type { StartFormState } from "../../app/new/actions.ts";
import { percentWords } from "../../components/budget-words.ts";
import { as, closeSite, type Fields, send, sendOver, site, type Site, someone, type Someone, wordsOf } from "../site.ts";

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
  assert.match(
    shown,
    /loft sets up one project at a time, and has Shop two, then Blog, then Wiki to do first\. It picks this up by itself after that, and runs it/
  );
});

test("a start under way is stopped from its card, with a code, by a Mac that reads the ask", async () => {
  const mac = s.factory.storeFor("tides").controls;
  const step = async (progress: Partial<Parameters<typeof startingControl>[2]>) =>
    mac.create(startingControl("tides", "loft", { of: "k1", step: "setup", problem: null, ...progress }));
  const card = async () => {
    const { default: Teams } = await import("../../app/page.tsx");
    const html = await as(op, async () => {
      const stream = await renderToReadableStream(await Teams({ searchParams: Promise.resolve({}) } as never));
      await stream.allReady;
      return new Response(stream).text();
    });
    return html.slice(html.indexOf('id="start-tides"')).split('<li class="start-card')[0] ?? "";
  };
  const stop = async (fields: Fields = {}) => {
    const { stopStartAction } = await import("../../app/new/actions.ts");
    return send(op, stopStartAction, { team: "tides", of: "k1", code: op.code(), ...fields });
  };
  const reads = (names: string[]) =>
    s
      .authDb()
      .collection<{ _id: string }>("machines")
      .updateOne({ _id: LOFT }, { $set: { projects: { ...projects, reads: names } } });
  const ask: StartAsk = {
    machine: LOFT,
    machineName: "loft",
    title: "Tides",
    repo: { create: "tides" },
    goal: "g",
    technical: true,
    limits: null,
    use: [],
  };
  await mac.create(startControl("tides", "web:s1", ask));
  // Nothing has begun: it's withdrawn.
  assert.match((await stop()).error ?? "", /hasn't begun: withdraw it/);
  assert.doesNotMatch(wordsOf(await card()), /Stop/);

  await step({});
  // An older factory would pass the ask over without a word.
  assert.match(wordsOf(await card()), /loft runs an older factory, which can't stop a start/);
  assert.match(await card(), /<button[^>]*disabled=""[^>]*>Stop…<\/button>/);
  assert.match((await stop()).error ?? "", /older factory, which can't stop a start/);

  await reads(["stop"]);
  // What goes and what stays is said before it's asked.
  assert.match(wordsOf(await card()), /Stop starting Tides.*No team is registered.*What it has made stays/);
  assert.match((await stop({ code: "000000" })).error ?? "", /code/i);
  assert.match((await stop({ of: "k0" })).error ?? "", /asked again since/);
  assert.equal((await mac.all()).filter((c) => c.kind === "stop-start").length, 0);
  assert.match((await stop()).ok ?? "", /Asked loft to stop starting Tides/);
  const asked = (await mac.all()).at(-1);
  assert.deepEqual([asked?.kind, asked?.of, asked?.by], ["stop-start", "k1", "web:s1"]);
  assert.ok(asked && "proof" in asked, "signed, for a Mac that takes only what is");
  assert.match(wordsOf(await card()), /stopping.*Asked to stop.*loft looks every minute/);
  assert.match((await stop()).error ?? "", /asked to stop already/);

  // The Mac did: said as what was asked for, and no failure.
  const problem = "Stopped, as asked, and nothing is registered. What it had made is still on loft: the repository, ~/code/tides.";
  await step({ step: "failed", stoppedAt: "setup", calledOff: true, problem, fix: "To carry on, on loft:", command: "a6g projects start tides" });
  const over = await card();
  assert.match(wordsOf(over), /stopped, as asked.*still on loft: the repository, ~\/code\/tides.*a6g projects start tides.*Ask again/);
  assert.doesNotMatch(over, /notice error/);
  assert.match((await stop()).error ?? "", /isn't under way/);

  // Carried on at the Mac, and being registered: from there it's a team, and stopped as one.
  await step({ step: "register" });
  assert.match(wordsOf(await card()), /being registered, so it's too late to stop the start/);
  assert.match((await stop()).error ?? "", /being registered.*stop the team/);
});

test("a start that waits its turn says behind which, and that it starts by itself", async () => {
  for (const team of ["shop-two", "blog", "wiki", "tides"]) await s.factory.storeFor(team).controls.create(startControl(team, "web:s1", null));
  const ask = (title: string): StartAsk => ({
    machine: LOFT,
    machineName: "loft",
    title,
    repo: { create: title.toLowerCase() },
    goal: "g",
    technical: true,
    limits: null,
    use: [],
  });
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const put = async (title: string, minutes: number, machine = LOFT) => {
    const team = title.toLowerCase();
    const { id } = await s.factory.storeFor(team).controls.create(startControl(team, "web:s1", { ...ask(title), machine }, at(minutes)));
    return (step: "setup" | "started") => s.factory.storeFor(team).controls.create(startingControl(team, "loft", { of: id, step, problem: null }));
  };
  // Zinnia was asked last of the three and is the one it's at; the others wait as they were asked, not by name. Another
  // Mac's is nobody's to wait for.
  await put("Aster", 3);
  await put("Birch", 4);
  const zinnia = await put("Zinnia", 2);
  await zinnia("setup");
  await put("Elsewhere", 9, `m${"2".repeat(24)}`);
  const { default: Teams } = await import("../../app/page.tsx");
  const card = async (team: string) => {
    const html = await as(op, async () => {
      const stream = await renderToReadableStream(await Teams({ searchParams: Promise.resolve({}) } as never));
      await stream.allReady;
      return new Response(stream).text();
    });
    return wordsOf(`<li ${html.slice(html.indexOf(`id="start-${team}"`)).split('<li class="start-card')[0] ?? ""}`);
  };
  assert.match(await card("birch"), /waiting its turn.*It waits behind Zinnia on loft , .*starts by itself once that's done/);
  assert.match(await card("aster"), /It waits behind Zinnia , then Birch , on loft , .*starts by itself once those are done/);
  assert.doesNotMatch(await card("zinnia"), /waits behind/);

  // The form says so before the ask, and the page after it.
  await s.factory.storeFor("aster").controls.create(startControl("aster", "web:s1", null));
  const { default: StartPage } = await import("../../app/new/page.tsx");
  const form = await as(op, async () => {
    const stream = await renderToReadableStream(await StartPage({ searchParams: Promise.resolve({}) }));
    await stream.allReady;
    return wordsOf(await new Response(stream).text());
  });
  assert.match(form, /loft sets up one project at a time, and has Zinnia, then Birch to do first/);
  const said = (await start({ name: "cedar", title: "Cedar", create: "cedar" })).redirected ?? "";
  assert.match(said.replaceAll("+", " "), /Asked loft to start Cedar\. It waits behind Zinnia, then Birch, and starts by itself once those are done/);
  // The one it was at is up: the next has nobody before it.
  await zinnia("started");
  assert.match(await card("birch"), /waiting for the Mac.*loft looks every minute/);
  for (const team of ["birch", "zinnia", "elsewhere", "cedar"]) await s.factory.storeFor(team).controls.create(startControl(team, "web:s1", null));
});

test("the planner, and builders and testers, may have subscriptions of their own, on a Mac that reads them", async () => {
  // The places the asks before this one hold.
  for (const team of ["shop-two", "blog", "wiki", "tides"]) await s.factory.storeFor(team).controls.create(startControl(team, "web:s1", null));
  const offers = (reads: string[]) =>
    s
      .authDb()
      .collection<{ _id: string }>("machines")
      .updateOne({ _id: LOFT }, { $set: { projects: { ...projects, subscriptions: ["work", "spare"].map((name) => ({ name, percent: 20 })), reads } } });
  const form = async (search: Record<string, string> = {}) => {
    const { default: StartPage } = await import("../../app/new/page.tsx");
    return as(op, async () => {
      const stream = await renderToReadableStream(await StartPage({ searchParams: Promise.resolve(search) }));
      await stream.allReady;
      return new Response(stream).text();
    });
  };
  const asked = { name: "roles", title: "Roles", create: "roles", use: ["work", "spare"], usePlanner: ["spare"], useBuilders: ["work"] };

  // An older factory would run every role on the one order without a word.
  await offers(["stop"]);
  const older = await form();
  assert.match(wordsOf(older), /loft runs an older factory, which takes one order for every role/);
  assert.doesNotMatch(older, /Another for some roles/);
  assert.match((await start(asked)).error ?? "", /older factory, which takes one order for every role/);

  await offers(["stop", "roles"]);
  const shut = await form();
  assert.match(shut, /<details class="by-role"><summary>Another for some roles/);
  assert.match((await start({ ...asked, usePlanner: ["nowhere"] })).error ?? "", /from loft's own/);
  assert.match((await start(asked)).redirected ?? "", /Asked\+loft\+to\+start\+Roles/);
  const control = (await s.factory.storeFor("roles").controls.all()).at(-1);
  assert.deepEqual([control?.start?.use, control?.start?.roles], [["work", "spare"], { planner: ["spare"], builder: ["work"], tester: ["work"] }]);
  const audit = await s.authDb().collection("audit").findOne({ team: "roles", action: "project.asked" });
  assert.match(String(audit?.["detail"]), /on work, then spare, its planner on spare, its builders and testers on work/);

  // Asked again after it stopped, the form opens as it was left, with those in sight.
  await s.factory
    .storeFor("roles")
    .controls.create(startingControl("roles", "loft", { of: control?.id ?? "", step: "failed", stoppedAt: "setup", problem: "It stopped." }));
  const again = await form({ again: "roles" });
  assert.match(again, /<details class="by-role" open="">/);
  assert.match(again, /name="usePlanner" value="spare"/);
  assert.match(wordsOf(again), /work, then spare ; the planner on spare ; builders and testers on work/);
  // The rest of the team follows the order for everyone when that's all that was chosen.
  assert.equal((await start({ name: "plain", title: "Plain", create: "plain", use: ["work"] })).error, undefined);
  assert.equal((await s.factory.storeFor("plain").controls.all()).at(-1)?.start?.roles, undefined);
});
