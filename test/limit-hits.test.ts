// A request Claude turns away at Fable's own limit, read from the transcripts (lib/usage.ts limitHitOf), moves the
// subscription's roles on Fable to Opus on the same watchdog run (lib/subscriptions.ts noteLimitHits, fallbackFor),
// without waiting for a /usage report to say the limit is used up.
import { tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { chooseFor, fallbackFor, gate, noteLimitHits, type SubscriptionState, subscriptionState, withReading } from "../lib/subscriptions.ts";
import { instance } from "../lib/t3.ts";
import { collectUsage, encodePath, limitHitOf } from "../lib/usage.ts";
import { A6G_HOME } from "../lib/paths.ts";

const FABLE = "claude-fable-5-2";
const OPUS = "claude-opus-5-6";
// 2026-11-29 16:00 UTC, as Claude Code writes a limit's reset: epoch seconds.
const RESET = 1795968000;
// The line Claude Code 2.1 writes when a request is turned away at a limit, trimmed to what's read.
const turnedAway = (words: string, at: string, id = "msg_limit") =>
  JSON.stringify({
    type: "assistant",
    timestamp: at,
    error: "rate_limit",
    apiError: "usage_limit_reached",
    apiErrorStatus: 429,
    quotaLimits: { status: "rejected", resetsAt: RESET, rateLimitType: "seven_day_overage_included" },
    isApiErrorMessage: true,
    message: { id, model: "<synthetic>", role: "assistant", content: [{ type: "text", text: words }] },
  });
const FABLE_WORDS =
  "You've hit your Fable limit · resets 11am (America/Toronto). Switch to another model, or manage usage credits at https://claude.ai/settings/usage, to continue.";
const request = (at: string, id: string) =>
  JSON.stringify({
    type: "assistant",
    timestamp: at,
    message: { id, model: FABLE, usage: { input_tokens: 10, output_tokens: 5 } },
  });
const clearState = (): void => {
  mkdirSync(join(A6G_HOME, "subscriptions"), { recursive: true });
  writeFileSync(join(A6G_HOME, "subscriptions", "state.json"), JSON.stringify({ readings: {}, estimates: [], week: null }));
};

describe("a request Claude turned away at a limit, in a transcript", () => {
  test("names the model's own limit and when it resets; the limit across all models names none; any other line is none", () => {
    const hit = limitHitOf(JSON.parse(turnedAway(FABLE_WORDS, "2026-11-29T02:10:07.976Z")), "s1");
    assert.deepEqual(hit, { at: new Date("2026-11-29T02:10:07.976Z"), family: "fable", resetsAt: new Date("2026-11-29T16:00:00Z"), session: "s1" });
    const across = limitHitOf(JSON.parse(turnedAway("You've hit your limit · resets 4pm (Europe/London).", "2026-11-29T02:10:07Z")), "s1");
    assert.equal(across?.family, null);
    assert.equal(limitHitOf(JSON.parse(request("2026-11-29T02:00:00Z", "m1")), "s1"), null);
    // Turned away for a moment, not at a limit of the subscription's: the next try goes through.
    const throttled = JSON.parse(turnedAway("API Error: Request rejected (429) · this may be a temporary capacity issue", "2026-11-29T02:10:07Z"));
    delete throttled.quotaLimits;
    delete throttled.apiError;
    assert.equal(limitHitOf(throttled, "s1"), null);
    // A line that doesn't say when: the reset is left to noteLimitHits.
    const undated = JSON.parse(turnedAway(FABLE_WORDS, "2026-11-29T02:10:07Z"));
    delete undated.quotaLimits;
    assert.equal(limitHitOf(undated, "s1")?.resetsAt, null);
  });

  test("the usage collector hears each once, by subscription, and counts it as no request", () => {
    const run = tmp("a6g-run-");
    const dir = tmp("a6g-transcripts-");
    // The session's agent first, as Claude Code writes it: what makes its requests a role's, counted.
    writeFileSync(
      join(dir, "session-1.jsonl"),
      [
        JSON.stringify({ type: "agent-setting", agentSetting: "a6g:planner" }),
        request("2026-11-29T02:00:00Z", "m1"),
        turnedAway(FABLE_WORDS, "2026-11-29T02:10:07Z"),
        "",
      ].join("\n")
    );
    const heard: string[] = [];
    const collect = () =>
      collectUsage({
        run,
        team: "app",
        machine: "studio",
        dirs: { work: [dir] },
        limited: (account, hit) => heard.push(`${account} ${hit.family} ${hit.resetsAt?.toISOString()}`),
      });
    const days = collect();
    assert.deepEqual(heard, ["work fable 2026-11-29T16:00:00.000Z"]);
    assert.equal(
      days[0]?.rows.reduce((n, r) => n + r.requests, 0),
      1,
      "the request alone is counted"
    );
    collect();
    assert.equal(heard.length, 1, "read once");
  });
});

describe("noted at once, and held until it resets", () => {
  const NOW = new Date("2026-11-29T02:12:00Z");
  test("a role on Fable runs on Opus until the reset Claude gave; a later /usage report doesn't undo it", () => {
    clearState();
    const said = noteLimitHits(
      [{ account: "work", family: "fable", resetsAt: new Date("2026-11-29T16:00:00Z"), at: new Date("2026-11-29T02:10:07Z") }],
      NOW
    );
    assert.deepEqual(said, [
      "work's Fable limit turned a request away at 2026-11-29T02:10:07.000Z: its roles on it run on Opus until 2026-11-29T16:00:00.000Z",
    ]);
    let state: SubscriptionState = subscriptionState();
    assert.deepEqual(fallbackFor(FABLE, "work", state, NOW), {
      from: FABLE,
      model: OPUS,
      subscription: "work",
      until: "2026-11-29T16:00:00.000Z",
      why: "work's Fable limit is used up",
    });
    assert.equal(fallbackFor(OPUS, "work", state, NOW), null, "Opus has no fallback");
    assert.equal(fallbackFor(FABLE, "sales", state, NOW), null, "another subscription keeps Fable");
    // A /usage report that doesn't name the limit yet replaces the reading, and keeps the hit.
    state = withReading(state, "work", { percent: 72, resetsAt: "2026-12-04T16:00:00Z", scoped: [] }, {}, NOW);
    assert.equal(fallbackFor(FABLE, "work", state, NOW)?.model, OPUS);
    // Past its reset: Fable again.
    assert.equal(fallbackFor(FABLE, "work", state, new Date("2026-11-29T16:00:01Z")), null);
  });

  test("the same hit again says nothing; one without a reset holds an hour; spent ones are dropped", () => {
    clearState();
    const hit = { account: "work", family: "fable", resetsAt: new Date("2026-11-29T16:00:00Z"), at: new Date("2026-11-29T02:10:07Z") };
    assert.equal(noteLimitHits([hit], NOW).length, 1);
    assert.deepEqual(noteLimitHits([hit, { ...hit, at: new Date("2026-11-29T02:11:00Z") }], NOW), [], "nothing new");
    assert.deepEqual(noteLimitHits([], NOW), []);
    clearState();
    noteLimitHits([{ ...hit, resetsAt: null }], NOW);
    assert.equal(subscriptionState().hits?.["work"]?.[0]?.resetsAt, "2026-11-29T03:10:07.000Z");
    // A later run, after that hour: the spent hit goes, and a new one is kept.
    noteLimitHits([{ ...hit, family: "fable", at: new Date("2026-11-29T05:00:00Z") }], new Date("2026-11-29T05:00:01Z"));
    assert.deepEqual(
      subscriptionState().hits?.["work"]?.map((h) => h.resetsAt),
      ["2026-11-29T16:00:00.000Z"]
    );
  });
});

describe("the limit across all models", () => {
  const NOW = new Date("2026-11-29T02:12:00Z");
  const AT = "2026-11-29T02:10:07.000Z";
  const hit = { account: "work", family: null, resetsAt: new Date("2026-11-29T16:00:00Z"), at: new Date(AT) };
  const names = ["work", "spare"];
  const see = (state: SubscriptionState, now = NOW) => gate("work", state, {}, names, now);
  const read = (percent: number, session: number | null, now: Date) =>
    withReading(
      subscriptionState(),
      "work",
      { percent, resetsAt: "2026-12-04T16:00:00Z", scoped: [], session: session === null ? null : { percent: session, resetsAt: "2026-11-29T16:00:00Z" } },
      {},
      now
    );

  test("closes the subscription until its reset, whatever the last reading said: its roles go to the next one, or wait", () => {
    clearState();
    writeFileSync(join(A6G_HOME, "subscriptions", "state.json"), JSON.stringify(read(72, 60, new Date("2026-11-29T02:00:00Z"))));
    assert.equal(see(subscriptionState()).open, true);
    assert.deepEqual(noteLimitHits([hit], NOW), [
      `work's limit across all models turned a request away at ${AT}: nothing more starts on it until 2026-11-29T16:00:00.000Z`,
    ]);
    const state = subscriptionState();
    assert.deepEqual(see(state), {
      ...{ open: false, exhausted: true, room: false, kind: "used" },
      ...{ why: "work has used up its limit (Claude turned a request away)", until: "2026-11-29T16:00:00.000Z" },
    });
    const accounts = names.map((name) => ({ name, configDir: `/logins/${name}` }));
    const choose = (list: string[]) => chooseFor(["builder"], { builder: "work" }, { use: { "*": list }, accounts, state, limits: {}, now: NOW });
    assert.equal(choose(["work", "spare"]).roles["builder"], "spare");
    assert.equal(choose(["work"]).waiting["builder"]?.until, "2026-11-29T16:00:00.000Z");
    assert.deepEqual(noteLimitHits([{ ...hit, at: new Date("2026-11-29T02:11:00Z") }], NOW), [], "said once");
    assert.equal(see(state, new Date("2026-11-29T16:00:01Z")).open, true);
  });

  test("a reading that shows room, well after it, opens it again; one near a limit, or right after it, doesn't", () => {
    clearState();
    noteLimitHits([hit], NOW);
    assert.equal(see(read(72, 60, new Date("2026-11-29T02:15:00Z"))).open, false, "a report can lag a refusal");
    const later = new Date("2026-11-29T02:40:00Z");
    assert.equal(see(read(72, 97, later), later).open, false);
    assert.equal(see(read(72, 5, later), later).open, true, "the limit was reset or raised");
    writeFileSync(join(A6G_HOME, "subscriptions", "state.json"), JSON.stringify(read(72, 5, later)));
    assert.equal(noteLimitHits([{ ...hit, at: new Date("2026-11-29T02:39:00Z") }], later).length, 1, "turned away again since");
  });

  test("one that doesn't say when it resets holds an hour, and one read long after says nothing", () => {
    clearState();
    noteLimitHits([{ ...hit, resetsAt: null }], NOW);
    assert.equal(see(subscriptionState()).until, "2026-11-29T03:10:07.000Z");
    clearState();
    assert.deepEqual(noteLimitHits([{ ...hit, resetsAt: null }], new Date("2026-11-29T05:00:00Z")), []);
    assert.equal(see(subscriptionState(), new Date("2026-11-29T05:00:00Z")).open, true);
  });
});

describe("a limit that was reset before the date the refusal gave", () => {
  const HIT = { account: "work", family: "fable", resetsAt: new Date("2026-12-06T16:00:00Z"), at: new Date("2026-11-30T17:08:23Z") };
  const stateFile = join(A6G_HOME, "subscriptions", "state.json");
  // The state with a /usage report read at `at` that names Fable's limit at `percent` (null: it doesn't name it).
  const read = (at: string, percent: number | null): SubscriptionState => {
    const scoped = percent === null ? [] : [{ model: "Fable", percent, resetsAt: "2026-12-06T16:00:00Z" }];
    const state = withReading(subscriptionState(), "work", { percent: 7, resetsAt: "2026-12-06T16:00:00Z", scoped }, {}, new Date(at));
    writeFileSync(stateFile, JSON.stringify(state));
    return state;
  };

  test("a reading that names the limit with room, well after the hit, puts the role back on its model", () => {
    clearState();
    noteLimitHits([HIT], new Date("2026-11-30T17:11:00Z"));
    const at = (state: SubscriptionState, now: string) => fallbackFor(FABLE, "work", state, new Date(now))?.model ?? null;
    assert.equal(at(read("2026-11-30T17:15:00Z", 2), "2026-11-30T17:15:01Z"), OPUS, "a report can lag a refusal: one read minutes after says nothing");
    assert.equal(at(read("2026-11-30T21:06:00Z", null), "2026-11-30T21:06:01Z"), OPUS, "one that doesn't name the limit says nothing");
    assert.equal(at(read("2026-11-30T21:06:00Z", 93), "2026-11-30T21:06:01Z"), OPUS, "one near the limit says nothing");
    assert.equal(at(read("2026-11-30T21:06:00Z", 2), "2026-11-30T21:06:01Z"), null, "Fable again, six days before the date the refusal gave");
  });

  test("the limit turning a request away again after that reading counts afresh; an old refusal read late doesn't", () => {
    clearState();
    noteLimitHits([HIT], new Date("2026-11-30T17:11:00Z"));
    read("2026-11-30T21:06:00Z", 2);
    const late = { ...HIT, at: new Date("2026-11-30T17:20:00Z") };
    assert.deepEqual(noteLimitHits([late], new Date("2026-11-30T21:10:00Z")), [], "read from a transcript after the reset: nothing new");
    assert.equal(subscriptionState().hits, undefined, "and the overtaken note is dropped");
    assert.equal(fallbackFor(FABLE, "work", subscriptionState(), new Date("2026-11-30T21:10:00Z")), null);
    const again = { ...HIT, at: new Date("2026-12-01T15:00:00Z") };
    assert.equal(noteLimitHits([again], new Date("2026-12-01T15:01:00Z")).length, 1);
    assert.equal(fallbackFor(FABLE, "work", subscriptionState(), new Date("2026-12-01T15:01:00Z"))?.model, OPUS);
  });

  test("a note is as fresh as the limit's latest refusal", () => {
    clearState();
    noteLimitHits([HIT], new Date("2026-11-30T17:11:00Z"));
    assert.deepEqual(
      noteLimitHits([{ ...HIT, at: new Date("2026-11-30T20:58:00Z") }], new Date("2026-11-30T21:00:00Z")),
      [],
      "the same limit: nothing new to say"
    );
    assert.equal(subscriptionState().hits?.["work"]?.[0]?.at, "2026-11-30T20:58:00.000Z");
    // A reading eight minutes after that refusal doesn't overtake it, though it's hours after the first.
    const state = read("2026-11-30T21:06:00Z", 2);
    assert.equal(fallbackFor(FABLE, "work", state, new Date("2026-11-30T21:06:01Z"))?.model, OPUS);
  });
});

describe("the watchdog, when the planner's turn was turned away at Fable's limit", () => {
  test("the same run notes it, retires the planner and starts the next on Opus, before any /usage report says so", async () => {
    const { fakeWorld } = await import("./fake-t3.ts");
    const { baseTeam } = await import("./helpers.ts");
    const w = await fakeWorld(baseTeam({ roles: { planner: {}, builder: { limit: 2 } } }));
    try {
      const file = join(w.a6gHome, "teams", "fixture.json");
      write(join(w.a6gHome, "teams"), {
        "fixture.json": { ...JSON.parse(readFileSync(file, "utf8")), model: FABLE, models: { planner: FABLE, builder: OPUS } },
      });
      // Each role's instance in T3 Code, which the steering moves.
      write(join(w.t3Home, "userdata"), {
        "settings.json": {
          providerInstances: Object.fromEntries(
            ["planner", "builder"].map((role) => [
              `a6g-fixture-${role}`,
              instance({ displayName: role, launchArgs: "", environment: { A6G_TEAM: "fixture", A6G_ROLE: role } }),
            ])
          ),
        },
      });
      // The last /usage report has Fable at 97%: not used up, by the report.
      write(join(w.a6gHome, "subscriptions"), {
        "state.json": {
          readings: {
            default: {
              account: "default",
              at: new Date().toISOString(),
              percent: 70,
              resetsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
              scoped: [{ model: "Fable", percent: 97, resetsAt: new Date(Date.now() + 86_400_000).toISOString() }],
              spent: 0,
            },
          },
          estimates: [],
          week: null,
        },
      });
      write(w.run, { "planner-thread": "mcp:planner\n" });
      w.thread({ id: "mcp:planner", instance: "a6g-fixture-planner" });
      w.sql(
        `update orchestration_v2_projection_threads set payload_json = '${JSON.stringify({ modelSelection: { model: FABLE } })}' where thread_id = 'mcp:planner'`
      );
      w.show({ status: "failed", model: FABLE, updatedAt: new Date().toISOString(), pendingRequestCount: 0 });
      // The planner's own transcript, on this Mac's login (the subscription "default"): its turn turned away.
      // Under the team's home as the watchdog has it (its registry entry), which may be the real path of the test's.
      const home = String(JSON.parse(readFileSync(file, "utf8")).home ?? w.home);
      const transcripts = join(w.env["HOME"] ?? "", ".claude", "projects", encodePath(home));
      mkdirSync(transcripts, { recursive: true });
      const reset = new Date(Date.now() + 9 * 3_600_000);
      writeFileSync(
        join(transcripts, "planner-session.jsonl"),
        `${turnedAway(FABLE_WORDS, new Date().toISOString()).replace(String(RESET), String(Math.floor(reset.getTime() / 1000)))}\n`
      );
      const starts = () => w.calls().filter((call) => call.startsWith("t3 thread start"));
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      const log = readFileSync(join(w.run, "watchdog.log"), "utf8");
      assert.match(log, /default's Fable limit turned a request away at .*: its roles on it run on Opus until /);
      assert.match(log, /retired planner mcp:planner, on claude-fable-5-2: the next one starts on Opus/);
      assert.equal(starts().length, 1, starts().join("\n"));
      assert.match(starts()[0] ?? "", /--provider a6g-fixture-planner --model claude-opus-5-6 /);
      assert.ok(existsSync(join(w.a6gHome, "subscriptions", "state.json")));
      assert.equal(JSON.parse(readFileSync(join(w.a6gHome, "subscriptions", "state.json"), "utf8")).hits?.default?.[0]?.family, "fable");
    } finally {
      await w.close();
    }
  });

  test("at the limit across all models, the subscription is closed: the planner waits, though the last reading had room", async () => {
    const { fakeWorld } = await import("./fake-t3.ts");
    const w = await fakeWorld();
    try {
      write(join(w.t3Home, "userdata"), {
        "settings.json": {
          providerInstances: {
            "a6g-fixture-planner": instance({ displayName: "planner", launchArgs: "", environment: { A6G_TEAM: "fixture", A6G_ROLE: "planner" } }),
          },
        },
      });
      const week = { account: "default", at: new Date().toISOString(), percent: 70, resetsAt: new Date(Date.now() + 5 * 86_400_000).toISOString() };
      write(join(w.a6gHome, "subscriptions"), { "state.json": { readings: { default: { ...week, scoped: [], spent: 0 } }, estimates: [], week: null } });
      const home = String(JSON.parse(readFileSync(join(w.a6gHome, "teams", "fixture.json"), "utf8")).home ?? w.home);
      const reset = Math.floor(Date.now() / 1000) + 3600;
      write(join(w.env["HOME"] ?? "", ".claude", "projects", encodePath(home)), {
        "planner-session.jsonl": `${turnedAway("You've hit your limit · resets 4pm (Europe/London).", new Date().toISOString()).replace(String(RESET), String(reset))}\n`,
      });
      assert.equal((await w.a6g("watchdog", "run", "fixture")).code, 0);
      const log = readFileSync(join(w.run, "watchdog.log"), "utf8");
      assert.match(log, /default's limit across all models turned a request away at .*: nothing more starts on it until /);
      assert.equal(w.calls().filter((call) => call.startsWith("t3 thread start")).length, 0, log);
      assert.match(JSON.stringify(JSON.parse(readFileSync(join(w.run, "subscription.json"), "utf8")).waiting), /default has used up its limit/);
      assert.match((await w.a6g("subscriptions")).out, /closed: default has used up its limit \(Claude turned a request away\), until /);
    } finally {
      await w.close();
    }
  });
});
