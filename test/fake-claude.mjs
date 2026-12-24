#!/usr/bin/env node
// Stands in for Claude Code in the containers of test/escape.test.ts, in the ways the sandbox meets it: it takes a
// prompt a line on standard input ({"run": "<command>"}), and around each command runs the plugin's own hooks as
// hooks.json has them; it keeps a conversation in CLAUDE_CONFIG_DIR; and it runs the Stop hook before it ends.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const session = after("--resume") ?? after("--session-id") ?? "none";
const plugin = after("--plugin-dir");
const agent = after("--agent");
const hooks = plugin ? JSON.parse(readFileSync(join(plugin, "hooks/hooks.json"), "utf8")).hooks : {};
const hook = (event, more = {}) => {
  let last = { status: 0, stdout: "", stderr: "" };
  for (const { matcher, hooks: each } of hooks[event] ?? [])
    if (!matcher || matcher === "*" || new RegExp(`^(?:${matcher})$`).test(more.tool_name ?? more.source ?? ""))
      for (const { command } of each) {
        const input = JSON.stringify({
          hook_event_name: event,
          session_id: session,
          agent_type: agent,
          cwd: process.cwd(),
          transcript_path: "/etc/passwd",
          ...more,
        });
        last = spawnSync("sh", ["-c", command], { input, encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: plugin } });
        if (last.status === 2) return last;
      }
  return last;
};
const folder = join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
mkdirSync(folder, { recursive: true });
const started = hook("SessionStart", { source: "startup" });
say({ started: started.status, args, said: started.stdout + started.stderr });
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.request) {
    say({ servers: message.request.servers });
    continue;
  }
  const call = { tool_name: message.tool ?? "Bash", tool_input: message.input ?? { command: message.run } };
  // {"past": true}: a member that got a command past the guard, so what stops it is the container.
  const judged = message.past ? { status: 0 } : hook("PreToolUse", call);
  if (judged.status === 2) {
    say({ refused: judged.stderr });
    continue;
  }
  const done = spawnSync("sh", ["-c", message.run ?? "true"], { encoding: "utf8", timeout: 240_000 });
  const noted = hook("PostToolUse", call);
  appendFileSync(join(folder, `${session}.jsonl`), `${JSON.stringify({ ran: message.run })}\n`);
  say({ code: done.status, out: `${done.stdout}${done.stderr}`, noted: noted.status, said: noted.stderr });
}
const stopped = hook("Stop");
say({ stopped: stopped.status, said: stopped.stderr });
