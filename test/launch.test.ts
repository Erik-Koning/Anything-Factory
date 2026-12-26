// How T3 Code starts a member in a container (lib/sandbox/launch.ts), from the command line it's given to the one Claude
// Code gets in there. The container is a stand-in's (test/fake-box.mjs).
import { baseTeam, fakeKeychain, git, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import { fakeBoxes } from "./member.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { keepRouteKey } from "../lib/routes.ts";
import { encodePath } from "../lib/usage.ts";

fakeKeychain();
const boxes = fakeBoxes();
const KEY = "sk-ant-api03-MADE-UP-made-up-made-up";
const name = `launched-${process.pid}`;
const home = makeRepo(baseTeam({ name, board: "tasks", sandbox: true }));
const run = join(process.env.A6G_HOME as string, "runs", name);
boxes.made(run);
const config = tmp("login-");
write(process.env.A6G_HOME as string, {
  "subscriptions.json": [{ name: "acme", configDir: config, route: { kind: "api", models: { [name]: ["sonnet"] } } }],
});
keepRouteKey("acme", KEY);
const worktree = (n: string): string => {
  const wt = join(tmp("wts-"), n);
  git(home, "worktree", "add", "-q", "-b", `t3code/${n}`, wt, "a6g/next");
  return wt;
};
const TALK = ["--output-format", "stream-json", "--input-format", "stream-json"];
const start = (cwd: string, argv: string[]) => {
  const env = { ...process.env, A6G_TEAM: name, A6G_ROLE: "builder", A6G_HOME_DIR: home, A6G_RUN: run, CLAUDE_CONFIG_DIR: config };
  const ran = spawnSync(process.execPath, [join(ROOT, "lib/sandbox/launch.ts"), ...argv], { cwd, env, input: "", encoding: "utf8" });
  const said = ran.stdout.trim() ? (JSON.parse(ran.stdout.trim()) as { argv: string[]; env: Record<string, string> }) : null;
  return { code: ran.status, err: ran.stderr, said };
};

test("on another route, a model the team may not run there starts no container, and Claude Code is told the ones it may", () => {
  const wt = worktree("models");
  for (const [argv, why] of [
    [["--model", "claude-opus-5-6"], `${name} runs only sonnet on acme, not claude-opus-5-6`],
    [[], `${name} runs only sonnet on acme, and this start names no model`],
  ] as const) {
    const { code, err, said } = start(wt, [...TALK, ...argv]);
    assert.deepEqual([code, said], [1, null], err);
    assert.ok(err.includes(why), err);
  }
  assert.deepEqual(boxes.asked(), [], "nothing is asked of Docker");
  const { code, err, said } = start(wt, [...TALK, "--model", "claude-sonnet-5", "--mcp-config", '{"x":1}']);
  assert.equal(code, 0, err);
  assert.deepEqual(said?.argv, [...TALK, "--model", "claude-sonnet-5", "--settings", '{"availableModels":["sonnet"]}']);
  assert.ok(!JSON.stringify([said, boxes.asked()]).includes(KEY), "its key is on Claude Code's standard input alone");
});

test("its conversation is the one T3 Code names, else the first its hooks tell of, whatever else is in its folder", () => {
  const named = worktree("named");
  boxes.talks({ "s-named": "its own", "s-other": "FORGED" });
  assert.equal(start(named, [...TALK, "--model", "claude-sonnet-5", "--resume", "s-named"]).code, 0);
  const where = (cwd: string): string => join(config, "projects", encodePath(cwd));
  assert.deepEqual(readdirSync(where(named)), ["s-named.jsonl"]);
  assert.equal(readFileSync(join(where(named), "s-named.jsonl"), "utf8"), "its own");

  const fresh = worktree("fresh");
  const hook = (session_id: string) => ({
    path: "/local",
    question: { op: "hook", name: "heartbeat", input: { session_id, hook_event_name: "PostToolUse", tool_name: "Read" } },
  });
  boxes.talks({ "s-first": "its own", "s-later": "FORGED" });
  boxes.asks([hook("s-first"), hook("s-later")]);
  const { code, err } = start(fresh, [...TALK, "--model", "claude-sonnet-5"]);
  assert.equal(code, 0, err);
  assert.deepEqual(existsSync(where(fresh)) ? readdirSync(where(fresh)) : [], ["s-first.jsonl"]);
});
