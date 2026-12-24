// A team whose Mac runs a factory version from before organisations, in one: what this site asks of it still reaches it,
// and nobody's told it's held to what it can't read.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { newTask } from "../../../lib/tasks/model.ts";
import { signedBy, signedPart } from "../../../lib/tasks/signed.ts";
import { as, closeSite, page, send, site, type Site, someone, type Someone, teamAt, viewerOf, wordsOf } from "../site.ts";

let s: Site;
let op: Someone, ann: Someone, bob: Someone;
const status = (more: Record<string, unknown> = {}) => ({ at: new Date().toISOString(), factory: "0.8.37", untilReset: true, ...more });
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  [ann, bob] = await Promise.all([someone("ann@acme.example"), someone("bob@acme.example")]);
  await teamAt("shop", { title: "Shop", operator: { technical: true }, status: status() });
  await teamAt("cafe", { title: "Cafe", operator: { technical: true } });
  await s.createOrganisation("acme", "Acme");
  await s.moveTeam("shop", "acme");
  await s.moveTeam("cafe", "acme");
  await s.changeOrganisation("acme", (o) => {
    o.people = { [ann.id]: "admin", [bob.id]: "admin" };
    o.rights = { allow: { people: [ann.id, bob.id], groups: [], two: true, since: "" } };
    o.locks = { "policies.deploy": { value: "deny", why: "one person puts it live" } };
  });
});
after(closeSite);

const SHA = "a".repeat(40);
async function allowed(team: string) {
  const store = s.factory.storeFor(team);
  const task = await store.tasks.create(
    newTask({
      ...{ team, title: "Cap the refunds", body: "It drops a test.", kind: "feature", status: "question", by: "planner" },
      ask: { question: "May it check less?", options: ["Yes", "No"], recommendation: null, because: null, allow: { branch: "a6g/b1-cap", sha: SHA } },
    } as never)
  );
  const fields = {
    team,
    id: task.id,
    branch: "a6g/b1-cap",
    sha: SHA,
    why: "the test was wrong",
    version: String(task.version),
    seen: String(task.version),
  };
  const asked = await send(ann, s.teamActions.allowAction, { ...fields, code: ann.code() });
  assert.match(asked.ok ?? asked.error ?? "", /^Asked: /);
  const [ask] = await as(bob, async () => s.approvals.asksFor(await viewerOf(bob)));
  const agreed = await send(bob, s.approvalActions.agreeAction, { id: ask?.id ?? "", code: bob.code() });
  assert.ok(agreed.ok, agreed.error ?? "");
  const [control] = (await store.controls.all()).filter((c) => c.action === "allow");
  return control ?? assert.fail("nothing was asked of its Mac");
}

describe("what two people agreed to, for a Mac", () => {
  test("from before organisations is signed as that version reads it; a newer one is told whose yes it is", async () => {
    const { controlPublicKey } = await import("../../server/control-key.ts");
    const old = await allowed("shop");
    // What 0.8.37 checks the signature against: the ask's own fields, and nothing of who agreed.
    assert.equal((JSON.parse(signedPart({ ...old, approvals: [] }) ?? "[]") as unknown[]).length, 8);
    assert.ok(signedBy({ ...old, approvals: [] } as never, controlPublicKey()));
    assert.equal(old.approvals, undefined);
    const read = await allowed("cafe");
    assert.deepEqual(
      read.approvals?.map((a) => a.person),
      [ann.id, bob.id]
    );
    assert.ok(signedBy(read, controlPublicKey()));
  });
});

describe("the pages that say what holds its teams", () => {
  const org = { params: Promise.resolve({ org: "acme" }) };
  test("name one whose Mac can't read it yet, and no other", async () => {
    const rules = wordsOf(await page(op, await import("../../app/organisation/[org]/rules/page.tsx"), org));
    assert.match(rules, /Shop isn't held to these yet: its Mac runs a factory version from before this\. Upgrade it first\./);
    const access = wordsOf(await page(op, await import("../../app/organisation/[org]/access/page.tsx"), org));
    assert.match(access, /Shop: this site holds everyone to it, but the team's Mac doesn't check it again yet/);
    assert.doesNotMatch(rules + access, /Cafe/);
  });

  test("say so as a rule is locked, and on the team's own settings", async () => {
    const { lockAction } = await import("../../app/organisation/[org]/rules/actions.ts");
    const lock = { org: "acme", pick: "policies.publish=deny", why: "nothing goes out by itself" };
    assert.match((await send(ann, lockAction, { ...lock, code: ann.code() })).ok ?? "", /within a minute, but Shop isn't held to it yet/);
    const { LockedRules } = await import("../../components/locked-rules.tsx");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const organisation = await s.organisation("acme");
    const teams = await s.factory.allTeams();
    const said = (name: string) => wordsOf(renderToStaticMarkup(LockedRules({ team: teams.find((t) => t.name === name) ?? assert.fail(), organisation })));
    assert.match(said("shop"), /It isn't held to them yet: its Mac runs a factory version from before this/);
    assert.doesNotMatch(said("cafe"), /isn't held/);
  });
});
