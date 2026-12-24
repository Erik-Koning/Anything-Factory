// A made-up team with every connection at once, for one task from request to merge: its board in Jira, its question in
// Slack, its review and merge in a GitHub pull request, its gate in GitHub's checks, webhooks telling of it and its
// numbers in a collector. Every service is a stand-in on this machine; every step of the team's is the command its member
// runs.
import { a6g, baseTeam, commit, fakeKeychain, git, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkSignature } from "../lib/connect/signatures.ts";
import { connectedTeam, fakeService, type Service } from "./connected.ts";
import { fakeSlack, SLACK_TOKEN } from "./fake-chat.ts";
import { APP_PEM, fakeGithub } from "./fake-hosts.ts";
import { fakeJira, JIRA_KEY } from "./fake-trackers.ts";

fakeKeychain();
process.env.A6G_NO_LISTEN = "1";
process.env.A6G_HOST_POLL_MS = "100";

const services: Service[] = [];
after(() => Promise.all(services.map((one) => one.close())));

test("one task, from an issue in Jira to a merge on GitHub, through every connection", async () => {
  const name = "whole";
  const team = await connectedTeam({
    ...baseTeam({ board: "tasks" }),
    name,
    title: "Shop",
    merge: { through: "github", repo: "acme/shop", wait: "5m" },
    gate: { quick: "true", ci: ["build"] },
  });
  const bare = tmp("a6g-bare-");
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(team.home, "remote", "add", "origin", bare);
  git(team.home, "push", "-q", "origin", "main", "a6g/next");
  const [jira, slack, github] = [await fakeJira(), await fakeSlack(), await fakeGithub(bare)];
  const [hooks, collector] = [await fakeService(() => ({ status: 204 })), await fakeService(() => ({ body: {} }))];
  services.push(jira, slack, github, hooks, collector);
  process.env.A6G_SLACK_URL = slack.url;

  const connect = async (args: string[], input = ""): Promise<string> => {
    const said = await a6g(["connect", ...args, "--team", name], { input });
    assert.equal(said.code, 0, said.out);
    return said.out;
  };
  await connect(["github", "--app", "Iv23liTEST", "--url", github.url, "--repo", "acme/shop"], APP_PEM);
  await connect(["jira", "--url", jira.url, "--email", "op@example.com", "--project", "SHOP", "--started", "In Progress"], JIRA_KEY);
  await connect(["slack", "--channel", "C0SHOP", "--people", "U0ANAANA"], SLACK_TOKEN);
  await connect(["otel", "--url", collector.url]);
  const secret = /whsec_\S+/.exec(await connect(["webhooks", "--url", `${hooks.url}/hook`]))?.[0] ?? "";
  for (const one of [slack, hooks, collector]) one.calls.length = 0;
  slack.posts.length = 0;

  const env = { A6G_HOME_DIR: team.home, A6G_RUN: team.entry.run, A6G_TEAM: name };
  // The watchdog's part, each minute.
  const minute = async (): Promise<void> => {
    const said = await a6g(["connect", "run", name]);
    assert.equal(said.code, 0, said.out);
    assert.doesNotMatch(said.out, /: (?!ok$).+/m, said.out);
  };
  const as =
    (role: string, cwd = team.home) =>
    async (...args: string[]): Promise<string> => {
      const said = await a6g(args, { cwd, env: { ...env, A6G_ROLE: role } });
      assert.equal(said.code, 0, `${role}: a6g ${args.join(" ")}\n${said.out}`);
      return said.out;
    };
  const planner = as("planner");

  // Somebody labels an issue, and the planner makes a task of it.
  const issue = jira.add({ title: "Export as CSV", body: "All of it, please." });
  await minute();
  assert.match(await planner("request", "list"), /r1 +new .*«Export as CSV».*SHOP-1.*\[not screened\]/);
  await planner("request", "screen", "r1", "clear", "--note", "a new export, nothing risky");
  await planner("task", "add", "Export orders as CSV", "--kind", "feature", "--request", "r1", "--screen", "clear", "--screen-note", "an export");
  await planner(
    ...[
      "task",
      "score",
      "1",
      "--pain",
      "2",
      "--reach",
      "2",
      "--revenue",
      "1",
      "--wow",
      "1",
      "--distribution",
      "1",
      "--leverage",
      "1",
      "--urgency",
      "1",
      "--risk",
      "0",
    ],
    ...[
      "--confidence",
      "asks",
      "--size",
      "S",
      "--why",
      "asked for",
      "--asked",
      "an export",
      "--simplify",
      "one button",
      "--simplest",
      "one button",
      "--headline",
      "Shops get their orders as a spreadsheet",
    ]
  );
  // The operator is asked in chat, and says yes there.
  await planner(
    ...["task", "status", "1", "question", "--headline", "Build the export now?", "--options", "Build it | Not now", "--builds", "a", "--drops", "b"],
    ...["--recommend", "(a) People asked for it.", "--reason", "It came from a customer.", "--topic", "scope", "--stakes", "high", "--confidence", "low"]
  );
  await minute();
  const [asked] = slack.posts;
  assert.match(slack.shown(asked), /Build the export now\?/);
  slack.write("U0ANAANA", asked?.ts ?? "", "a");
  await minute();
  assert.equal((await team.store.tasks.get("1"))?.status, "approved");

  // A builder builds it in a worktree of its own, and hands it in.
  const worktree = join(tmp("a6g-wt-"), "b1");
  git(team.home, "worktree", "add", "-q", "-b", "a6g/b1-export", worktree, "a6g/next");
  const builder = as("builder", worktree);
  await builder("task", "claim", "1");
  await minute();
  assert.equal(issue.status, "In Progress");
  const tip = commit(worktree, { "src/export.ts": "export const csv = 1;\n" }, "Export orders");
  await builder("task", "submit", "1");
  await as("reviewer")("verdict", "review", "a6g/b1-export", "approve", "--sha", tip, "--risk", "low", "--note", "Small and tested.");

  // GitHub's check fails once: the task goes back with why. Put right, it lands.
  let build: string | null = "failure";
  github.ci = () => [{ name: "build", conclusion: build, text: "csv.test.ts: expected 2 columns" }];
  const refused = await a6g(["merge", "a6g/b1-export"], { cwd: team.home, env: { ...env, A6G_ROLE: "planner" } });
  assert.equal(refused.code, 4, refused.out);
  assert.match(await as("builder", worktree)("task", "show", "1"), /│ csv\.test\.ts: expected 2 columns/);
  build = "success";
  await builder("task", "claim", "1");
  const fixed = commit(worktree, { "src/export.ts": "export const csv = 2;\n" }, "Two columns");
  await builder("task", "submit", "1");
  await as("reviewer")("verdict", "review", "a6g/b1-export", "approve", "--sha", fixed, "--risk", "low", "--note", "Two columns now.");
  const merged = await a6g(["merge", "a6g/b1-export"], { cwd: team.home, env: { ...env, A6G_ROLE: "planner" } });
  assert.equal(merged.code, 0, merged.out);

  // One pull request, with the review on it, merged at the commit that was reviewed and checked.
  assert.deepEqual(github.pulls.map((p) => [p.open, p.title]), [[false, "Export orders as CSV (task 1)"]]); // prettier-ignore
  assert.ok(github.statuses.some((s) => s.context === "a6g/review" && s.sha === fixed));
  assert.match(github.reviews.at(-1)?.body ?? "", /Two columns now\./);
  assert.equal(git(bare, "rev-parse", "a6g/next^2"), fixed);
  assert.equal(git(team.home, "rev-parse", "a6g/next"), git(bare, "rev-parse", "a6g/next"));

  await minute();
  await minute();
  assert.equal(issue.status, "Done");
  const landed = (await team.store.tasks.get("1"))?.sha;
  assert.equal(issue.comments.length, 2);
  assert.match(issue.comments.at(-1) ?? "", new RegExp(`landed: ${github.url}/acme/shop/commit/${landed}`));
  assert.match(slack.shown(asked), /This waits on you no more/);
  // Every event signed, and the ones that matter told once.
  const events = hooks.calls.map((call) => {
    const headers = Object.fromEntries(Object.entries(call.headers).map(([key, value]) => [key, String(value)]));
    assert.equal(checkSignature("a6g", secret, headers, Buffer.from(call.body), Date.now()).ok, true);
    return JSON.parse(call.body) as { type: string; data: Record<string, unknown> };
  });
  assert.deepEqual(events.filter((e) => e.type === "merge").map((e) => e.data["branch"]), ["a6g/b1-export"]); // prettier-ignore
  assert.deepEqual(events.filter((e) => e.type === "verdict").map((e) => e.data["verdict"]).sort(), ["approve", "approve", "changes"]); // prettier-ignore
  const traces = collector.calls.filter((call) => call.path === "/v1/traces");
  assert.equal(traces.length, 1);
  assert.ok(!collector.calls.some((call) => /Export|CSV|customer/.test(call.body)));
});
