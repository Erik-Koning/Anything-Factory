// What the site knows of an audit trail that nobody who can write the task graphs' database can take from it: the last
// entry it saw, how far it let go, and whose part of a team's trail is whose. The trails here are changed as a machine
// with that database's credentials could, hashes made good again and all.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { entryHash, organisationChain, trailEvent, type TrailEntry } from "../../../lib/tasks/trail.ts";
import { as, closeSite, type Fields, page, send, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone, ann: Someone, ben: Someone;
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  ann = await someone("ann@acme.example");
  ben = await someone("ben@beta.example");
  await s.createOrganisation("acme", "Acme");
  await s.createOrganisation("beta", "Beta");
  await s.changeOrganisation("acme", (o) => void (o.people = { [ann.id]: "admin" }));
  await s.changeOrganisation("beta", (o) => void (o.people = { [ben.id]: "admin" }));
});
after(closeSite);

const days = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString();
// `n` things done to a team, a day apart, up to `until` days ago.
async function done(team: string, n: number, until = 0, does = "task.moved"): Promise<void> {
  const trail = s.trail.trailOf(team);
  for (let i = n; i > 0; i--) await trail.append([trailEvent({ who: `person:${ann.id}`, where: "site", does, target: `#${i}` }, days(until + i))]);
}
const teamIn = async (team: string, organisation: string): Promise<void> => {
  await teamAt(team);
  await s.moveTeam(team, organisation);
};
const check = async (of: string, who = ann, org = "acme") => {
  const { checkTrailAction } = await import("../../app/organisation/[org]/audit/actions.ts");
  return send(who, checkTrailAction, { org, of });
};
type Stored = TrailEntry & { _id: string };
const entries = () => s.graphDb().collection<Stored>("trail");
const heads = () => s.graphDb().collection<{ _id: string; seq: number; hash: string; from?: number }>("trail_heads");
// Entries `from` to `to` written anew, those after them gone, and every hash made to match, the head's too.
async function rewrite(chain: string, from: number, to: number): Promise<void> {
  let prev = (await entries().findOne({ chain, seq: from - 1 }))?.hash ?? "";
  for (let seq = from; seq <= to; seq++) {
    const { _id, ...was } = (await entries().findOne({ chain, seq })) ?? assert.fail(`no entry ${seq}`);
    const entry = { ...was, detail: "nothing to see", prev };
    entry.hash = prev = entryHash(entry);
    await entries().replaceOne({ _id }, entry);
  }
  await entries().deleteMany({ chain, seq: { $gt: to } });
  await heads().updateOne({ _id: chain }, { $set: { seq: to, hash: prev } });
}

test("a trail rewritten, its end cut off, is found, and stays found however much is written after it", async () => {
  await teamIn("shop", "acme");
  await done("shop", 8);
  // The site saw its last entry as it was written: by one of its own, not by a check.
  const { audit } = await import("../../server/audit.ts");
  await audit({ action: "team.paused", outcome: "ok", userId: ann.id, email: ann.email, team: "shop", ip: null, userAgent: null });
  await s.trail.trailWritten();
  await rewrite("shop", 5, 7);
  for (const again of ["once", "and again: a check that failed moves nothing"])
    assert.match((await check("shop")).error ?? "", /It ends at entry 7, and the site has seen entry 9/, again);
  for (let i = 0; i < 4; i++)
    await audit({ action: "team.paused", outcome: "ok", userId: ann.id, email: ann.email, team: "shop", ip: null, userAgent: null });
  await s.trail.trailWritten();
  assert.match((await check("shop")).error ?? "", /entry 9 /i, "long after, and by the entry it was");
});

test("what each change was is in the organisation's trail, whoever it names by their account's id, and its page says who they are", async () => {
  const bea = await someone("bea@acme.example");
  await teamIn("shoes", "acme");
  await s.changeOrganisation("acme", (o) => {
    o.people[bea.id] = "member";
    o.groups = { rel: { name: "Releases", people: [bea.id], teams: [], role: null, budget: null } };
  });
  const { trailWritten, trailOf } = s.trail;
  await trailWritten();
  const start = (await trailOf(organisationChain("acme")).head())?.seq ?? 0;
  const ask = (action: Parameters<typeof send>[1], fields: Fields) => send(ann, action, { org: "acme", code: ann.code(), ...fields });
  const { lockAction } = await import("../../app/organisation/[org]/rules/actions.ts");
  const { groupBudgetAction } = await import("../../app/organisation/[org]/spend/actions.ts");
  for (const done of [
    await ask(s.organisationActions.personAction, { userId: bea.id, role: "contributor" }),
    await ask(s.organisationActions.groupAction, { move: "save", group: "rel", name: "Bea's people", role: "member", team: "shoes" }),
    await ask(s.accessActions.rightAction, { right: "rules", person: [ann.id, bea.id], group: "rel", two: "yes" }),
    await ask(lockAction, { pick: "budget.daily", value: "50", why: "Bea said so, on 555 0100" }),
    await ask(groupBudgetAction, { group: "rel", daily: "20", weekly: "" }),
    await ask(s.organisationActions.renameAction, { name: "Acme Stores" }),
  ])
    assert.ok(done.ok, JSON.stringify(done));
  await trailWritten();
  const both = `person:${ann.id}, person:${bea.id}`;
  const all = (await trailOf(organisationChain("acme")).read(start + 1, start + 100)).filter((e) => e.does !== "organisation.changed");
  assert.deepEqual(
    all.map((e) => [e.does, e.target, e.detail]),
    [
      ["organisation.person", `person:${bea.id}`, "member → contributor"],
      ["organisation.group", "rel", "changed: teams shoes; role member"],
      ["organisation.right", "rules", `group rel, ${both}, two people`],
      ["organisation.rule", "budget.daily", all[3]?.detail],
      ["organisation.budget", "rel", "$20 a day; teams wait to be resumed"],
      ["organisation.renamed", "acme", "Acme → Acme Stores"],
    ]
  );
  assert.match(all[3]?.detail ?? "", /\$50/);
  assert.doesNotMatch(JSON.stringify(all), /@|555 0100|Bea/, "nobody's address, name or own words");
  const audit = await import("../../app/organisation/[org]/audit/page.tsx");
  const words = wordsOf(await page(ann, audit, { params: Promise.resolve({ org: "acme" }), searchParams: Promise.resolve({}) }));
  assert.match(words, /Who holds a right changed .*?ann@acme\.example → rules · group rel, ann@acme\.example, bea@acme\.example, two people/);
  assert.match((await check("")).ok ?? "", /./);
  await s.moveTeam("shoes", null);
  await s.changeOrganisation("acme", (o) => {
    o.people = { [ann.id]: "admin" };
    Object.assign(o, { groups: {}, rights: {}, locks: {}, name: "Acme" });
  });
});

test("a forged word that the site let go of the start hides nothing", async () => {
  await teamIn("news", "acme");
  await done("news", 20);
  assert.ok((await check("news")).ok);
  // As the site's own word has it, to the letter.
  await s.trail.trailOf("news").append([trailEvent({ who: "code:site", where: "site", does: "trail.let-go", target: "1-15", after: (await entries().findOne({ chain: "news", seq: 15 }))?.hash ?? "", detail: "older than 30 days" })]); // prettier-ignore
  await entries().deleteMany({ chain: "news", seq: { $lte: 15 } });
  await heads().updateOne({ _id: "news" }, { $set: { from: 16 } });
  assert.match((await check("news")).error ?? "", /15|let go/);
});

test("what's older than it keeps goes once a day, though one entry says it's from years ahead or behind", async () => {
  await teamIn("cafe", "acme");
  const trail = s.trail.trailOf("cafe");
  await done("cafe", 5, 100);
  // A machine whose clock is wrong, among them.
  await trail.append([{ ...trailEvent({ who: "person:x", where: "machine:odd", does: "task.moved" }), at: "2099-01-01T00:00:00.000Z" }]);
  await done("cafe", 5, 60);
  await done("cafe", 2, 35);
  await done("cafe", 5);
  await s.changeOrganisation("acme", (o) => void (o.retention.trailDays = 45));
  const now = new Date();
  assert.ok((await s.trail.letGoOnce(now)) > 0);
  const left = (await trail.read(1, 1000)).filter((e) => e.does === "task.moved");
  assert.equal(left.length, 7, JSON.stringify(left.map((e) => e.at)));
  assert.ok(left.every((e) => e.at > days(46) && e.at < now.toISOString()));
  assert.equal((await check("cafe")).error, undefined);
  // Once a day: what has grown too old since waits for tomorrow, whichever container asks.
  await s.changeOrganisation("acme", (o) => void (o.retention.trailDays = 30));
  assert.equal((await Promise.all([1, 2, 3].map(() => s.trail.letGoOnce(now)))).join(), "0,0,0");
  assert.ok((await s.trail.letGoOnce(new Date(now.getTime() + 86_400_000))) >= 2);
  await s.changeOrganisation("acme", (o) => void (o.retention.trailDays = null));
});

test("a moved team's trail from before stays with the organisation it had; the new one has what came after", async () => {
  await teamIn("bakery", "acme");
  await done("bakery", 3, 0, "team.renamed");
  await s.moveTeam("bakery", "beta");
  await done("bakery", 2, 0, "team.revived");
  const [part] = await s.trail.partsKept((await s.organisationsNow()).find((o) => o.id === "acme") ?? assert.fail());
  assert.ok(part && part.team === "bakery");
  const audit = await import("../../app/organisation/[org]/audit/page.tsx");
  const { GET } = await import("../../app/organisation/[org]/audit/export/route.ts");
  const readBy = async (who: Someone, org: string, of: string) => {
    const words = wordsOf(await page(who, audit, { params: Promise.resolve({ org }), searchParams: Promise.resolve({ of }) }));
    const response = await as(who, () => GET(new Request(`http://localhost:3100/x?of=${of}`), { params: Promise.resolve({ org }) }));
    return { words, file: response.status === 200 ? await response.text() : response.status };
  };
  const old = await readBy(ann, "acme", part.of);
  const now = await readBy(ben, "beta", "bakery");
  assert.equal(String(old.file).match(/team\.renamed/g)?.length, 3);
  assert.doesNotMatch(String(old.file), /team\.revived/);
  assert.equal(String(now.file).match(/team\.revived/g)?.length, 2);
  assert.doesNotMatch(String(now.file), /team\.renamed/, "what was done there before isn't Beta's to read");
  const { doneWords } = await import("../../server/trail-words.ts");
  assert.ok(old.words.includes(doneWords("team.renamed")) && !old.words.includes(doneWords("team.revived")));
  assert.ok(now.words.includes(doneWords("team.revived")) && !now.words.includes(doneWords("team.renamed")));
  await assert.rejects(readBy(ben, "beta", part.of), /NOT_FOUND/);
  await assert.rejects(readBy(ann, "acme", "bakery"), /NOT_FOUND/);
  assert.match((await check(part.of, ben, "beta")).error ?? "", /No such trail/);
  // Each checks its own, and a copy of either stands by itself.
  assert.ok((await check(part.of)).ok);
  assert.ok((await check("bakery", ben, "beta")).ok);
  const { checkExport } = await import("../../../lib/tasks/trail.ts");
  for (const { file } of [old, now]) assert.deepEqual(checkExport(String(file)).problems, []);
  // What's changed in one's part is that one's to hear.
  const [first] = await entries().find({ chain: "bakery", does: "team.renamed" }).toArray();
  await entries().updateOne({ _id: first?._id ?? "" }, { $set: { who: "person:somebody-else" } });
  assert.ok((await check(part.of)).error);
  assert.ok((await check("bakery", ben, "beta")).ok);
  await entries().updateOne({ _id: first?._id ?? "" }, { $set: { who: first?.who ?? "" } });
});

test("each part goes by the days of the organisation it was written in", async () => {
  await teamIn("depot", "acme");
  await done("depot", 3, 100, "team.renamed");
  await s.moveTeam("depot", "beta");
  await s.changeOrganisation("beta", (o) => void (o.retention.trailDays = 30));
  await s.authDb().collection("trail_let_go").deleteMany({});
  await s.trail.letGoOnce();
  const left = async () => (await s.trail.trailOf("depot").read(1, 1000)).filter((e) => e.does === "team.renamed").length;
  assert.equal(await left(), 3, "Acme keeps its own for good");
  await s.changeOrganisation("acme", (o) => void (o.retention.trailDays = 30));
  await s.authDb().collection("trail_let_go").deleteMany({});
  await s.trail.letGoOnce();
  assert.equal(await left(), 0);
  await s.changeOrganisation("acme", (o) => void (o.retention.trailDays = null));
  assert.equal((await check("depot", ben, "beta")).error, undefined);
});

test("a deleted organisation's part of a trail is nobody's, a later one of its name included", async () => {
  await s.createOrganisation("gone", "Gone");
  await teamIn("mill", "gone");
  await done("mill", 2, 0, "team.renamed");
  await s.moveTeam("mill", "beta");
  assert.ok((await send(op, s.dataActions.deleteOrganisationAction, { org: "gone", confirm: "gone", code: op.code() })).redirected);
  await s.createOrganisation("gone", "Gone again");
  const gone = (await s.organisationsNow()).find((o) => o.id === "gone") ?? assert.fail();
  assert.deepEqual(await s.trail.partsKept(gone), []);
  await s.trail.trailWritten();
  const its = await s.trail.trailOf(organisationChain("gone")).read(1, 1000);
  assert.deepEqual(
    its.map((e) => [e.seq, e.does]),
    [[1, "organisation.kept"]],
    "nor is the old one's own trail"
  );
});
