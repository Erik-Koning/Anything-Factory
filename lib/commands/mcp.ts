// a6g mcp: the factory as an MCP server on stdio (lib/connect/mcp.ts), for the operator's own assistant on this
// machine. It answers only a token the operator made for it here, and never a member of a team.
//
//   a6g mcp allow <name> --scopes read,requests --teams <a,b> [--days 30]   makes a token, and shows it once
//   a6g mcp list  ·  revoke <name>
//   a6g mcp   the server: the token is in A6G_MCP_TOKEN, which the assistant's own settings set
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type Door, NotFound } from "../connect/api.ts";
import { mcpServer } from "../connect/mcp.ts";
import { type Grant, grantProblem, hashOf, makeToken, MAX_DAYS, type Scope, SCOPES, TOKEN } from "../connect/tokens.ts";
import { A6G_HOME, PACKAGE, readRegistry } from "../paths.ts";
import { asOperator } from "../session.ts";
import { OPERATOR } from "../tasks/model.ts";
import { stakeholderFor } from "../tasks/requests.ts";
import { openStore, type Store } from "../tasks/store.ts";
import { flushNotes, keepsTrail } from "../trail.ts";
import { die, localTime, parseArgs, readJson, text, writeJson } from "../util.ts";

interface LocalGrant extends Grant {
  hash: string;
  createdAt: string;
  usedAt: string | null;
}
const FILE = join(A6G_HOME, "mcp.json");
const grants = (): LocalGrant[] => readJson<{ tokens: LocalGrant[] }>(FILE, { tokens: [] }).tokens;
const save = (tokens: LocalGrant[]): void => writeJson(FILE, { tokens });
const list = (given: string | undefined): string[] => (given ?? "").split(",").map((one) => one.trim()).filter(Boolean); // prettier-ignore

export async function mcp(argv: string[]): Promise<number> {
  if (!asOperator()) die("mcp is the operator's: a member of a team has a6g task, a6g request and the rest");
  const [what, ...rest] = argv;
  if (what === undefined) return serve();
  const { options, positional } = parseArgs(rest);
  const name = positional.join(" ").trim();
  if (what === "allow") {
    const ask = { name, scopes: list(text(options["scopes"])), teams: list(text(options["teams"])), days: Number(text(options["days"]) ?? 30) };
    const problem = grantProblem(ask);
    if (problem) die(`${problem}\nusage: a6g mcp allow <name> --scopes ${Object.keys(SCOPES).join(",")} --teams <a,b> [--days 1 to ${MAX_DAYS}]`);
    for (const team of ask.teams) if (!readRegistry(team)) die(`no team ${team} is registered on this machine (a6g teams lists them)`);
    const all = grants();
    if (all.some((one) => one.name === name)) die(`there's a token named ${name} already: a6g mcp revoke ${name} first`);
    const token = makeToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ask.days * 86_400_000).toISOString();
    save([...all, { name, scopes: ask.scopes as Scope[], teams: ask.teams, expiresAt, hash: hashOf(token), createdAt: now.toISOString(), usedAt: null }]);
    console.info(`a6g: ${name} may ${ask.scopes.map((scope) => SCOPES[scope as Scope]).join("; ")}, on ${ask.teams.join(", ")}, until ${localTime(new Date(expiresAt))}.
  In its MCP settings: the command a6g, the argument mcp, and this in its environment, shown this once:
  A6G_MCP_TOKEN=${token}
  a6g mcp revoke ${name} ends it.`);
    return 0;
  }
  if (what === "list") {
    const all = grants();
    if (!all.length) console.info("a6g: no tokens; a6g mcp allow makes one");
    for (const one of all)
      console.info(
        `${one.name}  ${one.scopes.join(", ")} on ${one.teams.join(", ")}, ${Date.parse(one.expiresAt) > Date.now() ? `until ${localTime(new Date(one.expiresAt))}` : "expired"}, ${one.usedAt ? `last used ${localTime(new Date(one.usedAt))}` : "never used"}`
      );
    return 0;
  }
  if (what === "revoke") {
    const all = grants();
    if (!name || !all.some((one) => one.name === name)) die(`no token named ${name || "…"} (a6g mcp list)`);
    save(all.filter((one) => one.name !== name));
    console.info(`a6g: ${name} is revoked, from its next call on.`);
    return 0;
  }
  die("usage: a6g mcp [allow <name> --scopes <…> --teams <…> [--days <n>] | list | revoke <name>]");
}

async function serve(): Promise<number> {
  const token = process.env.A6G_MCP_TOKEN ?? "";
  if (!TOKEN.test(token)) die("set A6G_MCP_TOKEN to a token of yours: a6g mcp allow <name> --scopes read --teams <team> makes one");
  const hash = hashOf(token);
  const grant = (): LocalGrant | null => grants().find((one) => one.hash === hash) ?? null;
  let noted = false;
  const stores = new Map<string, Store>();

  const door = async (team: string, name: string): Promise<Door> => {
    const entry = readRegistry(team);
    if (!entry?.tasks) throw new NotFound(`no team ${team} with a task graph is registered on this machine now`);
    let store = stores.get(team);
    if (!store) {
      store = await openStore({ name: team, tasks: entry.tasks }, entry.run);
      stores.set(team, store);
    }
    const own = store;
    return {
      store: own,
      team,
      title: entry.title,
      by: async () => OPERATOR,
      requestedBy: OPERATOR,
      from: async () =>
        (await stakeholderFor(own, team, { name: `${name} (MCP)`, email: `${hash.slice(0, 12)}@mcp.invalid`, role: "a tool of the operator's" })).id,
      // As a6g audit export gives it: what was done a moment ago is noted, and put in first.
      trail: async () => {
        if (!keepsTrail({ name: team, tasks: entry.tasks }, entry.run) && !(await own.trail.head())) return null;
        await flushNotes(own, entry.run).catch(() => {});
        return { entries: own.trail, start: 0 };
      },
    };
  };

  const closeAll = async (): Promise<void> => {
    for (const store of stores.values()) await store.close();
  };

  const answer = mcpServer({
    version: PACKAGE.version,
    caller: () => {
      const found = grant();
      if (!found) return { refused: "this token was revoked, or was never made on this machine" };
      if (Date.parse(found.expiresAt) <= Date.now()) return { refused: "this token has expired" };
      if (!noted) {
        noted = true;
        save(grants().map((one) => (one.hash === hash ? { ...one, usedAt: new Date().toISOString() } : one)));
      }
      return { scopes: found.scopes, teams: found.teams.map((name) => ({ name, title: readRegistry(name)?.title ?? name })) };
    },
    act: async (name, operation, team, input) => {
      const who = grant()?.name ?? "a token";
      const result = await operation.act(await door(team, who), input);
      const run = readRegistry(team)?.run;
      if (operation.method === "POST" && run) appendFileSync(join(run, "watchdog.log"), `${localTime()} mcp (${who}): ${name.replace("_", " ")}\n`);
      return result;
    },
  });
  // One at a time, in the order they came: a write is in before what's asked after it is read.
  try {
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      const said = await answer(line);
      if (said !== null) process.stdout.write(`${said}\n`);
    }
  } finally {
    await closeAll();
  }
  return 0;
}
