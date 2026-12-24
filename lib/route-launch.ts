// What T3 Code starts in place of claude for a role on another route than a subscription (lib/routes.ts): Claude Code,
// with that route's variables and its key from this machine's secrets. The role's config folder says which route, as
// T3 Code gave it, so a role moved to a subscription since runs on that.
import { spawn } from "node:child_process";
import { platform } from "./platform/index.ts";
import { keySecret, OTHER_WAYS, type Route, routeEnv, routeKey, startBarred, takesKey, withModels } from "./routes.ts";
import { type Account, accountAt, accounts } from "./subscriptions.ts";

type Start = { argv: string[]; env: NodeJS.ProcessEnv } | { problem: string };
export function startOn(account: Account & { route: Route }, argv: string[], env: NodeJS.ProcessEnv, key: string | null): Start {
  const { name, route } = account;
  const team = env["A6G_TEAM"] ?? "";
  const barred = startBarred(name, route, team, argv);
  if (barred) return { problem: `${barred} (a6g subscriptions models)` };
  if (takesKey(route) && !key) return { problem: `${name}'s key isn't in ${platform.vault}: a6g subscriptions token ${name} keeps one` };
  const clean = Object.fromEntries(Object.entries(env).filter(([variable]) => !OTHER_WAYS.test(variable)));
  const secret = keySecret(route, key ?? "");
  return { argv: withModels(argv, route.models?.[team]), env: { ...clean, ...routeEnv(route).env, ...(secret ? { [secret.name]: secret.value } : {}) } };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const given = process.argv.slice(2);
  const list = accounts();
  const account = list.find((a) => a.name === accountAt(process.env.CLAUDE_CONFIG_DIR, list));
  const start: Start = account?.route
    ? startOn({ ...account, route: account.route }, given, process.env, takesKey(account.route) ? routeKey(account.name) : null)
    : { argv: given, env: process.env };
  if ("problem" in start) {
    console.error(`a6g: ${start.problem}`);
    process.exit(1);
  }
  const child = spawn("claude", start.argv, { stdio: "inherit", env: start.env });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => {
    console.error(`a6g: Claude Code didn't start: ${error.message}`);
    process.exit(127);
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}
