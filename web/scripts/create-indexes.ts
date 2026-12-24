// npm run create-indexes
// The app's indexes, made once by the operator with a database user that may make them (the app's own user may not
// make any on the audit log, so a leaked app credential can't add an expiry that wipes it). Run it before the first
// deploy and after an upgrade that adds one, with MONGODB_URI, AUTH_DATABASE (and the rest of the app's settings) from
// the environment or web/.env.local. Making an index that exists already changes nothing.
import { existsSync } from "node:fs";

const envFile = new URL("../.env.local", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { authDb, closeMongo, graphDb } = await import("../server/db.ts");
const { ensureAuthIndexes, ensureSignOnIndexes, SIGN_ON_INDEXES } = await import("../server/auth-indexes.ts");
const audit = await import("../server/audit.ts");
const knownIps = await import("../server/known-ips.ts");
const codeAttempts = await import("../server/code-attempts.ts");
const notifier = await import("../server/notifier.ts");
const machines = await import("../server/machines.ts");
const apiTokens = await import("../server/api-tokens.ts");
const { ensureOrganisationIndexes } = await import("../server/organisations.ts");
try {
  // An organisation's own sign-in and directory, once one has set them up.
  const signOn = (await authDb().listCollections({ name: "sign_on" }).toArray()).length > 0;
  // And the organisations themselves, in the task graphs' database: a team is in one at most.
  const organisations = (await graphDb().listCollections({ name: "organisations" }).toArray()).length > 0;
  await Promise.all([
    ...(signOn ? [ensureSignOnIndexes(authDb())] : []),
    ...(organisations ? [ensureOrganisationIndexes()] : []),
    ensureAuthIndexes(authDb()),
    audit.ensureIndexes(),
    knownIps.ensureIndexes(),
    codeAttempts.ensureIndexes(),
    notifier.ensureIndexes(),
    machines.ensureIndexes(),
    apiTokens.ensureIndexes(),
    // As approvals.ts makes it, which only the app itself can load: a settled ask goes a month after it was made.
    authDb().collection("approvals").createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 }),
  ]);
  const show = async (db: ReturnType<typeof authDb>, name: string): Promise<void> => {
    const indexes = await db
      .collection(name)
      .indexes()
      .catch(() => []);
    console.info(`${name}: ${indexes.map((i) => Object.keys(i.key).join("+")).join(", ") || "none (the collection doesn't exist yet)"}`);
  };
  for (const name of [
    "user",
    "session",
    "account",
    "verification",
    "passkey",
    "twoFactor",
    "rateLimit",
    "audit",
    "known_ips",
    "ip_challenges",
    "code_attempts",
    "notification_queue",
    "machine_links",
    "machines",
    "api_tokens",
    "approvals",
    ...(signOn ? Object.keys(SIGN_ON_INDEXES) : []),
  ])
    await show(authDb(), name);
  if (organisations) await show(graphDb(), "organisations");
} finally {
  await closeMongo();
}
