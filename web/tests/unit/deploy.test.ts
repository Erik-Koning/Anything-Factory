// What a deploy checks before it starts (scripts/deploy-settings.ts), and that sst.config.ts goes by the same settings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ALONE } from "../../playwright.config.ts";
import { deploySettings, type Found, lookBefore } from "../../scripts/deploy-settings.ts";

const env = { A6G_WEB_SENDER: "no-reply@example.com", A6G_WEB_ALERTS: "ops@example.com" };
const fine: Found = {
  changed: [],
  pushed: true,
  aws: "aws-cli/2.31.0 Python/3.13",
  account: "111122223333",
  docker: true,
  lightsailctl: true,
  arm: true,
  builder: "a6g-rosetta",
  builders: ["default", "a6g-rosetta"],
};

test("production says who hears that it's down, or that nobody does; another stage needn't", () => {
  assert.throws(() => deploySettings({ A6G_WEB_SENDER: env.A6G_WEB_SENDER }, "production"), /A6G_WEB_ALERTS: .*removes the alarm/);
  assert.equal(deploySettings({ ...env, A6G_WEB_ALERTS: "none" }, "production").alerts, null);
  assert.equal(deploySettings(env, "production").alerts, "ops@example.com");
  assert.equal(deploySettings({ A6G_WEB_SENDER: env.A6G_WEB_SENDER }, "dev").alerts, null);
  assert.throws(() => deploySettings({ ...env, A6G_WEB_ALERTS: "ops" }, "dev"), /A6G_WEB_ALERTS/);
});

test("the databases keep the names in use unless a stage names others, which must be two", () => {
  const { database, authDatabase } = deploySettings(env, "production");
  assert.deepEqual([database, authDatabase], ["a6g", "a6g_web"]);
  assert.equal(deploySettings({ ...env, A6G_WEB_DATABASE: "a6g_dev" }, "dev").database, "a6g_dev");
  assert.throws(() => deploySettings({ ...env, A6G_WEB_DATABASE: "a6g_web" }, "dev"), /each need their own/);
  assert.throws(() => deploySettings({ ...env, A6G_WEB_DATABASE: "a6g/x" }, "dev"), /A6G_WEB_DATABASE/);
});

test("all that would stop a deploy is said at once, and nothing when all is well", () => {
  const settings = deploySettings(env, "production");
  assert.deepEqual(lookBefore(fine, settings, env, "production"), { stops: [], notes: [] });
  const { stops } = lookBefore(
    {
      ...fine,
      changed: ["web/app/page.tsx"],
      pushed: false,
      aws: "aws-cli/1.44.2 Python/3.9",
      account: "999988887777",
      docker: false,
      lightsailctl: false,
    },
    settings,
    { ...env, A6G_WEB_ACCOUNT: "111122223333" },
    "production"
  );
  for (const said of [
    /1 changed file isn't committed \(web\/app\/page.tsx\)/,
    /isn't on the remote/,
    /aws-cli\/1\.44\.2/,
    /account 999988887777/,
    /Docker/,
    /lightsailctl/,
  ])
    assert.ok(
      stops.some((stop) => said.test(stop)),
      String(said)
    );
  assert.match(lookBefore({ ...fine, account: null }, settings, env, "production").stops.join(), /AWS_PROFILE/);
  assert.match(lookBefore({ ...fine, builder: null }, settings, env, "production").stops.join(), /BUILDX_BUILDER/);
  assert.match(lookBefore({ ...fine, builder: "gone" }, settings, env, "production").stops.join(), /no builder gone/);
});

test("work under way may go to another stage, which is told so, and told when it shares production's names", () => {
  const { stops, notes } = lookBefore({ ...fine, changed: ["a", "b", "c", "d"], pushed: false }, deploySettings(env, "dev"), env, "dev");
  assert.deepEqual(stops, []);
  assert.match(notes.join("\n"), /4 changed files aren't committed \(a, b, c, …\)/);
  assert.match(notes.join("\n"), /dev uses the names production does/);
  const named = { ...env, A6G_WEB_DATABASE: "a6g_dev", A6G_WEB_AUTH_DATABASE: "a6g_web_dev" };
  assert.deepEqual(lookBefore(fine, deploySettings(named, "dev"), named, "dev").notes, []);
});

test("sst.config.ts reads its settings here, and none on its own", () => {
  const config = readFileSync(new URL("../../sst.config.ts", import.meta.url), "utf8");
  assert.match(config, /deploySettings\(process\.env, \$app\.stage\)/);
  // (TARGET and STAGE are the uptime probe's own, in the function it uploads.)
  const own = [...config.replace(/^\s*\/\/.*$/gm, "").matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(own)].sort(), ["A6G_WEB_REGION", "BUILDX_BUILDER", "STAGE", "TARGET"]);
});

test("each group of browser tests CI names has a command, and every file is in one", () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
  const named = /group: \[([^\]]+)\]/.exec(read("../../../.github/workflows/checks.yml"))?.[1]?.split(", ") ?? [];
  const scripts = JSON.parse(read("../../package.json")).scripts as Record<string, string>;
  const groups = Object.keys(scripts).flatMap((name) => /^test:e2e:(?!atlas$)(\w+)$/.exec(name)?.[1] ?? []);
  assert.deepEqual(named, groups);
  assert.deepEqual(groups, ["story", ...ALONE]);
});
