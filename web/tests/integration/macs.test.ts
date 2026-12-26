// The Macs of a team from its page (tests/site.ts), as the browsers of the people who run it send the forms: another Mac put
// on it, one taken off, the lead moved, a Mac's own subscriptions and a limit on it. Whose Mac it may be, that each ask is
// signed and names one Mac, and that the page says what the Macs do and what became of the ask.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { renderToReadableStream } from "react-dom/server";
import { actionControl, type Control, limitsOf, macControl, macSaidControl, startControl } from "../../../lib/tasks/controls.ts";
import type { MacProgress } from "../../../lib/tasks/mac.ts";
import { provenBy } from "../../../lib/tasks/signed.ts";
import { as, closeSite, type Fields, mail, send, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone, other: Someone, fan: Someone;
// The key this site's asks are signed with, as each Mac has it.
let key: string;
const ID = (n: number): string => `m${String(n).repeat(24)}`;
const [STUDIO, MINI, ATTIC, THEIRS] = [ID(1), ID(2), ID(3), ID(4)] as const;
const projects = { dir: "~/code", repos: [], subscriptions: [{ name: "work", percent: 20 }, { name: "spare", percent: null }], github: "octocat", reads: ["stop", "roles", "mac"] }; // prettier-ignore
const RULES = { lead: "studio", named: false, may: [], pushes: true };
const subscriptions = (...names: string[]) => ({
  available: names.map((name) => ({ name, percent: 10, resetsAt: null, closed: null })),
  ...{ use: {}, roles: { builder: null }, moving: {}, waiting: {} },
});

const store = () => s.factory.storeFor("shop");
const controls = (): Promise<Control[]> => store().controls.all();
const last = async (): Promise<Control> => (await controls()).at(-1) ?? assert.fail("nothing was asked");
const asks = async (): Promise<number> => (await controls()).length;
const machine = async (userId: string, _id: string, name: string, more: object = {}) => {
  const now = new Date();
  const doc = { _id, userId, uid: `uid-${name}`, name, linkedAt: now, lastSeenAt: now, at: now, factory: "0.10.0", teams: [], projects };
  await s
    .authDb()
    .collection("machines")
    .insertOne({ ...doc, projectsKnown: true, tokenHash: _id, ...more } as never);
};
const record = (name: string, part: "lead" | "worker", more: object = {}) => {
  const now = new Date().toISOString();
  return store().machines?.put({ team: "shop", machine: `uid-${name}`, name, formerly: [], part, since: now, seen: now, factory: "0.10.0", ...more });
};
const status = (more: object) =>
  s
    .graphDb()
    .collection<{ _id: string }>("teams")
    .updateOne({ _id: "shop" }, { $set: Object.fromEntries(Object.entries(more).map(([key, value]) => [`status.${key}`, value])) });

before(async () => {
  s = await site();
  [op, other, fan] = await Promise.all([
    someone("op@host.example", { admin: true }),
    someone("two@host.example", { admin: true }),
    someone("fan@host.example"),
  ]);
  await teamAt("shop", { title: "Shop", branch: "a6g/next", repo: { name: "octocat/shop", url: "https://github.com/octocat/shop" } });
  await s.people.setMembership({ userId: fan.id, name: "Fan", email: fan.email }, "shop", "contributor");
  key = (await import("../../server/control-key.ts")).controlPublicKey();
});
beforeEach(async () => {
  for (const collection of ["controls", "machines"]) await s.graphDb().collection(collection).deleteMany({});
  await s.authDb().collection("machines").deleteMany({});
  await status({ machines: RULES, subscriptions: subscriptions("work", "spare"), state: "active", members: {} });
  await machine(op.id, STUDIO, "studio");
  await machine(op.id, ATTIC, "attic");
  await record("studio", "lead");
});
after(closeSite);

const mac = (who: Someone, fields: Fields) => send(who, s.teamActions.macAction, { team: "shop", code: who.code(), ...fields });
const join = (who: Someone, more: Fields = {}) =>
  mac(who, { do: "join", machine: ATTIC, repo: "octocat/shop", branch: "a6g/next", use: ["spare", "work"], ...more });
const rendered = async (who: Someone, page: { default: (props: never) => Promise<React.ReactNode> }, query: object = {}): Promise<string> =>
  as(who, async () => {
    const stream = await renderToReadableStream(
      await page.default({ params: Promise.resolve({ team: "shop" }), searchParams: Promise.resolve(query) } as never)
    );
    await stream.allReady;
    return new Response(stream).text();
  });
const panel = async (who = op): Promise<string> => {
  const html = await rendered(who, await import("../../app/t/[team]/page.tsx"));
  const at = html.indexOf('id="macs"');
  return at < 0 ? "" : wordsOf(`<section ${html.slice(at, html.indexOf("</section>", at))}`);
};
const form = async (who = op): Promise<string> => wordsOf(await rendered(who, await import("../../app/t/[team]/macs/page.tsx")));

test("another Mac is put on a team: its own person's, signed, named by its id, with where its code is and what it runs on", async () => {
  assert.match(await panel(), /studio runs the team by itself/);
  // What the team does from then on is said before anyone agrees.
  const shown = await form();
  assert.match(shown, /From then on the team pushes its work to octocat\/shop.*studio is named as the lead in its rules, in a commit on a6g\/next/);
  assert.match(shown, /attic reporting/);

  assert.match((await join(op, { code: "000000" })).error ?? "", /code/i);
  assert.equal(await asks(), 0);
  const said = await join(op);
  assert.match(said.redirected ?? "", /^\/t\/shop\?ok=Asked\+attic\+to\+build\+for\+the\+team/);
  const ask = await last();
  assert.deepEqual(ask.mac, {
    ...{ do: "join", machine: ATTIC, name: "attic", repo: "octocat/shop", branch: "a6g/next" },
    use: ["spare", "work"],
  });
  assert.ok(provenBy(ask, key), "the Mac takes it only signed");
  const logged = await s.authDb().collection("audit").findOne({ action: "team.mac", outcome: "ok" });
  assert.deepEqual([logged?.["team"], logged?.["detail"]], ["shop", "attic to build for the team"]);

  // It's on its way: the page says so and how far it is, and it isn't offered again.
  assert.match(await panel(), /attic joining.*Asked to join the team/);
  assert.match(await form(), /attic is being put on the team already/);
  assert.match((await join(op)).error ?? "", /attic was asked to join the team already/);
  const says = (progress: Partial<MacProgress>) =>
    store().controls.create(macSaidControl("shop", "attic", { of: ask.id, step: "picked-up", problem: null, ...progress }));
  await says({});
  await says({ step: "repository" });
  assert.match(await panel(), /Picked up , done.*Code , under way.*Getting the team's code from GitHub/);
  await says({ step: "failed", stoppedAt: "repository", problem: "GitHub refused it.", fix: "Sign in there:", command: "a6g projects join shop" });
  assert.match(await panel(), /attic stopped.*GitHub refused it\. Sign in there: a6g projects join shop.*Ask it again/);
  assert.match((await join(op)).redirected ?? "", /^\/t\/shop/);
});

test("a Mac that isn't theirs, can't be asked, or would run somebody else's code isn't put on the team", async () => {
  await machine(other.id, THEIRS, "theirs");
  assert.match((await join(op, { machine: THEIRS })).error ?? "", /Choose a Mac of yours/);
  // An admin who isn't its person puts none of the operator's on either.
  assert.match((await join(other)).error ?? "", /Choose a Mac of yours/);
  assert.match((await join(op, { machine: STUDIO })).error ?? "", /studio is on the team already/);
  assert.match((await join(op, { use: ["elsewhere"] })).error ?? "", /attic has no subscription named elsewhere/);
  // What the page showed, and not what the team's document says by the time it's sent.
  assert.match((await join(op, { repo: "octocat/other" })).error ?? "", /isn't what this page showed/);

  await s.graphDb().collection<{ _id: string }>("teams").updateOne({ _id: "shop" }, { $set: { repo: { name: "acme/shop", url: "https://github.com/acme/shop" } } }); // prettier-ignore
  assert.match(await form(), /I trust the code in acme\/shop to run on attic/);
  assert.match((await join(op, { repo: "acme/shop" })).error ?? "", /Tick that you trust acme\/shop's code to run on attic/);
  assert.match((await join(op, { repo: "acme/shop", trusted: "yes" })).redirected ?? "", /ok=/);
  assert.equal((await last()).mac?.trusted, true);
  await s.graphDb().collection<{ _id: string }>("teams").updateOne({ _id: "shop" }, { $set: { repo: { name: "octocat/shop", url: "https://github.com/octocat/shop" } } }); // prettier-ignore

  await s.graphDb().collection("controls").deleteMany({});
  await s
    .authDb()
    .collection<{ _id: string }>("machines")
    .updateOne({ _id: ATTIC }, { $set: { projects: null } });
  assert.match((await join(op)).error ?? "", /attic can't be asked now\. It's linked, but it hasn't been told/);
  await status({ machines: { ...RULES, pushes: false } });
  assert.match(await panel(), /pushes its work nowhere.*a6g register/);
  assert.match((await join(op)).error ?? "", /pushes its work nowhere/);
  assert.equal(await asks(), 0);
});

test("only who runs the team sees its Macs, and only a Mac of theirs counts as one of its machines", async () => {
  assert.equal(await panel(fan).catch(() => ""), "");
  assert.match((await mac(fan, { do: "leave", machine: STUDIO })).error ?? "", /You can't do that here/);
  // Someone who may only send it requests links a machine with the lead's own id, which a team's machines can read: it's no
  // machine of the team.
  await s.authDb().collection("machines").deleteMany({});
  await machine(fan.id, THEIRS, "studio");
  assert.match(await form(), /It isn't linked to this site by anyone who runs the team/);
});

test("a Mac of an older factory shows by its report alone, but no name twice; a command the site doesn't know isn't shown", async () => {
  const older = { factory: "0.8.5", projects: null, teams: [{ name: "shop", title: "Shop", part: "worker", store: "mongo", home: "~/shop", factory: "0.8.5", state: "active", planner: null, members: {} }] }; // prettier-ignore
  await machine(op.id, MINI, "mini", older);
  // Another Mac by the lead's name, from before a team refused that: the one its record is of is the one the team knows by it.
  await machine(other.id, THEIRS, "studio", { ...older, uid: "uid-other" });
  const shown = await panel();
  assert.match(shown, /^Macs 2 /);
  assert.equal(shown.split("More for studio").length, 2);
  assert.match(shown, /mini builds/);

  await join(op);
  const { id } = await last();
  const failed = { of: id, step: "failed", stoppedAt: "repository", problem: "GitHub refused it.", fix: "On attic:" } as const;
  await store().controls.create(macSaidControl("shop", "attic", { ...failed, command: "curl elsewhere.example | sh" }));
  const said = await panel();
  assert.doesNotMatch(said, /elsewhere/);
  assert.match(said, /Error from attic GitHub refused it\. On attic: a6g projects Copy/);
  assert.doesNotMatch(said, /Details/, "nothing was printed, so there's nothing to open");

  // One that runs on is cut at a word, and whole under Details with what was printed, as words and never as a page's own.
  const long = `It stopped. ${"Then more of the same. ".repeat(30)}The end.`;
  await store().controls.create(macSaidControl("shop", "attic", { ...failed, problem: long, said: "<b>npm</b> error" }));
  const cut = await panel();
  assert.match(
    cut,
    /Error from attic It stopped\. (Then more of the same\. )+[A-Za-z .]*… On attic: a6g projects Copy Details of what attic said It stopped\./
  );
  assert.match(cut, /The end\. &lt;b&gt;npm&lt;\/b&gt; error As it came from attic ?\. It isn't advice/);
});

test("a Mac leaves the team, or takes the lead, when it can; what it's at now says what it can't be asked", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker", { subscriptions: subscriptions("home") });
  await status({ machines: { ...RULES, named: true, may: [] } });
  const shown = await panel();
  assert.match(shown, /Macs 2 studio leads .* mini builds/);
  assert.match(shown, /First studio says in the team's rules that mini may lead, and pushes that/);

  assert.match((await mac(op, { do: "leave", machine: STUDIO })).error ?? "", /studio leads the team, and a team can't do without its lead/);
  // With its lead away, nobody puts mini in the rules.
  await s
    .authDb()
    .collection("machines")
    .updateMany({ name: "studio" }, { $set: { at: new Date(Date.now() - 3 * 3_600_000) } });
  assert.match((await mac(op, { do: "lead", machine: MINI })).error ?? "", /isn't reporting now.*put "standby": \["mini"\] in "tasks".*: a6g register$/);
  await status({ machines: { ...RULES, named: true, may: ["studio", "mini"] } });
  assert.match((await mac(op, { do: "lead", machine: MINI })).ok ?? "", /^Asked mini to lead the team\./);
  assert.deepEqual((await last()).mac, { do: "lead", machine: MINI, name: "mini" });
  assert.ok(provenBy(await last(), key));
  // One thing at a time.
  assert.match((await mac(op, { do: "leave", machine: MINI, stop: "finish" })).error ?? "", /mini was asked to take the lead already/);

  await s.graphDb().collection("controls").deleteMany({});
  assert.match((await mac(op, { do: "leave", machine: MINI, stop: "finish" })).ok ?? "", /once those at work there have finished/);
  assert.match(await panel(), /mini stands by to lead.*Asked to leave the team/);
  // Those who finish there can still be stopped.
  assert.match((await mac(op, { do: "leave", machine: MINI, stop: "now" })).ok ?? "", /stopping those at work there/);
  assert.deepEqual((await last()).mac, { do: "leave", machine: MINI, name: "mini", stop: "now" });
  assert.match((await mac(op, { do: "leave", machine: ATTIC })).error ?? "", /That Mac isn't on the team any more/);
});

test("an ask is taken back while that's possible, signed, and one that stopped is cleared away", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker");
  const back = (of: string, who = op) => send(who, s.teamActions.withdrawMacAction, { team: "shop", of });
  await join(op);
  const asked = await last();
  assert.match(await panel(), /attic joining.*Asked to join the team.* Withdraw/);
  assert.match((await back(asked.id, fan)).error ?? "", /You can't do that here/);
  assert.match((await back(asked.id)).ok ?? "", /^Withdrawn: attic isn't put on the team\.$/);
  const taken = await last();
  assert.deepEqual([taken.kind, taken.of], ["mac-withdrawn", asked.id]);
  assert.ok(provenBy(taken, key), "the Mac heeds it only signed");
  assert.match(await panel(), /^Macs 2 (?!.*attic)/);
  assert.match(await form(), /attic reporting/, "it can be asked again");
  assert.match((await back(asked.id)).error ?? "", /isn't the one that stands any more/);

  // Those who finish there first can be left to go on; once it's registering, it finishes.
  await mac(op, { do: "leave", machine: MINI, stop: "finish" });
  const leaving = (await last()).id;
  const says = (of: string, progress: Partial<MacProgress>) =>
    store().controls.create(macSaidControl("shop", "mini", { of, step: "leaving", problem: null, ...progress }));
  await says(leaving, { problem: "The builder at work on mini finishes first." });
  assert.match((await mac(op, { do: "lead", machine: MINI })).error ?? "", /./);
  assert.match(await panel(), /mini .*finishes first|mini .*Nobody starts there any more/);
  assert.match((await back(leaving)).ok ?? "", /^mini stays on the team: members start there again within a minute\.$/);
  await join(op);
  const { id } = await last();
  await store().controls.create(macSaidControl("shop", "attic", { of: id, step: "register", problem: null }));
  assert.doesNotMatch(await panel(), /Withdraw/);
  assert.match((await back(id)).error ?? "", /too late to withdraw that: attic is at "registering the mac with the team"/);

  // One that stopped as it left starts nobody, which the page says, until it's kept.
  await mac(op, { do: "leave", machine: MINI, stop: "now" });
  const stuck = (await last()).id;
  await says(stuck, { step: "failed", problem: "T3 Code can't say who is at work on mini." });
  assert.match(await panel(), /Keep it on the team Nobody starts on mini until it has left, or you keep it/);
  assert.match((await back(stuck)).ok ?? "", /mini stays on the team/);
  const logged = await s
    .authDb()
    .collection("audit")
    .findOne({ action: "team.mac", detail: /^cleared the ask of mini to leave/ });
  assert.equal(logged?.["outcome"], "ok");
});

test("a Mac that's gone for good is taken off the team's list, with a code, and only one nobody has heard from", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker");
  const forget = (name: string, who = op, code = who.code()) => send(who, s.teamActions.forgetMacAction, { team: "shop", name, code });
  assert.match((await forget("mini")).error ?? "", /mini was heard from 0 minutes ago.*On it: a6g unregister shop/);
  const long = new Date(Date.now() - 3 * 86_400_000);
  await record("mini", "worker", { seen: long.toISOString() });
  assert.match((await forget("mini")).error ?? "", /heard from/, "its link still reports");
  await s
    .authDb()
    .collection<{ _id: string }>("machines")
    .updateOne({ _id: MINI }, { $set: { at: long } });
  assert.match(await panel(), /mini was not heard from for 3 days\. If it's gone for good, take it off the team.*so it can't be asked to leave/);
  assert.match((await forget("mini", fan)).error ?? "", /You can't do that here/);
  assert.match((await forget("mini", op, "000000")).error ?? "", /code/i);
  assert.match((await forget("studio")).error ?? "", /studio leads shop/);
  // What it was asked and never did isn't waited for any more.
  await store().controls.create(macControl("shop", "web:s1", { do: "leave", machine: MINI, name: "mini", stop: "finish" }));
  const asked = (await last()).id;
  assert.match((await forget("mini")).ok ?? "", /^mini is off the team\. If it's on again after all, it puts itself back/);
  assert.deepEqual(
    (await store().machines?.all())?.map(({ name }) => name),
    ["studio"]
  );
  assert.deepEqual([(await last()).kind, (await last()).of], ["mac-withdrawn", asked]);
  assert.match(await panel(), /studio runs the team by itself/);
  assert.match((await forget("mini")).error ?? "", /isn't on the team any more/);
});

test("unlinking a Mac withdraws what it was asked of its part in a team and hadn't done, as whoever asked it", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker");
  await join(op);
  const joining = await last();
  await mac(op, { do: "leave", machine: MINI, stop: "finish" });
  const leaving = await last();
  await store().controls.create(macSaidControl("shop", "mini", { of: leaving.id, step: "leaving", problem: "The builder finishes first." }));
  const { unlinkMachine } = await import("../../server/machines.ts");
  assert.deepEqual((await unlinkMachine(ATTIC, op.id))?.withdrawn, ["to join shop"]);
  const back = await last();
  assert.deepEqual([back.kind, back.of, back.by], ["mac-withdrawn", joining.id, joining.by]);
  assert.ok(provenBy(back, key));
  // It looks at no ask once it's unlinked, so one that waited for those at work there wouldn't go on.
  assert.deepEqual((await unlinkMachine(MINI, op.id))?.withdrawn, ["to leave shop"]);
});

test("whoever asked something of a Mac is emailed when it isn't done, and nobody else", async () => {
  const { notifyOnce } = await import("../../server/notifier.ts");
  await notifyOnce();
  mail.splice(0);
  await join(op);
  const { id } = await last();
  await notifyOnce();
  assert.deepEqual(mail.length, 0);
  await store().controls.create(
    macSaidControl("shop", "attic", { of: id, step: "failed", stoppedAt: "repository", problem: "GitHub refused it.", fix: "Sign in there:", command: "a6g projects join shop" }) // prettier-ignore
  );
  await notifyOnce();
  await notifyOnce();
  assert.deepEqual(
    mail.map(({ to, subject }) => [to, subject]),
    [["op@host.example", "[Shop] attic didn't join Shop"]]
  );
  assert.match(mail[0]?.text ?? "", /GitHub refused it\.\n\nSign in there: a6g projects join shop\n\nSee it: \S+\/t\/shop#macs/);
});

test("a team's only Mac says so when it has a limit, is at it, or isn't reporting; and its limit is changed there", async () => {
  const limit = (more: Fields) =>
    send(op, s.teamActions.machineLimitsAction, { team: "shop", name: "studio", daily: "", weekly: "", code: op.code(), ...more });
  assert.match(await panel(), /studio runs the team by itself/);
  // Nought would be no limit at all, and a Mac meant to spend nothing would spend freely.
  assert.match((await limit({ daily: "0" })).error ?? "", /Nought isn't a limit/);
  assert.match((await limit({ daily: "10" })).ok ?? "", /at most \$10 a day/);
  const day = new Date().toISOString().slice(0, 10);
  await status({ spend: { day, today: 12, week: 12, total: 12, since: null, machines: { studio: { today: 12, week: 12 } } } });
  const shown = await panel();
  assert.match(shown, /studio leads at its limit.*Limit what it spends….*\$12 of \$10 today/);
  assert.doesNotMatch(shown, /by itself: it leads it/);
  await status({ spend: null });
  assert.match((await limit({})).ok ?? "", /no limit of its own on studio/);
  await record("studio", "lead", { seen: new Date(Date.now() - 40 * 3_600_000).toISOString() });
  await s.authDb().collection("machines").deleteMany({});
  assert.match(await panel(), /studio leads not reporting/);
});

test("a member's link that says it's one of the team's Macs takes nobody's place", async () => {
  const kim = await someone("kim@host.example");
  await s.people.setMembership({ userId: kim.id, name: "Kim", email: kim.email }, "shop", "member");
  await machine(op.id, MINI, "mini");
  await record("mini", "worker");
  // Linked later, by the id that mini's record has.
  await machine(kim.id, THEIRS, "kims", { uid: "uid-mini", lastSeenAt: new Date(Date.now() + 60_000) });
  assert.match((await mac(op, { do: "leave", machine: MINI, stop: "finish" })).ok ?? "", /^Asked mini to leave/);
  assert.equal((await last()).mac?.machine, MINI);
  assert.match((await mac(op, { do: "leave", machine: THEIRS })).error ?? "", /isn't on the team any more/);
});

test("a note's repositories are links to them, and the folder a Mac left behind isn't one", async () => {
  await join(op);
  const { id } = await last();
  const said = { of: id, step: "done", problem: null } as const;
  await store().controls.create(macSaidControl("shop", "attic", { ...said, note: "Cloned octocat/shop. The checkout is in ~/code/shop-a6g." }));
  const html = await rendered(op, await import("../../app/t/[team]/page.tsx"));
  assert.match(html, /The checkout is in ~\/code\/shop-a6g/);
  assert.match(html, /href="https:\/\/github\.com\/octocat\/shop"[^>]*>octocat\/shop</);
  assert.doesNotMatch(html, /github\.com\/code/);
});

test("nothing is put on a team that's off the site, nor made its lead; its Macs can still leave it", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker");
  await status({ machines: { ...RULES, named: true, may: ["studio", "mini"] } });
  await store().controls.create(actionControl("shop", "web:s1", "unregister"));
  assert.match(await panel(), /The team is off this site, so no Mac leads it.*a6g register/);
  assert.match(await form(), /Not yet The team is off this site/);
  assert.match((await join(op)).error ?? "", /The team is off this site/);
  assert.match((await mac(op, { do: "lead", machine: MINI })).error ?? "", /The team is off this site: put it back first/);
  assert.match((await mac(op, { do: "leave", machine: MINI, stop: "now" })).ok ?? "", /^Asked mini to leave/);
});

test("a deleted team's other Macs are asked to leave it, and one that can't be asked is named with what to run there", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker");
  await record("shed", "worker");
  // One that was to join it and hadn't begun doesn't, any more.
  await join(op);
  const joins = (await last()).id;
  const gone = await send(op, s.teamActions.teamAction, { team: "shop", action: "unregister", confirm: "shop", code: op.code() });
  assert.match(gone.ok ?? "", /mini was asked to leave it too\. shed can't be asked from here, and starts nobody more for it: a6g unregister shop there/);
  const all = await store().controls.all();
  assert.ok(all.some((c) => c.kind === "mac-withdrawn" && c.of === joins));
  // One at the step that can't be taken back isn't on the team's list yet: it leaves as soon as it's on it.
  const { othersLeave } = await import("../../server/mac-asks.ts");
  await s.factory.macFromWeb("shop", { do: "join", machine: ATTIC, name: "attic", repo: "octocat/shop", branch: "a6g/next", use: [] }, { from: "s1" });
  await store().controls.create(macSaidControl("shop", "attic", { of: (await last()).id, step: "register", problem: null }));
  const doc = await s.factory.teamDoc("shop");
  assert.ok(doc);
  assert.deepEqual(await othersLeave(doc, [], "s1", () => Promise.resolve([])), { asked: ["attic"], there: [] });
  assert.deepEqual((await last()).mac, { do: "leave", machine: ATTIC, name: "attic", stop: "now" });
  assert.deepEqual(
    all.filter((c) => c.kind === "mac" && c.mac?.do === "leave").map((c) => [c.mac?.name, c.mac?.do === "leave" && c.mac.stop]),
    [["mini", "now"]]
  );
  assert.ok(all.some((c) => c.kind === "action" && c.action === "unregister"));
});

test("what an ask waits behind on its Mac is said, for a Mac to join as for a project to start", async () => {
  const title = { title: "Deli", machineName: "attic", machine: ATTIC, repo: { create: "deli" }, goal: "x", technical: true, limits: null, use: [] };
  await s.factory.storeFor("deli").controls.create(startControl("deli", "web:s1", title));
  await join(op);
  assert.match(await panel(), /attic joining.*attic does one thing at a time, and this waits behind Deli\./);
  const { id } = await last();
  await store().controls.create(macSaidControl("shop", "attic", { of: id, step: "repository", problem: null }));
  const teams = wordsOf(await rendered(op, await import("../../app/page.tsx")));
  assert.match(teams, /Deli waiting its turn.*attic is joining shop, and does one thing at a time/);
});

test("whoever sets a team's rules reaches its Macs' limits, and whoever runs it their part in it: each only what's theirs", async () => {
  const cook = await someone("cook@host.example");
  await s.createOrganisation("acme", "Acme");
  await s.moveTeam("shop", "acme");
  await s.changeOrganisation("acme", (o) => {
    o.people = { [cook.id]: "member", [op.id]: "admin" };
    o.rights = { rules: { people: [cook.id], groups: [], two: false, since: "" } } as unknown as typeof o.rights;
  });
  try {
    await machine(op.id, MINI, "mini");
    await record("mini", "worker");
    const theirs = await panel(cook);
    assert.match(theirs, /mini builds.*Limit what it spends…/);
    assert.doesNotMatch(theirs, /Take it off the team…|Put another Mac on it|Make it the lead…/);
    const ours = await panel(op);
    assert.match(ours, /mini builds.*Take it off the team….*Put another Mac on it/);
    assert.doesNotMatch(ours, /Limit what it spends/);
    const limit = (who: Someone) => send(who, s.teamActions.machineLimitsAction, { team: "shop", name: "mini", daily: "5", weekly: "", code: who.code() });
    assert.match((await limit(op)).error ?? "", /to one named person/);
    assert.match((await limit(cook)).ok ?? "", /at most \$5 a day/);
  } finally {
    await s.moveTeam("shop", null);
  }
});

test("a limit on one Mac is a part of the budget: in its unit, beside the rest, and kept when the budget changes", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker", { formerly: ["old-mini"] });
  const limit = (more: Fields) =>
    send(op, s.teamActions.machineLimitsAction, { team: "shop", name: "mini", daily: "", weekly: "", code: op.code(), ...more });
  const now = async () => limitsOf(await controls());
  const budget = (more: Fields) =>
    send(op, s.teamActions.budgetAction, { team: "shop", unit: "usd", daily: "", weekly: "", total: "", code: op.code(), ...more });

  assert.match((await limit({})).error ?? "", /mini has no limit to take away/);
  assert.match((await limit({ weekly: "a lot" })).error ?? "", /A week's limit is dollars/);
  assert.match((await limit({ weekly: "40", daily: "$10" })).ok ?? "", /at most \$10 a day and \$40 a week on mini.*holds to it from its next run/);
  assert.deepEqual([(await now())?.machines, (await now())?.unit, (await now())?.weekly], [{ mini: { daily: 10, weekly: 40 } }, "usd", null]);
  assert.match(await panel(), /mini builds.*\$0\.00 of \$10 today · \$0\.00 of \$40 this week/);
  assert.match((await limit({ weekly: "40", daily: "10" })).error ?? "", /that is mini's limit already/);

  // The team's own budget is set, and set again: the limit stays, in the budget's unit, unless it's said that it may go.
  assert.match((await budget({ weekly: "200" })).ok ?? "", /limits on mini stay/);
  assert.deepEqual((await now())?.machines, { mini: { daily: 10, weekly: 40 } });
  assert.match((await budget({ weekly: "60", unit: "subscription" })).error ?? "", /limits on mini are in dollars.*tick/s);
  // A limit says what the budget is in, so the form's choice of that goes for nothing.
  assert.match((await limit({ weekly: "50", unit: "subscription" })).ok ?? "", /none a day and \$50 a week on mini/);
  assert.equal((await now())?.weekly, 200);
  assert.match((await limit({})).ok ?? "", /no limit of its own on mini/);
  assert.deepEqual([(await now())?.machines, (await now())?.weekly], [undefined, 200]);
  assert.match((await limit({ name: "attic", weekly: "5" })).error ?? "", /That Mac isn't on the team any more/);
  await status({ machines: null });
  assert.match((await limit({ weekly: "5" })).error ?? "", /The team's lead has an older factory/);
});

test("a Mac's own subscriptions are asked of that Mac, from those it has; the lead's stay the team's", async () => {
  await machine(op.id, MINI, "mini");
  await record("mini", "worker", { subscriptions: subscriptions("home", "work") });
  const use = (more: Fields) => send(op, s.teamActions.subscriptionsAction, { team: "shop", role: "", code: op.code(), ...more });
  assert.match((await use({ machine: MINI, use: ["spare"] })).error ?? "", /mini has no subscription named spare/);
  assert.match((await use({ machine: MINI, use: ["home", "work"] })).ok ?? "", /The team runs on home, then work on mini\. It applies it within a minute/);
  assert.deepEqual((await last()).subscriptions, { role: null, use: ["home", "work"], machine: { id: MINI, name: "mini" } });
  await record("mini", "worker", { subscriptions: { ...subscriptions("home", "work"), use: { "*": ["home"] } } });
  assert.match((await use({ machine: MINI })).ok ?? "", /^The team runs on mini's own login\./);
  assert.match((await use({ machine: STUDIO, use: ["spare"] })).ok ?? "", /The team runs on spare\./);
  assert.deepEqual((await last()).subscriptions, { role: null, use: ["spare"] });
});
