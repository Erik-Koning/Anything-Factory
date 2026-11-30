// A member whose turn waits on a person at T3 Code never ends by itself, since nobody answers a member's request: the
// watchdog names it with how long it has waited, tells the planner (lib/t3.ts waitingChildren, lib/commands/watchdog.ts
// memberWaits), and the operator hears of one that lasts. The command known to make Claude Code ask whatever the
// permission mode is refused by the guard before it gets to (lib/guard.ts asksAPerson).
import { fakeWorld, type World } from "./fake-t3.ts";
import { baseTeam, bash, holds, makeRepo } from "./helpers.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { memberWaits } from "../lib/commands/watchdog.ts";
import { asksAPerson } from "../lib/guard.ts";

const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
// A request T3 Code holds for a thread, as its database keeps one.
const request = (w: World, thread: string, { kind = "command", status = "pending", min }: { kind?: string; status?: string; min: number }): void => {
  w.sql(
    `insert into orchestration_v2_projection_runtime_requests (runtime_request_id, thread_id, node_id, kind, status, created_at, resolved_at, payload_json) values ('rq-${thread}-${min}', '${thread}', 'node', '${kind}', '${status}', '${ago(min)}', ${status === "pending" ? "null" : `'${ago(1)}'`}, '{}')`
  );
};
const sends = (w: World): string[] => w.calls().filter((call) => call.startsWith("t3 thread send") && call.includes("member waits:"));

describe("a member that waits on a person", () => {
  test("is named for it, not as quiet, and the planner is told once it has waited five minutes", async () => {
    const w = await fakeWorld();
    try {
      writeFileSync(join(w.run, "planner-thread"), "mcp:planner\n");
      const member = (id: string, updatedMin: number) =>
        w.child({ parent: "mcp:planner", id, instance: "a6g-fixture-builder", status: "running", updatedMin });
      member("b1-asks", 60);
      request(w, "b1-asks", { min: 12 });
      member("b2-just-asked", 2);
      request(w, "b2-just-asked", { min: 2 });
      member("b3-quiet", 120);
      member("b4-answered", 90);
      request(w, "b4-answered", { min: 80, status: "resolved" });
      member("r5-question", 20);
      request(w, "r5-question", { kind: "user_input", min: 20 });

      await w.a6g("watchdog", "run", "fixture");
      const log = readFileSync(join(w.run, "watchdog.log"), "utf8");
      assert.match(log, /members waiting on a person: r5-question \(20 min\); b1-asks \(12 min\)/);
      assert.match(log, /quiet members: b3-quiet; b4-answered;/, "the one waiting on a person isn't also named quiet");
      assert.match(log, /told the planner that b1-asks waits on a person \(12 min\)/);
      assert.equal(sends(w).length, 2, sends(w).join("\n"));
      assert.ok(sends(w).some((call) => /member waits: "b1-asks" \(thread b1-asks\) has waited 12 min for a person to approve a command/.test(call)));
      assert.ok(sends(w).some((call) => /member waits: "r5-question" \(thread r5-question\) asked a question in T3 Code 20 min ago/.test(call)));
      assert.ok(!w.calls().some((call) => call.startsWith("osascript") && call.includes("Members waiting")), "the operator isn't told of one this new");

      // The next runs say nothing more to the planner while the same requests wait.
      await w.a6g("watchdog", "run", "fixture");
      assert.equal(sends(w).length, 2);
    } finally {
      await w.close();
    }
  });

  test("the operator hears of one that has waited half an hour", async () => {
    const w = await fakeWorld();
    try {
      writeFileSync(join(w.run, "planner-thread"), "mcp:planner\n");
      w.child({ parent: "mcp:planner", id: "b7-long", instance: "a6g-fixture-builder", status: "running", updatedMin: 240 });
      request(w, "b7-long", { min: 240 });
      await w.a6g("watchdog", "run", "fixture");
      const log = readFileSync(join(w.run, "watchdog.log"), "utf8");
      assert.match(log, /members waiting on a person: b7-long \(240 min\)/);
      assert.doesNotMatch(log, /quiet members/);
      assert.ok(
        w.calls().some((call) => call.startsWith("osascript") && /Members waiting 30\+ min for a person in T3 Code: b7-long\./.test(call)),
        w.calls().join("\n")
      );
    } finally {
      await w.close();
    }
  });

  test("what the planner is told says what to do with it", () => {
    const command = memberWaits({ title: "b12 · A charity approves", thread: "mcp:1", kind: "command", min: 7 });
    assert.match(command, /^member waits: "b12 · A charity approves" \(thread mcp:1\) has waited 7 min/);
    assert.match(command, /t3_thread_interrupt/);
    assert.match(command, /saves the script to a file/);
    assert.match(memberWaits({ title: "r3", thread: "mcp:2", kind: "user_input", min: 9 }), /t3_pending_request_read/);
  });
});

describe("a command Claude Code would stop to ask a person about", () => {
  test("is one with two dollar signs straight before a bracket, anywhere in it", () => {
    for (const command of [
      "echo 'a $${b} c'",
      'node -e "console.log(`$${amount}`)"',
      "cat <<'EOF'\nconst dollars = (amount) => `$${amount}`;\nEOF",
      "psql -c 'select $$(x)$$'",
      "echo '$$[x]'",
      "node -e 'q(`email like $$${ns}%$$`)'",
    ])
      assert.match(asksAPerson(command) ?? "", /Put that text in a file/, command);
    for (const command of ["echo $$", "echo 'costs $5 or ${amount}'", 'echo "$$ ${x}"', "kill -0 $$ && echo '$(date)'", "echo '$$x $$% $$'"])
      assert.equal(asksAPerson(command), null, command);
  });

  test("is refused for every role of a team, with the way round it", () => {
    const home = makeRepo(baseTeam());
    return holds([
      bash(home, "builder", "cd src && python3 - <<'EOF'\ns = 'const dollars = (amount) => `$${amount}`;'\nEOF", "refuse"),
      bash(home, "reviewer", "node -e 'console.log(`$$${ns}%$$`)'", "refuse"),
      bash(home, "planner", "echo '$$(x)'", "refuse"),
      bash(home, "builder", 'echo "it costs $5" && echo $$', "allow"),
      bash(home, "builder", "node -e 'console.log(`${1 + 1}`)'", "allow"),
    ]);
  });
});
