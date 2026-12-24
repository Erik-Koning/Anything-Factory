// Who's emailed about an ask that takes a second person's yes (server/notifier.ts), over the site's own actions: those who
// may answer it once it waits, and whoever asked when it's refused or runs out, as each of them chose.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Right } from "../../../lib/tasks/organisation.ts";
import { as, closeSite, mail, send, site, type Site, someone, type Someone, teamAt, viewerOf } from "../site.ts";

let s: Site;
let ann: Someone, bob: Someone, cat: Someone, dan: Someone;
let notifyOnce: (now?: Date) => Promise<unknown>;
before(async () => {
  s = await site();
  await someone("op@host.example", { admin: true });
  [ann, bob, cat, dan] = await Promise.all([
    someone("ann@acme.example"),
    someone("bob@acme.example"),
    someone("cat@acme.example"),
    someone("dan@acme.example"),
  ]);
  await teamAt("shop");
  await teamAt("deli");
  await s.createOrganisation("acme", "Acme");
  await s.moveTeam("shop", "acme");
  await s.changeOrganisation("acme", (o) => {
    o.people = { [ann.id]: "admin", [bob.id]: "admin", [cat.id]: "member", [dan.id]: "member" };
    o.rights = Object.fromEntries((["rules"] as Right[]).map((right) => [right, { people: [ann.id, bob.id, cat.id], groups: [], two: true, since: "" }]));
  });
  ({ notifyOnce } = await import("../../server/notifier.ts"));
  // The first look has no news.
  await notifyOnce();
});
beforeEach(() => void mail.splice(0));
after(closeSite);

const budget = (daily: string) => send(ann, s.teamActions.budgetAction, { team: "shop", unit: "usd", daily, weekly: "", total: "", code: ann.code() });
const sent = () => mail.filter((m) => /Your yes|Refused|Ran out/.test(m.subject)).map((m) => [m.to, m.subject] as const);
const only = async () => {
  const [ask] = await as(bob, async () => s.approvals.asksFor(await viewerOf(bob)));
  return ask ?? assert.fail("nothing waits");
};

test("those who may agree are emailed once it waits, and whoever asked when it's refused", async () => {
  assert.match((await budget("500")).ok ?? "", /^Asked/);
  await notifyOnce();
  assert.deepEqual(
    sent()
      .map(([to]) => to)
      .sort(),
    ["bob@acme.example", "cat@acme.example"],
    "not whoever asked, not one who holds nothing, not the installation's admin, who isn't named"
  );
  const said = mail.find((m) => m.to === "bob@acme.example");
  assert.match(said?.subject ?? "", /^\[shop\] Your yes is needed: set the budget/);
  assert.match(said?.text ?? "", /ann asked for this, and it takes a second person/);
  assert.match(said?.text ?? "", /See it under Approvals: \S+\/approvals/);
  await notifyOnce();
  assert.equal(sent().length, 2, "each is told once");

  mail.splice(0);
  assert.ok((await send(bob, s.approvalActions.dropAction, { id: (await only()).id })).ok);
  await notifyOnce();
  assert.equal(sent().length, 1);
  assert.match(String(sent()[0]), /^ann@acme\.example,\[shop\] Refused: set the budget/);
});

test("whoever asked is emailed when nobody answers in time, and nobody when they take it back themselves", async () => {
  await budget("600");
  // Now, not a while ago: what ended before the notifier's first look is no news.
  await s
    .authDb()
    .collection("approvals")
    .updateOne({ state: "waiting" }, { $set: { expiresAt: new Date() } });
  await notifyOnce();
  assert.equal(sent().length, 1);
  assert.match(String(sent()[0]), /^ann@acme\.example,\[shop\] Ran out: set the budget/);

  mail.splice(0);
  await budget("700");
  assert.ok((await send(ann, s.approvalActions.dropAction, { id: (await only()).id })).ok);
  await notifyOnce();
  assert.deepEqual(sent(), []);
});

test("it's theirs to choose, and only those it could reach are asked", async () => {
  const { saveNotificationsAction } = await import("../../app/account/notifications/actions.ts");
  const { EVENT_KINDS } = await import("../../server/events.ts");
  const kinds = Object.fromEntries(EVENT_KINDS.filter((k) => k !== "approval").map((k) => [`mode-${k}`, "off"]));
  const save = (who: Someone, more = {}) => send(who, saveNotificationsAction, { ...kinds, hour: "8", timeZone: "UTC", team: "shop", ...more });
  // Dan may agree to nothing, so his page doesn't ask; Cat's does.
  assert.ok((await save(dan)).ok);
  assert.match((await save(cat)).error ?? "", /Choose how you hear/);
  assert.ok((await save(cat, { "mode-approval": "off" })).ok);
  await budget("800");
  await notifyOnce();
  assert.deepEqual(
    sent().map(([to]) => to),
    ["bob@acme.example"]
  );
});
