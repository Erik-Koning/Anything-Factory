// docs/plans/parity.md lists what the factory does. This holds the two together: nothing the list names may disappear
// from the code, and nothing in the code may be missing from the list. What's added after 0.8.37 is listed under "Added
// since", in backticks.
import { baseTeam, commit, makeRepo, ROOT } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { loadTeam, ROLES } from "../lib/config.ts";
import { EVENTS, resolveHandoffs } from "../lib/handoffs.ts";
import { POLICIES } from "../lib/policies.ts";
import { articles } from "../lib/prompts.ts";

const doc = readFileSync(join(ROOT, "docs", "plans", "parity.md"), "utf8");
const section = (heading: string): string => {
  const at = doc.indexOf(`## ${heading}\n`);
  assert.ok(at >= 0, `parity.md has no "${heading}"`);
  const next = doc.indexOf("\n## ", at + 1);
  return doc.slice(at, next < 0 ? undefined : next);
};
const ticked = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");
const added = new Set(ticked(section("Added since")));

// Both ways: `listed` is what the document's own section names, `real` what the code has.
function agree(what: string, listed: string[], real: string[]): void {
  assert.deepEqual(
    listed.filter((name) => !real.includes(name)),
    [],
    `${what} in parity.md that the code no longer has`
  );
  assert.deepEqual(
    real.filter((name) => !listed.includes(name) && !added.has(name)),
    [],
    `${what} the code has and parity.md doesn't list (add them under "Added since")`
  );
}

test("parity: every command", () => {
  const source = readFileSync(join(ROOT, "bin", "a6g.ts"), "utf8");
  const real = [...source.slice(source.indexOf("const COMMANDS")).matchAll(/^ {2}"?([a-z0-9-]+)"?: \(\) =>/gm)].map((m) => m[1] ?? "");
  agree("commands", ticked(section("Commands")), real);
});

const settings = section("Settings, policies and roles");
const bullet = (start: string): string => {
  const at = settings.indexOf(`- **${start}`);
  assert.ok(at >= 0, `parity.md has no "${start}"`);
  const next = settings.indexOf("\n- **", at + 1);
  return settings.slice(at, next < 0 ? undefined : next);
};

test("parity: every setting, policy and role", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "schema", "team.schema.json"), "utf8")) as { properties: Record<string, unknown> };
  agree(
    "settings",
    ticked(bullet("`team.json`")).filter((name) => name !== "team.json"),
    Object.keys(schema.properties)
  );
  agree(
    "policies",
    ticked(bullet("Policies")),
    POLICIES.map((policy) => policy.id)
  );
  agree("roles", ticked(bullet("Roles")), Object.keys(ROLES));
});

test("parity: every page of the web app", () => {
  const app = join(ROOT, "web", "app");
  const real = readdirSync(app, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith("page.tsx"))
    .map((path) => relative(".", path).replace(/\/?page\.tsx$/, ""))
    .filter(Boolean);
  const text = section("The web app");
  const team = ticked(text.slice(text.indexOf("A team's"), text.indexOf("Yours")));
  const others = ticked(text.slice(text.indexOf("Yours")));
  agree("pages", [...team.map((name) => (name === "t/[team]" ? name : `t/[team]/${name}`)), ...others], real);
});

test("parity: every hand-off and background job", () => {
  const handoffs = section("Hand-offs");
  assert.equal((handoffs.match(/^\| H\d+/gm) ?? []).length, 48);
  const jobs = section("What runs in the background");
  assert.equal((jobs.match(/^\| S\d+/gm) ?? []).length, 18);
  for (const file of new Set(ticked(jobs).filter((name) => /^lib\/.*\.ts$/.test(name)))) assert.ok(existsSync(join(ROOT, file)), `${file} is gone`);
  // Each row that names an event says who does it in the classic pack, and who may.
  const { map } = resolveHandoffs({}, null);
  let rows = 0;
  for (const [, id, event = "", doer] of handoffs.matchAll(/^\| (H\d+) .*\| `([a-z]+\.[a-z]+)` →.*?, (code|planner|approver|operator)\s*\|/gm)) {
    const classic = Object.values(map.handoffs).filter((h) => h.on === event);
    assert.ok(
      classic.some((h) => h.by === doer),
      `${id}: classic gives ${event} to ${classic.map((h) => h.by).join(", ")}, not ${doer}`
    );
    const may = new RegExp(`^\\| ${id} .*\\|\\s*([a-z ]+?)\\s*\\|$`, "m").exec(handoffs)?.[1] ?? "";
    const by = EVENTS[event]?.by ?? [];
    const says = by.length === 1 && by[0] === "code" ? "stays code" : by.includes("code") ? "code" : by.includes("planner") ? "judgment" : "named people";
    assert.equal(may, says, `${id} ${event}`);
    rows++;
  }
  assert.ok(rows >= 44, `only ${rows} rows were read`);
  for (const event of Object.keys(EVENTS)) assert.ok(ticked(handoffs).some((name) => name === event) || added.has(event), `${event} isn't in parity.md`);
});

test("a team that turns nothing on is bound by the articles as they were in 0.8.37", () => {
  const home = makeRepo(baseTeam());
  const words = (): string => articles(loadTeam(home)).replace(/\s+/g, " ").trim();
  // Change this with the articles every team has, and never for something a team turns on (a6g:if in CONSTITUTION.md).
  assert.equal(createHash("sha256").update(words()).digest("hex").slice(0, 16), "6fd780a16c9cc690");
  assert.doesNotMatch(words(), /a6g:|the factory's own code where|walker/);
  assert.doesNotMatch(articles(loadTeam(home)), /\n{3}/, "and what's left out leaves no gap");
  commit(home, { ".a6g/handoffs.json": { extends: "flow", mode: "on" }, ".a6g/app.json": { kind: "web-app", level: "preview", walks: {} } });
  assert.match(words(), /gives a start to the factory's own code\./);
  assert.match(words(), /Only the planner merges, or the factory's own code where the operator's map gives it the merge/);
  assert.match(words(), /walkers, who have nothing but the app, got to its end too\. Then it stops/);
  commit(home, { ".a6g/handoffs.json": { extends: "flow", mode: "shadow" } });
  assert.doesNotMatch(words(), /the factory's own code where/, "only while code acts");
});
