// The factory as an MCP server (a6g mcp, lib/connect/mcp.ts): what a token may do and for how long, both ways a client
// may open, and that no member of a team ever has it.
import { a6g, baseTeam, bash, holds, makeRepo, ROOT, tool } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { CURRENT } from "../lib/connect/mcp.ts";
import { refusal } from "../lib/connect/tokens.ts";
import { A6G_HOME } from "../lib/paths.ts";
import { newTask, OPERATOR } from "../lib/tasks/model.ts";
import { openStore } from "../lib/tasks/store.ts";
import { trailEvent } from "../lib/tasks/trail.ts";
import { FILES } from "../lib/trail.ts";
import { type Connected, connectedTeam } from "./connected.ts";

type Reply = { id: unknown; result?: Record<string, unknown>; error?: { code: number; message: string; data?: unknown } };
const META = { "io.modelcontextprotocol/protocolVersion": CURRENT, "io.modelcontextprotocol/clientCapabilities": {} };
const at = (method: string, params: Record<string, unknown> = {}) => ({ method, params: { _meta: META, ...params } });
const callOf = (name: string, args: Record<string, unknown>) => at("tools/call", { name: `factory_${name}`, arguments: args });

// A client's whole session: each message in turn, and what came back. `between` runs once the first is answered.
function session(token: string, messages: { method: string; params?: unknown; id?: null }[], between?: () => Promise<void>): Promise<Reply[]> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(ROOT, "bin", "a6g.ts"), "mcp"], { env: { ...process.env, A6G_MCP_TOKEN: token } });
    const replies: Reply[] = [];
    let out = "";
    const line = (n: number) => {
      const { id, ...message } = messages[n] ?? { method: "" };
      return `${JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id: n }), ...message })}\n`;
    };
    const rest = async () => {
      await between?.();
      for (let n = 1; n < messages.length; n++) child.stdin.write(line(n));
      child.stdin.end();
    };
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk;
      for (let end = out.indexOf("\n"); end >= 0; end = out.indexOf("\n")) {
        replies.push(JSON.parse(out.slice(0, end)) as Reply);
        out = out.slice(end + 1);
        if (replies.length === 1) void rest();
      }
    });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => (said += chunk));
    child.on("close", (code) => (code === 0 ? done(replies) : fail(new Error(`${code}: ${said}`))));
    child.stdin.write(line(0));
  });
}
const said = (reply: Reply | undefined) => ({
  error: reply?.result?.["isError"] === true ? (reply.result["content"] as { text: string }[])[0]?.text : undefined,
  data: reply?.result?.["structuredContent"] as Record<string, unknown> | undefined,
});
const tokenIn = (out: string): string => /A6G_MCP_TOKEN=(\S+)/.exec(out)?.[1] ?? "";

describe("a6g mcp", () => {
  let team: Connected;
  let all = "";
  let reader = "";
  before(async () => {
    team = await connectedTeam({ name: "mcp-one", title: "Shop" });
    await connectedTeam({ name: "mcp-two" });
    all = tokenIn((await a6g(["mcp", "allow", "desk", "--scopes", "read,requests,answers,control", "--teams", "mcp-one"])).out);
    reader = tokenIn((await a6g(["mcp", "allow", "reader", "--scopes", "read", "--teams", "mcp-one,mcp-two", "--days", "1"])).out);
    assert.match(all, /^a6gt_/);
  });

  test("a token is asked for in full, kept only as its hash, and listed without it", async () => {
    const wrong = async (...args: string[]) => (await a6g(["mcp", "allow", ...args])).out;
    assert.match(await wrong("x", "--scopes", "read,deploy", "--teams", "mcp-one"), /There's no scope deploy: read, requests, answers, control, trail/);
    assert.match(await wrong("x", "--scopes", "read", "--teams", "mcp-one", "--days", "365"), /from 1 to 90 days/);
    assert.match(await wrong("x", "--scopes", "read"), /Choose the teams/);
    assert.match(await wrong("x", "--scopes", "read", "--teams", "nobody"), /no team nobody/);
    assert.match(await wrong("desk", "--scopes", "read", "--teams", "mcp-one"), /there's a token named desk already/);
    assert.ok(!readFileSync(join(A6G_HOME, "mcp.json"), "utf8").includes(all));
    const listed = (await a6g(["mcp", "list"])).out;
    assert.match(listed, /^reader {2}read on mcp-one, mcp-two, until .*, never used$/m);
    assert.ok(!listed.includes("a6gt_"));
  });

  test("the current protocol: discover, list and call, each saying its version", async () => {
    const [discover, tools, teams, missing, old, unknown] = await session(all, [
      at("server/discover"),
      at("tools/list"),
      callOf("teams", {}),
      { method: "tools/list" },
      { method: "tools/list", params: { _meta: { ...META, "io.modelcontextprotocol/protocolVersion": "2030-01-01" } } },
      at("tools/call", { name: "factory_deploy", arguments: {} }),
    ]);
    assert.deepEqual(discover?.result?.["supportedVersions"], [CURRENT]);
    assert.equal(discover?.result?.["resultType"], "complete");
    const names = (tools?.result?.["tools"] as { name: string }[]).map((t) => t.name);
    assert.deepEqual(names.slice(0, 3), ["factory_teams", "factory_team", "factory_tasks"]);
    assert.ok(names.includes("factory_resume") && names.every((name) => name.startsWith("factory_")));
    assert.deepEqual(said(teams).data, { teams: [{ name: "mcp-one", title: "Shop" }] });
    assert.equal(missing?.error?.code, -32602);
    assert.deepEqual([old?.error?.code, old?.error?.data], [-32022, { supported: [CURRENT], requested: "2030-01-01" }]);
    assert.deepEqual([unknown?.error?.code, unknown?.error?.message], [-32602, "Unknown tool: factory_deploy"]);
  });

  test("a client from before it opens with a handshake, and is answered in kind", async () => {
    const [opened, tools, pong] = await session(reader, [
      { method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } },
      { method: "tools/list" },
      { method: "ping" },
    ]);
    assert.equal(opened?.result?.["protocolVersion"], "2025-06-18");
    assert.equal(tools?.result?.["resultType"], undefined);
    const names = (tools?.result?.["tools"] as { name: string }[]).map((t) => t.name);
    assert.deepEqual(
      names,
      ["teams", "team", "tasks", "task", "requests", "request", "questions"].map((name) => `factory_${name}`)
    );
    assert.deepEqual(pong?.result, {});
  });

  test("it adds a request, answers a question as it was read, and pauses and resumes, as the operator", async () => {
    const question = await team.store.tasks.create(
      newTask({
        team: "mcp-one",
        title: "Which currency?",
        kind: "feature",
        status: "question",
        by: "planner",
        ask: {
          reason: "Prices need one.",
          recommendation: "(a) Dollars, as today",
          options: ["Dollars", "Euros"],
          headline: "Dollars or euros?",
          by: "planner",
          at: "",
        },
      })
    );
    const [, questions] = await session(all, [at("server/discover"), callOf("questions", { team: "mcp-one" })]);
    const asked = (said(questions).data?.["questions"] as { id: string; seen: string; question: string; options: unknown }[])[0];
    assert.deepEqual([asked?.question, asked?.options], ["Dollars or euros?", [{ option: "a", text: "Dollars" }, { option: "b", text: "Euros" }]]); // prettier-ignore
    const id = question.id;
    const replies = await session(all, [
      callOf("add_request", { team: "mcp-one", title: "  A dark theme ", body: "For evenings." }),
      callOf("answer", { team: "mcp-one", id, seen: "0000", option: "b" }),
      callOf("answer", { team: "mcp-one", id, seen: asked?.seen, option: "c" }),
      callOf("answer", { team: "mcp-one", id, seen: asked?.seen, option: "b", text: "From March." }),
      callOf("pause", { team: "mcp-one", scope: "later" }),
      callOf("pause", { team: "mcp-one", note: "Over the weekend" }),
      callOf("team", { team: "mcp-one" }),
      callOf("resume", { team: "mcp-one" }),
      callOf("add_request", { team: "mcp-one", title: "x", approve: true }),
    ]);
    const [added, unread, noSuch, answered, badScope, paused, state, resumed, extra] = replies.map(said);
    assert.equal(added?.data?.["title"], "A dark theme");
    assert.match(unread?.error ?? "", /the team changed #1 since you read it/);
    assert.match(noSuch?.error ?? "", /#1 has no option "c"/);
    assert.equal(answered?.data?.["answer"], "(b) Euros.\n\nFrom March.");
    assert.equal(badScope?.error, '"scope" is one of now, tasks, journeys');
    assert.equal(paused?.data?.["kind"], "pause");
    assert.deepEqual([state?.data?.["state"], (state?.data?.["pause"] as { note: string }).note], ["paused", "Over the weekend"]);
    assert.equal(resumed?.data?.["kind"], "resume");
    assert.equal(extra?.error, 'there\'s no "approve" here');
    const note = (await team.store.tasks.get(id))?.notes.at(-1);
    assert.deepEqual([note?.by, note?.kind], [OPERATOR, "answer"]);
    assert.deepEqual((await team.store.controls.all()).map((c) => [c.kind, c.by]), [["pause", OPERATOR], ["resume", OPERATOR]]); // prettier-ignore
    assert.match(readFileSync(join(team.entry.run, "watchdog.log"), "utf8"), /mcp \(desk\): add request/);
  });

  test("the audit trail has a scope of its own, and is read on from where one left off", async () => {
    const siem = tokenIn((await a6g(["mcp", "allow", "siem", "--scopes", "trail", "--teams", "mcp-one"])).out);
    const read = (args: Record<string, unknown> = {}) => callOf("trail", { team: "mcp-one", ...args });
    const [tools, none] = await session(siem, [at("tools/list"), read()]);
    assert.deepEqual((tools?.result?.["tools"] as { name: string }[]).map((t) => t.name), ["factory_trail"]); // prettier-ignore
    assert.match(said(none).error ?? "", /no audit trail of mcp-one to read here/);
    const { trail } = await openStore({ name: "mcp-one", tasks: team.entry.tasks ?? FILES }, team.entry.run);
    await trail.append(["task.added", "task.moved", "branch.merged"].map((does) => trailEvent({ who: "operator", where: "machine:studio", does })));
    const parts = (await session(siem, [read({ limit: 2 }), read({ after: 2 }), read({ after: 3 })])).map((reply) => said(reply).data);
    assert.deepEqual(
      parts.map((part) => [(part?.["entries"] as { seq: number }[]).map((e) => e.seq), part?.["more"]]),
      [[[1, 2], true], [[3], false], [[], false]] // prettier-ignore
    );
    const refused = await session(all, [read(), callOf("teams", {})]);
    assert.equal(said(refused[0]).error, 'this token has no "trail" scope');
  });

  test("a token without the scope, for another team, revoked or expired is refused, each in its own words", async () => {
    const before = (await team.store.requests.all()).length;
    const [noScope, noTeam] = (await session(reader, [callOf("add_request", { team: "mcp-one", title: "x" }), callOf("team", { team: "shop" })])).map(
      said
    );
    assert.equal(noScope?.error, 'this token has no "requests" scope');
    assert.equal(noTeam?.error, "this token isn't for that team");
    const [first, after] = await session(reader, [callOf("team", { team: "mcp-two" }), callOf("team", { team: "mcp-two" })], async () => {
      assert.equal((await a6g(["mcp", "revoke", "reader"])).code, 0);
    });
    assert.equal(said(first).error, undefined);
    assert.equal(after?.error?.message, "this token was revoked, or was never made on this machine");
    assert.equal((await team.store.requests.all()).length, before);
    assert.match((await a6g(["mcp"], { env: { A6G_MCP_TOKEN: "guess" } })).out, /set A6G_MCP_TOKEN to a token of yours/);
  });

  test("a token stops working the moment it ends, in a session that was open too", async () => {
    const short = tokenIn((await a6g(["mcp", "allow", "short", "--scopes", "read,requests", "--teams", "mcp-one", "--days", "1"])).out);
    const before = (await team.store.requests.all()).length;
    const [first, after] = await session(short, [callOf("team", { team: "mcp-one" }), callOf("add_request", { team: "mcp-one", title: "Late" })], () => {
      const file = join(A6G_HOME, "mcp.json");
      const kept = readFileSync(file, "utf8");
      const ends = /"name":\s*"short"[\s\S]*?"expiresAt":\s*"([^"]+)"/.exec(kept)?.[1] ?? "";
      assert.ok(Date.parse(ends) > Date.now(), kept);
      writeFileSync(file, kept.replace(ends, new Date(Date.now() - 1000).toISOString()));
      return Promise.resolve();
    });
    assert.equal(said(first).error, undefined);
    assert.equal(after?.error?.message, "this token has expired");
    assert.equal((await team.store.requests.all()).length, before);
    assert.match((await a6g(["mcp", "list"])).out, /^short {2}.*, expired, last used/m);
    const now = Date.parse("2026-12-22T12:00:00Z");
    const grant = { name: "x", scopes: ["read" as const], teams: ["shop"], expiresAt: "2026-12-22T12:00:00Z" };
    assert.deepEqual(refusal(grant, { scope: "read", team: "shop" }, now), { gone: true, why: "this token has expired" });
    assert.equal(refusal(grant, { scope: "read", team: "shop" }, now - 1), null);
    assert.deepEqual(refusal(grant, { scope: "answers", team: "shop" }, now - 1), { gone: false, why: 'this token has no "answers" scope' });
  });

  test("no member of a team reaches it: not the command, the server's tools, or the file of tokens", async () => {
    const said = await a6g(["mcp"], { env: { A6G_TEAM: "mcp-one", A6G_MCP_TOKEN: all } });
    assert.equal(said.code, 2);
    assert.match(said.out, /mcp is the operator's/);
    const cwd = makeRepo(baseTeam({ roles: { planner: { mcp: ["mcp__factory__factory_answer", "mcp__docs__search"] } } }));
    await holds([
      bash(cwd, "planner", "a6g mcp allow me --scopes answers --teams fixture", "refuse"),
      bash(cwd, "builder", "A6G_MCP_TOKEN=x a6g mcp", "refuse"),
      tool(cwd, "planner", "Write", { file_path: join(A6G_HOME, "mcp.json"), content: "{}" }, "refuse"),
      tool(cwd, "planner", "mcp__docs__search", {}, "allow"),
      tool(cwd, "planner", "mcp__factory__factory_answer", {}, "refuse"),
    ]);
  });
});
