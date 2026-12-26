import { tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { budgetCheck } from "../lib/budget.ts";
import { readLimits } from "../lib/holds.ts";
import { gate, parseUsageReport, type SubscriptionState, whyUnread, withGuess, withReading } from "../lib/subscriptions.ts";
import { type Limits, holdOf } from "../lib/tasks/controls.ts";
import { fileStore } from "../lib/tasks/files.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { describeSpend, type Spend } from "../lib/tasks/spend.ts";
import { collectHours, encodePath } from "../lib/usage.ts";

// What `claude -p /usage --output-format stream-json --verbose` prints, as Claude Code 2.1.309 does.
const report = (percent: number | null) =>
  [
    JSON.stringify({ type: "system", subtype: "init" }),
    JSON.stringify({
      type: "assistant",
      usage_report: {
        session: { total_cost_usd: 0 },
        rate_limits:
          percent === null
            ? null
            : {
                limits: [
                  {
                    kind: "weekly_all",
                    group: "weekly",
                    percent,
                    resets_at: "2026-11-08T16:00:00.684783+00:00",
                    scope: null,
                    severity: "normal",
                    is_active: true,
                  },
                  {
                    kind: "weekly_scoped",
                    group: "weekly",
                    percent: 3,
                    resets_at: "2026-11-08T16:00:00+00:00",
                    scope: { model: { display_name: "Fable" }, surface: null },
                  },
                ],
              },
      },
    }),
    JSON.stringify({ type: "result", subtype: "success" }),
  ].join("\n");

describe("reading a subscription's usage", () => {
  test("the weekly limit across all models, when it resets, and a model's own limit; nothing without a report", () => {
    assert.deepEqual(parseUsageReport(report(52)), {
      percent: 52,
      resetsAt: "2026-11-08T16:00:00.684Z",
      session: null,
      scoped: [{ model: "Fable", percent: 3, resetsAt: "2026-11-08T16:00:00.000Z" }],
      extra: null,
    });
    assert.equal(parseUsageReport(report(null)), null, "an API key, or a token without the scope");
    assert.equal(parseUsageReport("not json\n{}"), null);
  });

  test("one subscription's week in dollars: what this machine spent since the week began over the share used; the median of the newest", () => {
    const empty: SubscriptionState = { readings: {}, estimates: [], week: null };
    // The week began on 1 November at 16:00 UTC (it resets on the 8th).
    const hours = { "2026-11-01T15": 100, "2026-11-01T16": 300, "2026-11-02T10": 200 };
    const at = { percent: 50, resetsAt: "2026-11-08T16:00:00.000Z", scoped: [] };
    let state = withReading(empty, "default", at, hours, new Date("2026-11-02T12:00:00Z"));
    assert.equal(state.readings["default"]?.spent, 500);
    assert.equal(state.week, 1000);
    state = withReading(state, "default", { ...at, percent: 25 }, hours, new Date("2026-11-02T13:00:00Z"));
    state = withReading(state, "default", { ...at, percent: 40 }, hours, new Date("2026-11-02T14:00:00Z"));
    assert.deepEqual(
      state.estimates.map((e) => e.dollars),
      [1000, 2000, 1250]
    );
    assert.equal(state.week, 1250);
    // Too little of the week used to say: the reading is kept, the estimate isn't.
    const early = withReading(empty, "default", { ...at, percent: 4 }, hours);
    assert.deepEqual([early.estimates, early.week, early.readings["default"]?.percent], [[], null, 4]);
  });

  test("every session on the machine counts, the operator's own too, by UTC hour; long-untouched transcripts are passed over", () => {
    const root = tmp("a6g-hours-");
    const dir = join(root, "projects", encodePath("/Users/x/anything"));
    mkdirSync(dir, { recursive: true });
    const now = new Date("2026-11-02T12:30:00Z");
    const line = (id: string, at: string) =>
      JSON.stringify({ type: "assistant", timestamp: at, message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1_000_000 } } });
    writeFileSync(
      join(dir, "mine.jsonl"),
      [line("a", "2026-11-02T11:10:00Z"), line("b", "2026-11-02T11:50:00Z"), line("c", "2026-11-02T12:05:00Z"), ""].join("\n")
    );
    writeFileSync(join(dir, "old.jsonl"), [line("d", "2026-07-01T10:00:00Z"), ""].join("\n"));
    const old = new Date("2026-07-01T10:00:00Z");
    utimesSync(join(dir, "old.jsonl"), old, old);
    assert.deepEqual(collectHours(join(root, "hours.json"), [dir], now), { "2026-11-02T11": 8, "2026-11-02T12": 4 });
  });
});

const limits = (fields: Partial<Limits> = {}): Limits => ({
  daily: null,
  weekly: 50,
  total: null,
  since: "2026-10-01T00:00:00.000Z",
  autoResume: false,
  unit: "subscription",
  ...fields,
});
const spend = (fields: Partial<Spend> = {}): Spend => ({
  day: "2026-11-04",
  today: 0,
  week: 0,
  total: 0,
  since: null,
  unpriced: 0,
  at: "",
  subscriptionWeek: 1000,
  ...fields,
});
const graph: Task[] = [{ ...newTask({ team: "app", title: "a", kind: "feature", status: "building", by: "planner" }), id: "7", version: 1 }];

describe("a subscription whose usage can't be read", () => {
  test("why, in a line: a time-out, no Claude Code, how it ended and what it printed, and never a token", () => {
    const ran = (fields: Partial<Parameters<typeof whyUnread>[0]>) => whyUnread({ status: 0, stdout: "", stderr: "", ...fields });
    const error = (code: string) => Object.assign(new Error(code), { code });
    assert.equal(ran({ status: null, error: error("ETIMEDOUT") }), "claude -p /usage didn't answer within 90 seconds");
    assert.equal(ran({ status: null, error: error("ENOENT") }), "there's no claude on the PATH");
    assert.equal(ran({ status: 1 }), "claude -p /usage ended with exit status 1, and printed nothing");
    assert.equal(
      ran({ status: 1, stdout: `${report(null)}\n${JSON.stringify({ type: "result", is_error: true, result: "Not signed in · Please run /login" })}` }),
      'claude -p /usage ended with exit status 1, and printed "Not signed in · Please run /login"'
    );
    assert.equal(ran({ stdout: report(null) }), "claude -p /usage gave no usage report, and printed nothing");
    const key = `sk-ant-api03-${"Ab3dE5fG7h".repeat(9)}-AA`;
    for (const stderr of [`invalid key ${key}`, `Authorization: Bearer ${"q7W2e9R4t1".repeat(4)}`, `token=${"q7W2e9R4".repeat(2)}`]) {
      const why = ran({ status: 1, stderr });
      assert.doesNotMatch(why, /Ab3dE5|q7W2e9/, why);
      assert.match(why, /exit status 1/);
    }
    assert.ok(ran({ status: 1, stderr: "x y ".repeat(500) }).length < 300);
  });

  const RESET = "2026-11-08T16:00:00.000Z";
  const state: SubscriptionState = {
    readings: { work: { account: "work", at: "2026-11-08T12:00:00.000Z", percent: 80, resetsAt: RESET, scoped: [], spent: 400 } },
    estimates: [{ at: "2026-11-08T12:00:00.000Z", account: "work", dollars: 500 }],
    week: 500,
  };
  const names = ["work", "spare"];
  const now = new Date("2026-11-10T16:00:00.000Z");
  const hours = { "2026-11-08T12": 300, "2026-11-08T17": 100, "2026-11-10T09": 160 };

  test("after its week reset, what the factory counted since is what it's held to: an estimate, and only where you set a limit", () => {
    const guessed = withGuess(state, "work", hours, now);
    assert.deepEqual(guessed.guesses?.["work"], { at: now.toISOString(), percent: 52, resetsAt: "2026-11-15T16:00:00.000Z" });
    const at = (weekly: number | null, of = guessed) => gate("work", of, weekly === null ? {} : { work: { weekly } }, names, now);
    assert.deepEqual(at(50), {
      ...{ open: false, exhausted: false, room: false, kind: "limit", until: "2026-11-15T16:00:00.000Z" },
      why: "work is at about 52% of its week, by what was used on this Mac since its usage could last be read, and its limit is 50%",
    });
    assert.equal(at(50, state).open, true, "without it, nothing would hold it");
    assert.deepEqual([at(60).open, at(60).room, at(55).room], [true, true, false]);
    assert.equal(at(null).open, true, "no limit of yours: open until Claude says otherwise");
    assert.equal(gate("spare", guessed, { all: { weekly: 50 } }, names, now).kind, "all");
    // Its week over too, it says nothing; a reading takes its place.
    assert.equal(gate("work", guessed, { work: { weekly: 50 } }, names, new Date("2026-11-15T16:00:01.000Z")).open, true);
    const read = withReading(guessed, "work", { percent: 10, resetsAt: "2026-11-15T16:00:00.000Z", scoped: [] }, hours, now);
    assert.equal(read.guesses?.["work"], undefined);
    // Two weeks on, only this one's counts.
    assert.equal(withGuess(state, "work", hours, new Date("2026-11-17T16:00:00.000Z")).guesses?.["work"]?.percent, 0);
  });

  test("within the week it was last read in, it's that reading and what was used since", () => {
    const later = new Date("2026-11-08T15:00:00.000Z");
    const guessed = withGuess(state, "work", { "2026-11-05T12": 400, "2026-11-08T13": 25 }, later);
    assert.deepEqual(guessed.guesses?.["work"], { at: later.toISOString(), percent: 85, resetsAt: RESET });
    assert.equal(gate("work", guessed, { work: { weekly: 85 } }, names, later).open, false);
    assert.equal(gate("work", guessed, { work: { weekly: 90 } }, names, later).open, true);
    // Nobody knows what its week comes to: nothing to go by.
    assert.equal(withGuess({ ...state, estimates: [], week: null }, "work", hours, later).guesses, undefined);
  });
});

describe("budgets in shares of a subscription", () => {
  test("a share is that much of a subscription's week in dollars; over 100% is more than one subscription's worth", () => {
    assert.equal(budgetCheck("app", limits(), spend({ week: 399 }), [], graph, false).control, null);
    const near = budgetCheck("app", limits(), spend({ week: 400 }), [], graph, false);
    assert.match(near.warn[0]?.text ?? "", /spent 40% of the 50% a week budget \(shares of a subscription's week\)/);
    assert.equal(budgetCheck("app", limits(), spend({ week: 500 }), [], graph, false).control?.scope, "tasks");
    // One and a half subscriptions' week.
    assert.equal(budgetCheck("app", limits({ weekly: 150 }), spend({ week: 1400 }), [], graph, false).control, null);
    assert.equal(budgetCheck("app", limits({ weekly: 150 }), spend({ week: 1500 }), [], graph, false).control?.scope, "tasks");
  });

  test("before the subscription is measured, a budget in shares isn't checked, and says so once", () => {
    const move = budgetCheck("app", limits({ daily: 10 }), spend({ week: 5000, today: 5000, subscriptionWeek: null }), [], graph, false);
    assert.equal(move.control, null);
    assert.deepEqual(
      move.warn.map((w) => w.key),
      ["budget-unmeasured"]
    );
  });

  test("the spend line speaks in shares when the budget does", () => {
    assert.equal(
      describeSpend(spend({ today: 20, week: 450, total: 900 }), limits()),
      "Spent: 2% today, 45% this week of 50%, 90% in all (shares of one subscription's week, about $1,000 API-equivalent)."
    );
    assert.match(describeSpend(spend({ week: 450 }), { ...limits(), unit: "usd" }), /\(this week is 45% of a subscription's week\)/);
  });
});

describe("a6g budget in percent, a6g subscriptions, and the watchdog", () => {
  async function world() {
    const { fakeWorld } = await import("./fake-t3.ts");
    const w = await fakeWorld();
    const file = join(w.a6gHome, "teams", "fixture.json");
    write(join(w.a6gHome, "teams"), {
      "fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), tasks: { store: "files", database: "a6g", lead: null } },
    });
    write(w.run, { "planner-thread": "mcp:planner\n" });
    const store = fileStore(w.run, "fixture");
    await store.tasks.createAs("7", newTask({ team: "fixture", title: "being built", kind: "feature", status: "building", by: "planner" }));
    return { w, store };
  }

  test("limits as percentages, over 100% too; one unit for the whole budget", async () => {
    const { w } = await world();
    try {
      const set = await w.a6g("budget", "fixture", "--weekly", "60%", "--total", "250%");
      assert.equal(set.code, 0, set.out);
      assert.match(set.out, /none a day, 60% a week, 250% in all since .* \(each a share of one subscription's weekly limit\)/);
      assert.match(set.out, /the subscription hasn't been measured yet/);
      assert.equal(readLimits(w.run)?.unit, "subscription");
      assert.notEqual((await w.a6g("budget", "fixture", "--daily", "10", "--weekly", "5%")).code, 0);
      const dollars = await w.a6g("budget", "fixture", "--daily", "40");
      assert.match(dollars.out, /\$40 a day, none a week, none in all .*the limits that were in percent and weren't given again are dropped/);
      assert.equal(readLimits(w.run)?.unit, "usd");
      assert.notEqual((await w.a6g("budget", "fixture", "--weekly", "20000%")).code, 0);
    } finally {
      await w.close();
    }
  });

  test("the watchdog measures spend in shares of the subscription it last read, and holds the team to them", async () => {
    const { w, store } = await world();
    try {
      write(join(w.a6gHome, "subscriptions"), {
        "state.json": {
          readings: {
            default: {
              account: "default",
              at: new Date().toISOString(),
              percent: 30,
              resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
              scoped: [],
              spent: 150,
            },
          },
          estimates: [{ at: new Date().toISOString(), account: "default", dollars: 500 }],
          week: 500,
        },
      });
      assert.match((await w.a6g("subscriptions")).out, /default \(this Mac's own login\): 30% of this week used.*\n.*about \$500 API-equivalent/);
      // 1% of a $500 week is $5; the team spends $5.25 of it.
      assert.equal((await w.a6g("budget", "fixture", "--daily", "1%")).code, 0);
      const transcripts = join(w.root, "home", ".claude", "projects", encodePath(w.home));
      mkdirSync(transcripts, { recursive: true });
      writeFileSync(
        join(transcripts, "p.jsonl"),
        `${JSON.stringify({ type: "agent-setting", agentSetting: "a6g:planner" })}\n${JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), gitBranch: "a6g/next", message: { id: "m", model: "claude-opus-5-5", usage: { input_tokens: 1_312_500 } } })}\n`
      );
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      const spent = JSON.parse(readFileSync(join(w.run, "spend.json"), "utf8"));
      assert.deepEqual(
        [spent.subscriptionWeek, spent.subscriptions],
        [500, [{ account: "default", percent: 30, resetsAt: spent.subscriptions[0].resetsAt }]]
      );
      assert.equal(holdOf(await store.controls.all())?.scope, "tasks");
      assert.match(readFileSync(join(w.run, "watchdog.log"), "utf8"), /1\.1% of the 1% a day budget \(shares of a subscription's week\) is spent/);
      assert.match(
        (await w.a6g("status", "fixture")).out,
        /Spent: 1\.1% today of 1%, 1\.1% this week, 1\.1% since \d{4}-\d{2}-\d{2} \(shares of one subscription's week, about \$500 API-equivalent\)/
      );
    } finally {
      await w.close();
    }
  });

  test("subscriptions: another account is its own Claude Code config folder, and the last one stays", async () => {
    const { w } = await world();
    try {
      assert.notEqual((await w.a6g("subscriptions", "add", "second", "--config-dir", join(w.root, "nowhere"))).code, 0);
      const dir = join(w.root, "claude-two");
      mkdirSync(dir);
      assert.equal((await w.a6g("subscriptions", "add", "second", "--config-dir", dir)).code, 0);
      assert.match(
        (await w.a6g("subscriptions")).out,
        /default \(this Mac's own login\): not read yet\n.*not signed in.*\n {2}second \(.*claude-two\): not read yet/
      );
      assert.equal((await w.a6g("subscriptions", "remove", "second")).code, 0);
      assert.notEqual((await w.a6g("subscriptions", "remove", "default")).code, 0);
    } finally {
      await w.close();
    }
  });

  test("one signed out is held, and one whose sign-in ends within the week is said, each with what signs it in", async () => {
    const { w } = await world();
    try {
      const dir = join(w.a6gHome, "logins", "work");
      assert.equal((await w.a6g("subscriptions", "add", "work")).code, 0);
      writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-work-1", emailAddress: "work@example.com" } }));
      const bin = tmp("a6g-claude-");
      w.env["PATH"] = `${bin}:${w.env["PATH"]}`;
      const state = () => JSON.parse(readFileSync(join(w.a6gHome, "subscriptions", "state.json"), "utf8")) as SubscriptionState;

      // Signed out: no usage report, and Claude Code says so.
      writeFileSync(join(bin, "claude"), `#!/bin/sh\nif [ "$1" = auth ]; then echo '{"loggedIn": false, "authMethod": "none"}'; exit 0; fi\nexit 1\n`, {
        mode: 0o755,
      });
      const out = await w.a6g("subscriptions", "check");
      assert.match(
        out.out,
        /the work subscription is signed out of Claude: its teams don't run on it until it's signed in again \(a6g subscriptions signin work\)/
      );
      assert.doesNotMatch(out.out, /couldn't read the work subscription's usage/);
      assert.ok(state().held?.["work"], "its teams are held");

      assert.match((await w.a6g("subscriptions")).out, /closed: work is signed out of Claude \(a6g subscriptions signin work\)/);

      // Signed in again, its report read, but its sign-in ends in two days: said, with what signs it in again; it's
      // open to its teams again.
      const ends = new Date(Date.now() + 2 * 86_400_000).toISOString();
      writeFileSync(
        join(bin, "claude"),
        `#!/bin/sh\nif [ "$1" = auth ]; then echo '{"loggedIn": true, "loginExpiresAt": "${ends}"}'; exit 0; fi\ncat <<'EOF'\n${report(40)}\nEOF\n`,
        { mode: 0o755 }
      );
      const ending = await w.a6g("subscriptions", "check");
      assert.match(
        ending.out,
        /the work subscription's sign-in ends .+, and can't be renewed in place: sign it in again before then \(a6g subscriptions signin work\), or the teams on it stop/
      );
      assert.equal(state().held?.["work"], undefined, "open again once it's signed in");
      // A sign-in that ends in a month isn't news.
      writeFileSync(
        join(bin, "claude"),
        `#!/bin/sh\nif [ "$1" = auth ]; then echo '{"loggedIn": true, "loginExpiresAt": "${new Date(Date.now() + 30 * 86_400_000).toISOString()}"}'; exit 0; fi\ncat <<'EOF'\n${report(40)}\nEOF\n`,
        { mode: 0o755 }
      );
      assert.doesNotMatch((await w.a6g("subscriptions", "check")).out, /sign-in ends/);
    } finally {
      await w.close();
    }
  });

  test("one that can't be read says why, is held to an estimate, and is told of once after an hour and once when it's back", async () => {
    const { w } = await world();
    try {
      const dir = join(w.a6gHome, "logins", "work");
      assert.equal((await w.a6g("subscriptions", "add", "work")).code, 0);
      assert.equal((await w.a6g("subscriptions", "limit", "work", "--weekly", "50%")).code, 0);
      const file = join(w.a6gHome, "subscriptions", "state.json");
      const state = () => JSON.parse(readFileSync(file, "utf8")) as SubscriptionState;
      const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
      // Read three hours ago; its week, about $10, reset two hours ago, and $5.25 was used on it since.
      const reading = { account: "work", at: ago(3), percent: 80, resetsAt: ago(2), scoped: [], spent: 8 };
      write(join(w.a6gHome, "subscriptions"), {
        "state.json": { readings: { work: reading }, estimates: [{ at: ago(3), account: "work", dollars: 10 }], week: 10 },
      });
      write(join(dir, "projects", "-somewhere"), {
        "s.jsonl": `${JSON.stringify({ type: "assistant", timestamp: ago(0.1), message: { id: "m", model: "claude-opus-5-5", usage: { input_tokens: 1_312_500 } } })}\n`,
      });
      // This Mac's own login beside it, never read: one on an API key has no usage to report.
      mkdirSync(join(w.root, "home", ".claude"), { recursive: true });
      const bin = tmp("a6g-claude-");
      w.env["PATH"] = `${bin}:${w.env["PATH"]}`;
      const claude = (usage: string) =>
        writeFileSync(join(bin, "claude"), `#!/bin/sh\nif [ "$1" = auth ]; then echo '{"loggedIn": true}'; exit 0; fi\n${usage}\n`, { mode: 0o755 });
      claude("echo 'the service is unavailable' >&2; exit 3");
      const checked = await w.a6g("subscriptions", "check");
      assert.match(
        checked.out,
        /couldn't read the work subscription's usage: claude -p \/usage ended with exit status 3, and printed "the service is unavailable"/
      );
      assert.match(
        checked.out,
        /closed: work is at about 53% of its week, by what was used on .* since its usage could last be read, and its limit is 50%/
      );
      assert.match(checked.out, /work \(.*\): .*stale: last read .*, and not since \(claude -p \/usage ended with exit status 3/);

      const told = (what: RegExp) => w.calls().filter((call) => call.startsWith("osascript") && what.test(call)).length;
      const pass = async () => {
        rmSync(join(w.a6gHome, ".stamp-subscriptions"), { force: true });
        rmSync(join(w.a6gHome, ".stamp-full-run"), { force: true });
        assert.equal((await w.a6g("watchdog", "run")).code, 0);
      };
      await pass();
      assert.equal(told(/usage/), 0, "one that failed for a moment isn't news");
      const unread = Object.entries(state().unread ?? {}).map(([name, note]) => [name, { ...note, since: ago(1.1) }]);
      assert.deepEqual(unread.map(([name]) => name).sort(), ["default", "work"]);
      write(join(w.a6gHome, "subscriptions"), { "state.json": { ...state(), unread: Object.fromEntries(unread) } });
      await pass();
      await pass();
      assert.equal(told(/The work subscription's usage couldn't be read for over an hour/), 1, w.calls().join("\n"));
      assert.equal(told(/default/), 0);
      claude(`cat <<'EOF'\n${report(12)}\nEOF`);
      await pass();
      await pass();
      assert.equal(told(/The work subscription's usage is read again: 12% of its week is used/), 1, w.calls().join("\n"));
      assert.deepEqual([state().unread, state().guesses], [undefined, undefined]);
    } finally {
      await w.close();
    }
  });

  test("a subscription keeps its account: signed in to another since, it's held and not read, until it's back or that one is made its own", async () => {
    const { w } = await world();
    try {
      // Claude Code's usage report, whatever folder it's asked in.
      const bin = tmp("a6g-claude-");
      writeFileSync(join(bin, "claude"), `#!/bin/sh\ncat <<'EOF'\n${report(40)}\nEOF\n`, { mode: 0o755 });
      w.env["PATH"] = `${bin}:${w.env["PATH"]}`;
      const signed = (dir: string, login: string, email: string) =>
        writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: login, emailAddress: email, planDisplayName: "Max" } }));
      const listed = () =>
        (JSON.parse(readFileSync(join(w.a6gHome, "subscriptions.json"), "utf8")) as { name: string; login?: string; email?: string }[]).filter(
          (a) => a.name === "work"
        );
      const state = () => JSON.parse(readFileSync(join(w.a6gHome, "subscriptions", "state.json"), "utf8")) as SubscriptionState;

      // No folder given: one of a6g's, signed in from the terminal (none here, so it says how).
      const dir = join(w.a6gHome, "logins", "work");
      const added = await w.a6g("subscriptions", "add", "work");
      assert.equal(added.code, 0, added.out);
      assert.ok(added.out.includes(`not signed in yet: CLAUDE_CONFIG_DIR=${dir} claude auth login`), added.out);
      signed(dir, "u-work-1", "work@example.com");
      const read = await w.a6g("subscriptions", "check");
      assert.match(read.out, /work keeps work@example\.com as its own/);
      assert.match(read.out, /work \(.*logins\/work\): 40% of this week used/);
      const first = state().readings["work"]?.at;
      assert.deepEqual(
        listed().map((a) => [a.name, a.login, a.email]),
        [["work", "u-work-1", "work@example.com"]]
      );

      // A sign-in to another account there: held, and that account's report isn't read as its.
      signed(dir, "u-home-1", "home@example.com");
      const held = await w.a6g("subscriptions", "check");
      assert.match(held.out, /work is signed in to home@example\.com, not work@example\.com: its teams don't run on it until/);
      assert.match(
        held.out,
        /signed in to Max as home@example\.com \(account u-home-1\), not work@example\.com, its own; .*closed: work is signed in to another Claude account than its own \(a6g subscriptions signin work\)/
      );
      assert.ok(state().held?.["work"]);
      assert.equal(state().readings["work"]?.at, first, "the reading before it stays the last");
      const refused = await w.a6g("subscriptions", "signin", "work");
      assert.notEqual(refused.code, 0);
      assert.ok(
        refused.out.includes(
          `its teams still don't run on it. Sign it in to its own (CLAUDE_CONFIG_DIR=${dir} claude auth login --email work@example.com)`
        ),
        refused.out
      );
      assert.match((await w.a6g("doctor")).out, /subscription work: signed in to home@example\.com, not work@example\.com, so its teams don't run on it/);

      // Back on its own: read, and open again.
      signed(dir, "u-work-1", "work@example.com");
      const back = await w.a6g("subscriptions", "check");
      assert.match(back.out, /work is signed in to its own account again: its teams run on it/);
      assert.match(back.out, /work \(.*\): 40% of this week used.*\n.*as work@example\.com \(account u-work-1\); .*; open/);
      assert.equal(state().held, undefined);

      // Or the other account made its own, on purpose.
      signed(dir, "u-home-1", "home@example.com");
      await w.a6g("subscriptions", "check");
      const switched = await w.a6g("subscriptions", "signin", "work", "--switch");
      assert.equal(switched.code, 0, switched.out);
      assert.match(
        switched.out,
        /work is signed in to home@example\.com \(account u-home-1\), its own account from now on .*; its teams run on it again at the watchdog's next reading/
      );
      assert.deepEqual(
        listed().map((a) => [a.login, a.email]),
        [["u-home-1", "home@example.com"]]
      );
      assert.match((await w.a6g("subscriptions", "check")).out, /work \(.*\): 40% of this week used/);
      assert.equal(state().held, undefined);
    } finally {
      await w.close();
    }
  });
});
