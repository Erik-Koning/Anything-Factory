// A team's own checks and schedules changed from its map's page (lib/tasks/map-own.ts), through the site's own action: the
// ask its Mac is sent, what a second person is shown of it, and what a Mac from before this still shows.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { loadTeam } from "../../../lib/config.ts";
import { mapView } from "../../../lib/maps.ts";
import type { MapView } from "../../../lib/tasks/map.ts";
import { closeSite, page, send, site, type Site, someone, type Someone, teamAt, wordsOf } from "../site.ts";

let s: Site;
let op: Someone;
let view: MapView;
const dir = mkdtempSync(join(tmpdir(), "a6g-map-own-"));
before(async () => {
  mkdirSync(join(dir, ".a6g"));
  const roles = { planner: {}, builder: {}, reviewer: {} };
  const team = { name: "shop", title: "Shop", owner: "op@example.com", branch: "a6g/next", board: "tasks", roles, gate: { full: "true", quick: "true" } };
  writeFileSync(join(dir, ".a6g", "team.json"), JSON.stringify(team));
  const licences = { title: "Licences", before: "merging", do: ["ask operator"], when: { path: ["package.json"] }, brief: "Any new one?" };
  writeFileSync(join(dir, ".a6g", "handoffs.json"), JSON.stringify({ checks: { licences } }));
  view = mapView(dir, join(dir, ".a6g", "run"), loadTeam(dir, { strict: false }));
  s = await site();
  op = await someone("op@host.example", { admin: true });
  const status = { at: new Date().toISOString(), state: "active", planner: "running", members: {}, held: {} };
  await teamAt("shop", { status: { ...status, map: view } });
  const { own: _own, ...earlier } = view;
  await teamAt("cafe", { status: { ...status, map: earlier } });
});
after(async () => {
  rmSync(dir, { recursive: true, force: true });
  await closeSite();
});

const save = (team: string, ask: object, more = {}) =>
  send(op, s.teamActions.mapAction, { team, ask: JSON.stringify({ base: view.hash, ...ask }), code: op.code(), ...more });
const words = { title: "Legal words", before: "merging", do: "ask operator", path: ["terms/"] };

test("one is asked of the team's Mac with a code, in words that say all it does", async () => {
  assert.match((await save("shop", { checks: { words } }, { code: "000000" })).error ?? "", /code/i);
  assert.match((await save("shop", { checks: { words: { ...words, do: "run rm" } } })).error ?? "", /from what this team has/);
  assert.deepEqual(await s.factory.storeFor("shop").controls.all(), []);
  const done = await save("shop", { checks: { words, licences: null } });
  assert.match(
    done.ok ?? "",
    /^Asked: Add the check "Legal words": before work merges, ask you, only for files under terms\/; Take away the check "Licences"\./
  );
  const [control] = await s.factory.storeFor("shop").controls.all();
  assert.deepEqual(control?.map, { base: view.hash, checks: { words: { add: true, ...words }, licences: null } });
  assert.ok(control?.sig, "signed, as its Mac asks for");
});

test("the page has them to change, and says which files hold what isn't typed here; an earlier Mac's are only shown", async () => {
  const { MapForm } = await import("../../components/map-form.tsx");
  const form = await page(op, { default: async () => createElement(MapForm, { team: "shop", view, closed: null }) }, {});
  assert.match(wordsOf(form), /This team's own checks .*Licences Before work merges: ask you, only for files under package\.json\. Any new one\? Change/);
  assert.match(wordsOf(form), /a step's command is in \.a6g\/handoffs\.json , under steps , and a role's instructions are in \.a6g\/roles\//);
  assert.match(form, /<option value="start reviewer">start the reviewer<\/option>/);
  const mapPage = await import("../../app/t/[team]/map/page.tsx");
  const earlier = wordsOf(await page(op, mapPage as never, { params: Promise.resolve({ team: "cafe" }) }));
  assert.match(
    earlier,
    /This team's own checks and schedules Licences : Before it's merged: ask you, only for files under package\.json .*changed on the team's Mac/
  );
  assert.doesNotMatch(earlier, /Add a check/);
  assert.match((await save("cafe", { checks: { words } })).error ?? "", /takes no change to these from here/);
});
