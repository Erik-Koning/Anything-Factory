// npm run deploy -- <stage> [--look]
//
// Deploys the web app (sst.config.ts) after a look at what has gone wrong before: files nobody committed, the wrong AWS
// account or an old aws, Docker asleep, a production without its alarm. Anything that would stop it is said at once, all
// of it, and nothing starts. Then it asks the site itself: a page can fail for want of a database grant while Lightsail's
// own check, which reads no database, is content. --look only looks.
//
// The settings are the environment's, as sst.config.ts lists them. docs/releasing.md has the order of a whole release.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { arch, platform, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { deploySettings, type DeploySettings, type Found, lookBefore, PRODUCTION } from "./deploy-settings.ts";

const args = process.argv.slice(2);
// (npm keeps an option for itself when no -- comes before it: npm run deploy production --look has to look too.)
const look = args.includes("--look") || process.env["npm_config_look"] !== undefined;
const words = args.filter((arg) => arg !== "--look");
const stage = words[0] === "--stage" ? words[1] : words[0]?.replace(/^--stage=/, "");
if (!stage || !/^[a-z][a-zA-Z0-9-]*$/.test(stage) || words.length > (words[0] === "--stage" ? 2 : 1)) {
  console.error("usage: npm run deploy -- <stage> [--look]");
  process.exit(2);
}

const said = (command: string, ...rest: string[]): string | null => {
  const ran = spawnSync(command, rest, { encoding: "utf8", timeout: 30_000 });
  return ran.status === 0 ? ran.stdout.trim() : null;
};
// Lightsail's plugin needs version 2 of aws. One further along the PATH is used by itself, put before the rest in a folder
// of its own: its own folder may hold an older Node too, which couldn't run this.
const isTwo = (aws: string): boolean => /^aws-cli\/2\./.test(said(aws, "--version") ?? "");
if (!isTwo("aws")) {
  const found = (process.env.PATH ?? "")
    .split(delimiter)
    .map((dir) => join(dir, "aws"))
    .find((aws) => existsSync(aws) && isTwo(aws));
  if (found) {
    const own = mkdtempSync(join(tmpdir(), "a6g-deploy-"));
    symlinkSync(realpathSync(found), join(own, "aws"));
    process.env.PATH = `${own}${delimiter}${process.env.PATH}`;
    process.on("exit", () => rmSync(own, { recursive: true, force: true }));
  }
}
let settings: DeploySettings;
try {
  settings = deploySettings(process.env, stage);
} catch (error) {
  console.error(`deploy: ${(error as Error).message}`);
  process.exit(1);
}
// Each site there by its CDN's comment, with its addresses.
const sites = (): Found["sites"] => {
  const listed = said("aws", "cloudfront", "list-distributions", "--query", "DistributionList.Items[].[Comment, Aliases.Items]", "--output", "json");
  // An account with none answers null.
  return listed === null
    ? null
    : ((JSON.parse(listed || "null") ?? []) as [string, string[] | null][]).map(([name, domains]) => ({ name, domains: domains ?? [] }));
};
const found: Found = {
  changed:
    said("git", "status", "--porcelain")
      ?.split("\n")
      .filter(Boolean)
      .map((line) => line.replace(/^\s*\S+\s+/, "")) ?? null,
  pushed: Boolean(said("git", "branch", "--remotes", "--contains", "HEAD")),
  aws: said("aws", "--version"),
  account: said("aws", "sts", "get-caller-identity", "--query", "Account", "--output", "text"),
  sites: sites(),
  docker: said("docker", "info", "--format", "{{.ServerVersion}}") !== null,
  lightsailctl: said("sh", "-c", "command -v lightsailctl") !== null,
  arm: platform() === "darwin" && arch() === "arm64",
  builder: process.env.BUILDX_BUILDER || null,
  builders: (said("docker", "buildx", "ls", "--format", "{{.Name}}") ?? "").split("\n"),
};
const { stops, notes } = lookBefore(found, settings, process.env, stage);
const commit = said("git", "log", "-1", "--format=%h %s") ?? "an unknown commit";
console.info(
  `deploy: ${commit}, to ${stage} in AWS account ${found.account ?? "(unknown)"}, at ${settings.domain ?? "an address of CloudFront's"}, on ${settings.scale} ${settings.power} container${settings.scale === 1 ? "" : "s"}`
);
for (const note of notes) console.info(`  note: ${note}`);
for (const stop of stops) console.error(`  stop: ${stop}`);
if (stops.length) {
  console.error("deploy: nothing was deployed");
  process.exit(1);
}
if (look) {
  console.info("deploy: ready; nothing was deployed (--look)");
  process.exit(0);
}

const deployed = spawnSync("npx", ["sst", "deploy", "--stage", stage], { stdio: "inherit" });
if (deployed.status !== 0) {
  console.error(`deploy: sst stopped (${deployed.signal ?? deployed.status}); the version before still serves unless it says otherwise above`);
  process.exit(deployed.status ?? 1);
}

// What the site answers now, for as long as Lightsail may take to move over.
const site = settings.domain ? `https://${settings.domain}` : null;
let bad = 0;
if (!site) console.info("deploy: look at the address above: /sign-in, and /api/health/deep, which says ok when the database answers too");
else
  for (const [path, want] of [
    ["/api/health/deep", "ok"],
    ["/sign-in", null],
  ] as const) {
    let last = "";
    for (let attempt = 0; attempt < 18; attempt++) {
      try {
        const answer = await fetch(`${site}${path}`, { signal: AbortSignal.timeout(10_000) });
        const text = (await answer.text()).trim();
        last = `${answer.status}${want && text !== want ? `, and says ${JSON.stringify(text.slice(0, 80))}` : ""}`;
        if (answer.status === 200 && (!want || text === want)) {
          last = "";
          break;
        }
      } catch (error) {
        last = (error as Error).message;
      }
      await new Promise((done) => setTimeout(done, 10_000));
    }
    console.info(`  ${last ? "bad " : "ok  "}  ${site}${path}${last ? `: ${last}` : ""}`);
    if (last) bad++;
  }
if (stage === PRODUCTION && settings.alerts) {
  const region = process.env.A6G_WEB_REGION ?? "us-east-2";
  const alarm = said(
    "aws",
    "cloudwatch",
    "describe-alarms",
    "--region",
    region,
    "--alarm-names",
    `a6g-web-${stage}-down`,
    "--query",
    "MetricAlarms[0].StateValue",
    "--output",
    "text"
  );
  const there = Boolean(alarm) && alarm !== "None";
  console.info(
    `  ${there ? "ok  " : "bad "}  the alarm${there ? ` is there (${alarm}); the first time, AWS asks its address to confirm` : " isn't there"}`
  );
  if (!there) bad++;
}
console.info(bad ? "deploy: it's out, and something isn't right: docs/releasing.md says how to go back" : "deploy: it's out, and answers");
process.exit(bad ? 1 : 0);
