// a6g config (lib/explain.ts): what a setting is, where it was set and what else it can be.
import { a6g, baseTeam, makeRepo } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { explain, ownSettings, settingsLike } from "../lib/explain.ts";
import { ROOT } from "./helpers.ts";

const teamWith = (handoffs?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  loadTeam(
    makeRepo(
      baseTeam({ board: "tasks", approval: { mode: "full" }, watchdog: { tickEvery: "3h" }, ...more }),
      handoffs ? { ".a6g/handoffs.json": handoffs } : {}
    )
  );

describe("a setting explained", () => {
  test("team.json's: its value in force, whether the team or the factory set it, and what it can be", () => {
    const team = teamWith();
    const mode = explain("approval.mode", team);
    assert.deepEqual([mode?.value, mode?.from, mode?.can], ["operator", "this team's .a6g/team.json", "operator, thresholds, full"]);
    assert.equal(mode?.written, "full", "with no approver on the team, every proposal is the operator's");
    assert.equal(Object.hasOwn(explain("name", team) ?? {}, "written"), false);
    assert.match(mode?.says ?? "", /Who approves the planner's proposals/);
    const size = explain("approval.maxSize", team);
    assert.deepEqual([size?.from, size?.can], ["the factory's default", "S, M, L, XL"]);
    assert.ok(size?.value, "the factory's own value");
    assert.equal(explain("watchdog.tickEvery", team)?.value, "3h");
    assert.match(String(explain("watchdog.stuckAfter", team)?.value), /^\d+m$/, "the default, kept in minutes");
    const group = explain("approval", team);
    assert.match(group?.from ?? "", /team\.json, with the factory's defaults/);
    assert.ok(group?.under.includes("approval.findings"));
    assert.equal(explain("approval.colour", team), null);
    assert.equal(explain("nothing.here", team), null);
  });

  test("the map's: the pack, or the team over it, said by the value and not by the entry", () => {
    const team = teamWith({ extends: "flow", mode: "on", handoffs: { merge: { unless: { risk: ["medium", "high"] } } } });
    const from = (name: string) => [explain(name, team)?.value, explain(name, team)?.from];
    assert.deepEqual(from("handoffs.mode"), ["on", "this team's .a6g/handoffs.json"]);
    assert.deepEqual(from("handoffs.extends"), ["flow", "this team's .a6g/handoffs.json"]);
    assert.deepEqual(
      [explain("handoffs.extends", teamWith())?.value, explain("handoffs.extends", teamWith())?.from],
      ["classic", "the factory's default"]
    );
    assert.deepEqual(from("handoffs.merge.by"), ["code", "the flow pack"]);
    assert.deepEqual(from("handoffs.merge.unless.risk"), [["medium", "high"], "this team's .a6g/handoffs.json"]);
    assert.deepEqual(from("handoffs.merge.title")[1], "the classic pack");
    assert.match(explain("handoffs.merge", team)?.from ?? "", /classic pack.*flow pack.*this team's/);
    assert.deepEqual([explain("handoffs.merge.by", team)?.can, explain("handoffs.approve.by", team)?.can], ["code, planner", "approver, operator"]);
    assert.equal(explain("handoffs.nobody", team), null);
    assert.equal(explain("handoffs.nobody.by", team), null, "a hand-off the map hasn't got has no settings");
    assert.equal(explain("steps.a11y", team), null);
  });

  test("a word finds the settings whose names hold it", () => {
    const team = teamWith({ extends: "flow" });
    assert.ok(settingsLike("max rounds", team).includes("review.maxRounds"));
    assert.ok(settingsLike("merge", team).includes("handoffs.merge"));
    assert.deepEqual(settingsLike("zebra", team), []);
  });

  test("what the team's own files set is listed, by file", () => {
    const own = ownSettings(teamWith({ extends: "flow", mode: "shadow", handoffs: { merge: { by: "planner" } } }));
    assert.deepEqual(own[1], { file: ".a6g/handoffs.json", settings: ["handoffs.extends", "handoffs.mode", "handoffs.merge.by"] });
    assert.ok(own[0]?.settings.includes("approval.mode"));
  });

  test("every setting the schema names explains itself, on a team that sets none of them", () => {
    const team = teamWith({ extends: "regulated" });
    for (const name of settingsLike("", team)) {
      const found = explain(name, team);
      assert.ok(found, name);
      assert.ok(found.can || found.under.length || found.value !== undefined, `${name} says nothing of itself`);
    }
  });

  test("the command prints it, and one that isn't a setting says which it might be", async () => {
    const { home } = teamWith({ extends: "flow" });
    const said = await a6g(["config", "explain", "handoffs.merge.by", home], { cwd: ROOT });
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /^handoffs\.merge\.by: "code"\n {2}set by: the flow pack\n[\s\S]*to change it: \.a6g\/handoffs\.json, yours to edit/);
    const wrong = await a6g(["config", "explain", "rounds", home], { cwd: ROOT });
    assert.deepEqual([wrong.code, /no setting rounds\. Did you mean[\s\S]*review\.maxRounds/.test(wrong.out)], [2, true], wrong.out);
    assert.match((await a6g(["config", home], { cwd: ROOT })).out, /what its own files set[\s\S]*approval\.mode/);
    assert.match(readFileSync(join(ROOT, "docs", "team.md"), "utf8"), /a6g config explain/);
  });
});
