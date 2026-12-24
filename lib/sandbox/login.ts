// The login a member's container runs Claude Code on. A container can't use this machine's sign-in (it's in the
// Keychain, and it would be every session's), so each subscription the team's members run on needs a token of its own,
// which Anthropic's own command makes (claude setup-token: a year, for the model and nothing else of the account's).
// The operator hands it over once (a6g subscriptions token <name>); it's kept where this machine keeps secrets, and
// goes into a member's container on its Claude Code's standard input: not in an argument, a file, or what docker
// inspect shows. Only the subscription the member runs on goes in. The member's own programs run as the same user as
// its Claude Code, so a member that sets out to can read that one token; nothing keeps it from that.
import { platform } from "../platform/index.ts";
import { hasRouteKey, keySecret, routeEnv, routeKey, takesKey } from "../routes.ts";
import { type Account, accountAt, accounts, teamUses } from "../subscriptions.ts";

const SERVICE = "a6g-member-login";
export const tokenOf = (name: string): string | null => platform.secrets.read(SERVICE, name);
export const hasLogin = (name: string): boolean => platform.secrets.has(SERVICE, name);
export const keepToken = (name: string, token: string): boolean =>
  platform.secrets.store(SERVICE, name, `Anything Factory: ${name}'s Claude login for members in containers`, token);
export const forgetToken = (name: string): void => platform.secrets.forget(SERVICE, name);
// What claude setup-token prints.
export const TOKEN = /^sk-ant-oat\d*-[\w-]{20,}$/;

// The model's own API: the one host Claude Code has to reach with such a token.
export const MODEL_HOSTS = ["api.anthropic.com"];

export interface Login {
  // The one secret, and the variable Claude Code reads it from; nothing else about it.
  secret: { name: string; value: string } | null;
  env: Record<string, string>;
  hosts: string[];
}
// The subscription a member was started on: T3 Code says its config folder (CLAUDE_CONFIG_DIR), or this machine's own.
export function accountOf(configDir: string | undefined, list: Account[] = accounts()): Account | null {
  const name = accountAt(configDir, list);
  return list.find((account) => account.name === name) ?? null;
}
// Why no container could run on a subscription, or null. Another route's key goes in the same way (lib/routes.ts);
// Google Cloud's sign-in is files of this machine's, which no container is given.
function loginMissing({ name, route }: Account): string | null {
  if (!route)
    return hasLogin(name)
      ? null
      : `${name} has no login for members in containers yet: run claude setup-token signed in to it, then a6g subscriptions token ${name}`;
  if (!takesKey(route)) return `${name} runs on this machine's Google sign-in, which members in containers can't have: give the team another`;
  return hasRouteKey(name) ? null : `${name} has no key: a6g subscriptions token ${name}`;
}
// The same for each subscription a team's members may run on.
export function missingLogins(team: string): string[] {
  const used = Object.values(teamUses()[team] ?? {}).flat();
  return accounts()
    .filter((account) => (used.length ? used.includes(account.name) : account.configDir === null))
    .flatMap((account) => loginMissing(account) ?? []);
}
export function loginFor(account: Account): Login | { problem: string } {
  const problem = loginMissing(account);
  if (problem) return { problem };
  if (account.route) return { secret: keySecret(account.route, routeKey(account.name) ?? ""), ...routeEnv(account.route) };
  const value = tokenOf(account.name);
  if (!value) return { problem: platform.vaultFailed };
  return { secret: { name: "CLAUDE_CODE_OAUTH_TOKEN", value }, env: {}, hosts: MODEL_HOSTS };
}
