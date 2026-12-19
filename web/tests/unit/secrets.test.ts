// Which Mac a team's secret is sealed to (server/secrets.ts leadFrom): the one machine whose report says it leads the
// team in Mongo, linked to an admin's account, with a key. Anything else says why, and seals to nobody.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MachineTeam } from "../../../lib/fleet.ts";
import type { TeamRole } from "../../server/access.ts";
import type { Machine } from "../../server/machines.ts";
import { leadFrom } from "../../server/secrets.ts";

const key = { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0" } as const;
const runs = (part: MachineTeam["part"], store: MachineTeam["store"] = "mongo"): MachineTeam => ({
  name: "shop",
  title: "Shop",
  part,
  store,
  home: "~/code/shop",
  factory: "0.8.35",
  state: "active",
  planner: null,
  members: {},
});
const machine = (name: string, userId: string, teams: MachineTeam[], sealKey: Machine["sealKey"] = { ...key }): Machine => ({
  id: `m${name}`,
  userId,
  name,
  linkedAt: "2026-12-01T00:00:00Z",
  lastIp: null,
  factory: "0.8.35",
  teams,
  projects: null,
  canStart: false,
  sealKey,
  health: null,
  at: "2026-12-19T00:00:00Z",
});
const owners = new Map<string, { admin: boolean; teams: Record<string, TeamRole> }>([
  ["olive", { admin: true, teams: {} }],
  ["morgan", { admin: false, teams: { shop: "member" } }],
  ["blake", { admin: false, teams: { blog: "member" } }],
]);

test("the one lead, an admin's, with a key, is sealed to; a worker beside it doesn't count", () => {
  const studio = machine("studio", "olive", [runs("lead")]);
  const { machine: lead, problem } = leadFrom([studio, machine("attic", "morgan", [runs("worker")])], owners, "shop");
  assert.equal(problem, null);
  assert.equal(lead?.name, "studio");
});

test("no lead, a lead in files, two leads, a member's lead or one without a key: each says why", () => {
  assert.match(leadFrom([machine("attic", "olive", [runs("worker")])], owners, "shop").problem ?? "", /No Mac linked to this site says it leads/);
  assert.match(leadFrom([machine("studio", "olive", [runs("lead", "files")])], owners, "shop").problem ?? "", /No Mac linked/);
  assert.match(
    leadFrom([machine("studio", "olive", [runs("lead")]), machine("laptop", "morgan", [runs("lead")])], owners, "shop").problem ?? "",
    /laptop and studio both say they lead the team/
  );
  assert.match(leadFrom([machine("laptop", "morgan", [runs("lead")])], owners, "shop").problem ?? "", /linked to a member's account, not an admin's/);
  assert.match(leadFrom([machine("studio", "olive", [runs("lead")], null)], owners, "shop").problem ?? "", /factory 0\.8\.35, which can't take a secret/);
  // Someone on another team only says their Mac leads this one: it isn't counted at all.
  const { machine: lead, problem } = leadFrom([machine("studio", "olive", [runs("lead")]), machine("kiosk", "blake", [runs("lead")])], owners, "shop");
  assert.equal(problem, null);
  assert.equal(lead?.name, "studio");
});
