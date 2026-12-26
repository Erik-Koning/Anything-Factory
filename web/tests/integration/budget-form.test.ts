// The budget's form on a team's settings, sent as its admin's browser sends it (tests/site.ts): what becomes of
// the limits on single subscriptions and single Macs, which are set elsewhere (a6g budget --account, the team's Macs on its
// overview) and which the form shows.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { budgetControl, limitsOf, type Limits } from "../../../lib/tasks/controls.ts";
import { closeSite, type Fields, page, send, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
before(async () => {
  s = await site();
  op = await someone("op@host.example", { admin: true });
  await teamAt("shop");
});
after(closeSite);

const store = () => s.factory.storeFor("shop");
const now = async (): Promise<Limits | null> => limitsOf(await store().controls.all());
const budget = (more: Fields) =>
  send(op, s.teamActions.budgetAction, { team: "shop", unit: "subscription", daily: "", weekly: "", total: "", code: op.code(), ...more });
const form = async () => {
  const [{ BudgetForm }, limits] = [await import("../../components/spend-panel.tsx"), await now()];
  return page(op, { default: async () => createElement(BudgetForm, { team: "shop", limits, week: null }) }, {});
};
const accounts = { work: { daily: null, weekly: 40, total: null }, home: { daily: 5, weekly: null, total: null } };

test("limits on single Macs are there beside them, and stay and go as they do", async () => {
  const machines = { mini: { daily: 10, weekly: null } };
  const set = async (more: Partial<Limits>) =>
    store().controls.create(
      budgetControl("shop", "operator", { daily: null, weekly: 80, total: null, since: "2026-12-01T00:00:00.000Z", autoResume: false, unit: "usd", ...more }) // prettier-ignore
    );
  await set({ machines });
  const alone = wordsOf(await form());
  assert.match(alone, /On single Macs On the Mac mini ?: \$10 a day At one on a Mac, that Mac starts nobody more/);
  assert.doesNotMatch(alone, /--account/);
  await set({ machines, accounts });
  assert.match(wordsOf(await form()), /On single subscriptions and Macs On work ?: \$40 a week/);
  assert.match((await budget({ unit: "usd", weekly: "90" })).ok ?? "", /limits on work, home and mini stay/);
  assert.match((await budget({ unit: "subscription", weekly: "60", dropAccounts: "yes" })).ok ?? "", /limits on work, home and mini are gone/);
  assert.deepEqual([(await now())?.machines, (await now())?.accounts], [undefined, undefined]);
});

test("limits on single subscriptions are on the form, stay while the budget's unit does, and go only when that's said", async () => {
  await store().controls.create(
    budgetControl("shop", "operator", {
      daily: null,
      weekly: 80,
      total: null,
      since: "2026-12-01T00:00:00.000Z",
      autoResume: false,
      unit: "subscription",
      accounts,
    })
  );
  const shown = wordsOf(await form());
  assert.match(shown, /On work ?: 40% a week/);
  assert.match(shown, /On home ?: 5% a day/);

  // The budget itself cleared: the team's limits on each subscription aren't its budget, and stay.
  assert.match((await budget({})).ok ?? "", /no budget.*limits on work and home stay/);
  assert.deepEqual([(await now())?.weekly, (await now())?.accounts], [null, accounts]);
  assert.match((await budget({ weekly: "60" })).ok ?? "", /limits on work and home stay/);
  assert.deepEqual([(await now())?.weekly, (await now())?.accounts], [60, accounts]);

  // Counted in percent, they can't go on beside a budget in dollars: said before anything changes, never done unasked.
  const refused = await budget({ unit: "usd", weekly: "200" });
  assert.match(refused.error ?? "", /limits on work and home are in percent.*tick/s);
  assert.deepEqual([(await now())?.unit, (await now())?.accounts], ["subscription", accounts]);
  const changed = await budget({ unit: "usd", weekly: "200", dropAccounts: "yes" });
  assert.match(changed.ok ?? "", /\$200 a week.*limits on work and home are gone/);
  assert.deepEqual([(await now())?.unit, (await now())?.weekly, (await now())?.accounts], ["usd", 200, undefined]);
  // None left: nothing is said of them.
  assert.doesNotMatch(wordsOf(await form()), /single subscriptions/);
  assert.doesNotMatch((await budget({ unit: "subscription", weekly: "60" })).ok ?? "", /limits on/);
});
