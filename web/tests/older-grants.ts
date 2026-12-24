// A database user with what web/README.md (Atlas) asked for before there were organisations, their own sign-in and API
// tokens, and nothing newer. A site that's deployed again has just that until its operator gives it more, and the
// README says it works: the tests' own database refuses nothing, so only this shows whether it does.
import { MongoClient } from "mongodb";

export const ROOT_USER = { customRootName: "root", customRootPwd: "only-for-these-tests" };
const ALL = ["find", "insert", "update", "remove"];
// What the app's role had on each collection of the task graphs' database, and of the accounts'.
const GRAPH: Record<string, string[]> = {
  "": ["find"],
  requests: ["insert", "createIndex"],
  stakeholders: ["insert", "update", "createIndex"],
  counters: ["insert", "update"],
  tasks: ["insert", "update", "createIndex"],
  controls: ["insert", "createIndex"],
  cycles: ["createIndex"],
};
const ACCOUNTS: Record<string, string[]> = {
  ...Object.fromEntries(
    [
      ...["user", "session", "account", "verification", "twoFactor", "passkey", "rateLimit", "memberships", "request_counts", "magic_link_sends"],
      ...["known_ips", "ip_challenges", "code_attempts", "machine_links", "machines"],
      ...["notification_prefs", "notification_queue", "notification_tests", "notifier"],
    ].map((name) => [name, ALL])
  ),
  audit: ["find", "insert"],
};

const as = (uri: string, name: string, password: string): string => uri.replace("mongodb://", `mongodb://${name}:${password}@`);
export const asRoot = (uri: string): string => as(uri, ROOT_USER.customRootName, ROOT_USER.customRootPwd);
// Makes the site's user on the database at `uri` (started with ROOT_USER). It may do anything until `narrow` is called,
// for the test to fill the database through the site's own code first.
export async function siteUser(uri: string, { a6g = "a6g", accounts = "a6g_web" } = {}): Promise<{ uri: string; narrow: () => Promise<void> }> {
  const run = async (...commands: Record<string, unknown>[]): Promise<void> => {
    const client = await new MongoClient(asRoot(uri)).connect();
    try {
      for (const command of commands) await client.db("admin").command(command);
    } finally {
      await client.close();
    }
  };
  const on = (db: string, all: Record<string, string[]>) =>
    Object.entries(all).map(([collection, actions]) => ({ resource: { db, collection }, actions }));
  await run(
    { createRole: "older", privileges: [...on(a6g, GRAPH), ...on(accounts, ACCOUNTS)], roles: [] },
    { createUser: "site", pwd: "only-for-these-tests", roles: ["root"] }
  );
  return { uri: `${as(uri, "site", "only-for-these-tests")}&authSource=admin`, narrow: () => run({ updateUser: "site", roles: ["older"] }) };
}
