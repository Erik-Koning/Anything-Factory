// What a deploy is told, from its environment, and what has to be true before one starts: read by sst.config.ts, which
// makes what they say, and by scripts/deploy.ts, which looks first. Pure, so tests/unit/deploy.test.ts can ask it.

const ADDRESS = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATABASE = /^[A-Za-z0-9][\w-]{0,37}$/;
export const PRODUCTION = "production";

export interface DeploySettings {
  domain: string | undefined;
  sender: string;
  power: string;
  scale: number;
  // Who's emailed when the app stops answering; null: nobody watches it.
  alerts: string | null;
  // The task graphs' database and the accounts'.
  database: string;
  authDatabase: string;
}

// The settings, or an error that says which is wrong. Production has to say who hears that it's down: SST removes what a
// deploy no longer asks for, so one that left the address out took the alarm away, and nobody was told.
export function deploySettings(env: Record<string, string | undefined>, stage: string): DeploySettings {
  const sender = env["A6G_WEB_SENDER"] ?? "";
  if (!ADDRESS.test(sender)) throw new Error("A6G_WEB_SENDER: the address the app's email comes from, such as a6g@example.com");
  const scale = Number(env["A6G_WEB_SCALE"] ?? "1");
  if (!Number.isInteger(scale) || scale < 1 || scale > 20) throw new Error("A6G_WEB_SCALE: a whole number of containers, 1 to 20");
  const alerts = env["A6G_WEB_ALERTS"] || null;
  if (alerts && alerts !== "none" && !ADDRESS.test(alerts)) throw new Error("A6G_WEB_ALERTS: the address told when the app stops answering, or none");
  if (stage === PRODUCTION && !alerts)
    throw new Error(
      "A6G_WEB_ALERTS: who's emailed when production stops answering. A deploy without it removes the alarm that's there. To have none, say so: A6G_WEB_ALERTS=none"
    );
  const database = env["A6G_WEB_DATABASE"] || "a6g";
  const authDatabase = env["A6G_WEB_AUTH_DATABASE"] || "a6g_web";
  for (const [name, value] of [
    ["A6G_WEB_DATABASE", database],
    ["A6G_WEB_AUTH_DATABASE", authDatabase],
  ])
    if (!DATABASE.test(value as string)) throw new Error(`${name}: a database's name: letters, digits, dashes and underscores, 38 at most`);
  if (database === authDatabase) throw new Error("A6G_WEB_DATABASE and A6G_WEB_AUTH_DATABASE: the task graphs and the accounts each need their own");
  return {
    domain: env["A6G_WEB_DOMAIN"] || undefined,
    sender,
    power: env["A6G_WEB_POWER"] ?? "micro",
    scale,
    alerts: alerts === "none" ? null : alerts,
    database,
    authDatabase,
  };
}

// What this machine and the repository were found to be, before a deploy.
export interface Found {
  // Files changed and not committed.
  changed: string[];
  // Whether the commit is on the remote, where a person can find what runs.
  pushed: boolean;
  // AWS's CLI, as `aws --version` says it; and the account it's signed in to (null: none answered).
  aws: string | null;
  account: string | null;
  docker: boolean;
  lightsailctl: boolean;
  // On Apple silicon the default builder emulates amd64 with QEMU, where next build hangs.
  arm: boolean;
  builder: string | null;
  builders: string[];
}
export interface Look {
  // What keeps the deploy from starting, and what it only says.
  stops: string[];
  notes: string[];
}

export function lookBefore(found: Found, settings: DeploySettings, env: Record<string, string | undefined>, stage: string): Look {
  const stops: string[] = [];
  const notes: string[] = [];
  const production = stage === PRODUCTION;
  // Production runs what's in the repository, so that going back is deploying an older commit.
  const kept = production ? stops : notes;
  if (found.changed.length)
    kept.push(
      `${found.changed.length} changed ${found.changed.length === 1 ? "file isn't" : "files aren't"} committed (${found.changed.slice(0, 3).join(", ")}${found.changed.length > 3 ? ", …" : ""}), and would go out with it`
    );
  if (!found.pushed) kept.push("this commit isn't on the remote: push it first, so what runs can be found and gone back from");
  if (!found.aws) stops.push("AWS's command line isn't here: brew install awscli");
  else if (!/^aws-cli\/2\./.test(found.aws))
    stops.push(`the aws first on PATH is ${found.aws.split(" ")[0]}, and lightsail needs version 2: put version 2's folder first`);
  if (found.aws && !found.account) stops.push("AWS doesn't know who this is: set AWS_PROFILE, or sign in with aws sso login");
  const expected = env["A6G_WEB_ACCOUNT"];
  if (expected && found.account && found.account !== expected)
    stops.push(`this is AWS account ${found.account}, and A6G_WEB_ACCOUNT says ${expected}: set AWS_PROFILE to the right one`);
  if (!found.docker) stops.push("Docker isn't running: it builds the image");
  if (!found.lightsailctl) stops.push("AWS's lightsailctl isn't here: brew install aws/tap/lightsailctl");
  if (found.arm && found.docker) {
    if (!found.builder)
      stops.push("on Apple silicon, set BUILDX_BUILDER=a6g-rosetta (scripts/rosetta-builder.sh makes it): next build hangs in the default builder");
    else if (!found.builders.includes(found.builder)) stops.push(`Docker has no builder ${found.builder}: scripts/rosetta-builder.sh makes a6g-rosetta`);
  }
  if (!production && settings.database === "a6g" && settings.authDatabase === "a6g_web")
    notes.push(
      `${stage} uses the names production does (a6g and a6g_web): fine on a cluster of its own; on the same one, they'd share accounts and tasks. A6G_WEB_DATABASE and A6G_WEB_AUTH_DATABASE name others`
    );
  if (production && !settings.alerts) notes.push("nobody will hear when production stops answering (A6G_WEB_ALERTS=none)");
  return { stops, notes };
}
