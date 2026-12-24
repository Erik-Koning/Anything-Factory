// `t3 thread start` for tests that follow the thread (FAKE_T3_DB): it's put in the database with a turn under way, as
// T3 Code does, and its brief kept beside it.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
// FAKE_T3_START: "refuses" starts nothing; "loses" starts it and never says so, as a CLI cut off half way.
if (process.env.FAKE_T3_START === "refuses") {
  console.error("no session");
  process.exit(1);
}
const [, , project, prompt, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
const id = randomUUID();
const now = new Date().toISOString();
const q = (text) => `'${String(text).replaceAll("'", "''")}'`;
const payload = JSON.stringify({ worktreePath: null, modelSelection: { model: option("--model") } });
execFileSync("sqlite3", [
  process.env.FAKE_T3_DB,
  `insert into orchestration_v2_projection_threads (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, archived_at, payload_json, provider_instance_id) values (${[id, project, option("--title"), "claudeAgent", "full-access", "default", now, now].map(q).join(", ")}, null, ${q(payload)}, ${q(option("--provider"))});
   insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) values (${q(`run-${id}`)}, ${q(id)}, 1, 'claudeAgent', 'running', ${q(now)}, '{}');`,
]);
appendFileSync(
  `${process.env.FAKE_T3_DB}.starts`,
  `${JSON.stringify({ id, prompt, instance: option("--provider"), title: option("--title"), worktree: option("--worktree") })}\n`
);
if (process.env.FAKE_T3_START === "loses") process.exit(1);
console.log(JSON.stringify({ threadId: id }));
