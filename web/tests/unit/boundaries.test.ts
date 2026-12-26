// The app has no rules of its own and runs nothing of the CLI's: it imports only the factory's shareable task code and
// the machines' reports (lib/fleet.ts), and never the run folder's store, the Keychain, migrations, the task graph's
// machines or anything that starts processes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";

const WEB = resolve(import.meta.dirname, "../..");
const ALLOWED = new Set([
  "lib/tasks/model.ts",
  "lib/tasks/store.ts",
  "lib/tasks/mongo.ts",
  "lib/tasks/requests.ts",
  "lib/tasks/decide.ts",
  "lib/tasks/answer.ts",
  "lib/tasks/add.ts",
  "lib/tasks/teams.ts",
  "lib/tasks/graph.ts",
  "lib/tasks/controls.ts",
  "lib/tasks/agreement.ts",
  "lib/tasks/decisions.ts",
  "lib/tasks/council.ts",
  // A journey's record and its panel: pure rules, importing nothing but the task's type.
  "lib/tasks/journey.ts",
  "lib/tasks/principles.ts",
  "lib/tasks/spend.ts",
  "lib/tasks/start.ts",
  // An ask to one Mac about its part in a team, and the record each machine of a team keeps of itself: pure.
  "lib/tasks/mac.ts",
  "lib/tasks/on-team.ts",
  // When a machine has spent what the team may there: pure, as the watchdog judges it.
  "lib/budget.ts",
  // Why ready work starts nobody, and what to do about it: pure.
  "lib/tasks/stuck.ts",
  "lib/tasks/direction.ts",
  "lib/tasks/sealed.ts",
  "lib/fleet.ts",
  // What each dollar was for, and when spending goes nowhere: pure, read from what the store keeps.
  "lib/attribution.ts",
  "lib/tasks/signed.ts",
  // How a task's versions and the group it's built in are said: pure.
  "lib/tasks/prototype.ts",
  "lib/tasks/group.ts",
  // A team's own checks and schedules, as its map's form changes them: pure.
  "lib/tasks/map-own.ts",
  // The team's own checks that wait on the operator: pure.
  "lib/tasks/your-checks.ts",
  // A team's map of hand-offs as it's shown and changed: pure.
  "lib/tasks/map.ts",
  // What an organisation is, and who holds which right: pure.
  "lib/tasks/organisation.ts",
  // The audit trail's chain of hashes, and how it's checked: pure.
  "lib/tasks/trail.ts",
  // The rules one may lock, and which way each is stricter: pure.
  "lib/layers.ts",
  "lib/loops.ts",
  // What a program with a token may do (app/api/v1), shared with the CLI's MCP server: pure, over the store it's given.
  "lib/connect/api.ts",
  "lib/connect/tokens.ts",
]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (["node_modules", ".next", "tests", "test-results", "playwright-report"].includes(name)) return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

test("the app imports only the factory's shareable task code", () => {
  const outside: string[] = [];
  for (const file of sources(WEB)) {
    for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      if (!spec || !spec.startsWith(".")) continue;
      const target = relative(resolve(WEB, ".."), resolve(join(file, ".."), spec));
      if (target.startsWith("web/")) continue;
      if (!ALLOWED.has(target)) outside.push(`${relative(WEB, file)} imports ${target}`);
    }
  }
  assert.deepEqual(outside, []);
});

// npm run deploy: it starts sst and the AWS CLI, on the computer of whoever deploys. No part of the app may load it.
const DEPLOY = "scripts/deploy.ts";

test("nothing in the app starts a process or opens the CLI's store", () => {
  const files = sources(WEB).map((file) => ({ name: relative(WEB, file), text: readFileSync(file, "utf8") }));
  const found = files.filter(({ text }) => /child_process|openStore\(|openTeamStore|readUri\(/.test(text));
  assert.deepEqual(
    found.map(({ name }) => name).filter((name) => name !== DEPLOY),
    []
  );
  const loads = files.filter(({ text }) => /(?:from|import)\s*\(?\s*["'][^"']*\/deploy(?:\.ts)?["']/.test(text));
  assert.deepEqual(
    loads.map(({ name }) => name),
    [],
    `${DEPLOY} is a command of its own: nothing loads it`
  );
});
