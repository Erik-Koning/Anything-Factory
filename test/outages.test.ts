// Claude out of reach (lib/outages.ts), read from the transcripts of members that ended on its error: what holds the
// starts on a subscription, what lets one try again, and what the operator hears.
import { tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fakeWorld } from "./fake-t3.ts";
import { A6G_HOME } from "../lib/paths.ts";
import { ERRORS, noteOutages, noTry, outageNews, outageRefusal, type Talk, talksSince } from "../lib/outages.ts";
import { waitRefusal } from "../lib/steer.ts";
import { encodePath } from "../lib/usage.ts";

const T = Date.parse("2026-11-29T12:00:00.000Z");
const at = (min: number): string => new Date(T + min * 60_000).toISOString();
const UNREACHED = "API Error: Can't reach the API server: check your internet or DNS (ENOTFOUND)";
const talk = (over: Partial<Talk> = {}): Talk => ({
  account: "default",
  role: "builder",
  task: "1",
  began: at(-20),
  answered: null,
  failed: null,
  spoke: at(-20),
  turns: [],
  ...over,
});
const cutOff = (min: number, kind: "down" | "busy" | "login" | "limit" = "down"): Talk => talk({ failed: { at: at(min), kind, why: UNREACHED } });

describe("Claude out of reach", () => {
  const entry = () => ({ name: "fixture", home: tmp("a6g-checkout-"), run: tmp("a6g-run-") });
  const refused = (run: string, min: number) => outageRefusal(run, "builder", { builder: null, reviewer: null }, T + min * 60_000);
  const look = (e: ReturnType<typeof entry>, min: number, ...talks: Talk[]) => noteOutages(e, talks, T + min * 60_000);

  test("two members that ended on it within ten minutes hold the subscription; one, two far apart, or a usage limit don't", () => {
    for (const talks of [[cutOff(-1)], [cutOff(-12), cutOff(-1)], [cutOff(-2, "limit"), cutOff(-1, "limit")]]) {
      const e = entry();
      look(e, 0, ...talks);
      assert.equal(refused(e.run, 0), null);
    }
    const e = entry();
    look(e, 0, cutOff(-9), cutOff(-1));
    assert.match(refused(e.run, 0) ?? "", /^Claude can't be reached on default since .*Can't reach the API server.*one start tries it again at/);
    assert.equal(outageRefusal(e.run, "builder", { builder: "work" }, T), null, "another subscription's members start");
  });

  test("a request turned away for a moment holds it as an outage does, and says what it is", () => {
    const e = entry();
    look(e, 0, cutOff(-2, "busy"), cutOff(-1, "busy"));
    assert.match(refused(e.run, 0) ?? "", /^Claude turns requests away on default since .*one start tries it again at/);
    assert.match(outageNews(e.run, T + 15 * 60_000)[0]?.text ?? "", /turns requests away on default .*goes on by itself/);
  });

  // The rule that keeps a member from being started again without end. Each look starts one when nothing holds it, and it
  // ends on the same words, until the tries are used up.
  test("an end that isn't a try always holds the next start, whatever Claude Code calls it", () => {
    const OPUS = "claude-opus-5-6";
    const limits = ["You've hit your limit · resets 3pm", "You've hit your Opus limit · resets 3pm", "You've hit your Haiku limit · resets 3pm"];
    const ends = [
      ...[...Object.keys(ERRORS), "invalid_request", "a_name_added_later", undefined].map((error) => ({ error, text: "API Error: it says no" })),
      ...limits.map((text) => ({ error: "rate_limit", text })),
    ];
    const went: Record<string, string> = {};
    for (const { error, text } of ends) {
      const e = entry();
      write(A6G_HOME, { "subscriptions/state.json": { readings: {}, estimates: [], week: null } });
      const members: Parameters<typeof noTry>[0][] = [];
      let tries = 0;
      for (let n = 0; n < 8 && tries < 2; n++) {
        if (waitRefusal(e.run, "builder", OPUS)) continue;
        const now = new Date().toISOString();
        const line = (type: string, more: object) => JSON.stringify({ type, timestamp: now, cwd: e.home, ...more });
        write(join(homedir(), ".claude/projects", encodePath(e.home)), {
          [`s${n}.jsonl`]: `${[
            JSON.stringify({ type: "agent-setting", agentSetting: "a6g:builder" }),
            line("user", { message: { content: `Claim task ${n} and build it: a6g task claim ${n}` } }),
            line("assistant", {
              isApiErrorMessage: true,
              ...(error ? { error } : {}),
              message: { model: "<synthetic>", content: [{ type: "text", text }] },
            }),
          ].join("\n")}\n`,
        });
        members.push({ role: "builder", task: String(n), at: now, model: OPUS });
        const talks = talksSince(e, 0);
        noteOutages(e, talks);
        tries = members.filter((m) => noTry(m, talks, e.run, OPUS) === null).length;
      }
      assert.ok(members.length <= 2, `${error}, "${text}": ${members.length} started, ${tries} of them tries`);
      went[`${error}${text.startsWith("You") ? `: ${text.split(" ")[3]}` : ""}`] = tries
        ? "tries"
        : (waitRefusal(e.run, "builder", OPUS) ?? "nothing holds it");
    }
    assert.match(went["rate_limit"] ?? "", /turns requests away/);
    assert.match(went["rate_limit: limit"] ?? "", /default has used up its limit/);
    assert.match(went["rate_limit: Opus"] ?? "", /default's Opus limit is used up \(until/);
    // A limit of a model that isn't the one it runs on closes nothing to it.
    assert.deepEqual([went["rate_limit: Haiku"], went["a_name_added_later"], went["undefined"], went["invalid_request"]], Array(4).fill("tries"));
  });

  test("one start tries it after five minutes, then ten, then twenty; an answer frees it", () => {
    const e = entry();
    look(e, 0, cutOff(-2), cutOff(-1));
    assert.ok(refused(e.run, 4));
    assert.equal(refused(e.run, 5), null);
    look(e, 6, cutOff(6));
    assert.ok(refused(e.run, 15));
    assert.equal(refused(e.run, 16), null);
    look(e, 17, cutOff(17));
    assert.ok(refused(e.run, 36));
    assert.equal(refused(e.run, 37), null);
    look(e, 38, cutOff(38));
    assert.ok(refused(e.run, 57), "never longer than twenty");
    assert.equal(refused(e.run, 58), null);
    // What ended before the answer doesn't hold it again.
    look(e, 59, cutOff(38), talk({ answered: at(59) }));
    look(e, 60, cutOff(37), cutOff(38));
    assert.equal(refused(e.run, 60), null);
  });

  test("the operator hears once it has lasted a quarter of an hour, and once it's over; of a short one, nothing", () => {
    const news = (run: string, min: number) => outageNews(run, T + min * 60_000).map(({ text }) => text);
    const e = entry();
    look(e, 0, cutOff(-2), cutOff(-1));
    assert.deepEqual(news(e.run, 12), []);
    const [lasts, ...more] = news(e.run, 13);
    assert.match(lasts ?? "", /can't be reached on default .* goes on by itself once Claude answers/);
    assert.deepEqual(more, []);
    assert.equal(outageNews(e.run, T + 14 * 60_000)[0]?.key, outageNews(e.run, T + 40 * 60_000)[0]?.key, "by one key while it lasts");
    look(e, 20, talk({ answered: at(20) }));
    assert.match(news(e.run, 20).join(), /^Claude answers on default again/);
    const short = entry();
    look(short, 0, cutOff(-2), cutOff(-1));
    look(short, 6, talk({ answered: at(6) }));
    assert.deepEqual(news(short.run, 6), []);
    const login = entry();
    look(login, 0, cutOff(-2, "login"), cutOff(-1, "login"));
    assert.match(news(login.run, 20).join(), /^Claude refuses the login of default .*a6g subscriptions signin default/);
  });

  test("a member's session is found by its role, its task and when it began, and says what it ended on", () => {
    const e = entry();
    const line = (type: string, min: number, over: object) => JSON.stringify({ type, timestamp: at(min), cwd: e.home, ...over });
    const error = (min: number, name: string) =>
      line("assistant", min, { isApiErrorMessage: true, error: name, message: { model: "<synthetic>", content: [{ type: "text", text: UNREACHED }] } });
    const session = (role: string, task: number, min: number, ...rest: string[]) =>
      [
        JSON.stringify({ type: "agent-setting", agentSetting: `a6g:${role}` }),
        line("user", min, { message: { content: `Claim task ${task} and build it: a6g task claim ${task}` } }),
        ...rest,
        "",
      ].join("\n");
    const answer = (min: number) => line("assistant", min, { message: { model: "claude-opus-5-5", content: [] } });
    write(join(homedir(), ".claude/projects", encodePath(e.home)), {
      "a.jsonl": session("builder", 1, 0, answer(1), error(3, "server_error")),
      "b.jsonl": session("builder", 2, 0, error(1, "server_error"), answer(2)),
      "c.jsonl": session("builder", 3, 0, error(1, "invalid_request")),
      "d.jsonl": session("reviewer", 1, 0, error(1, "authentication_failed")),
    });
    const talks = talksSince(e, 0);
    // A lone one holds nothing, so it was a try; with another within ten minutes, both are the outage's.
    noteOutages(
      e,
      talks.filter((t) => t.role === "builder"),
      T + 4 * 60_000
    );
    assert.equal(noTry({ role: "builder", task: "1", at: at(0) }, talks, e.run, "m"), null);
    noteOutages(e, talks, T + 4 * 60_000);
    const of = (role: string, task: string, min = 0) => noTry({ role, task, at: at(min) }, talks, e.run, "m");
    assert.equal(of("builder", "1"), UNREACHED);
    assert.equal(of("builder", "1", 10), null, "one started since has no session yet");
    assert.equal(of("builder", "2"), null, "it answered after");
    assert.equal(of("builder", "3"), null, "the request's own fault");
    assert.equal(of("reviewer", "1"), UNREACHED);
    assert.equal(talks.find((t) => t.role === "builder" && t.task === "1")?.answered, at(1));
  });
});

describe("a planner whose turns all fail", () => {
  // Whether every T3 Code this version supports says when a turn was asked for isn't known, so it's used and not needed.
  test("is known by its transcript alone where T3 Code doesn't say when a turn was asked for, which a6g doctor doesn't mind", async () => {
    const w = await fakeWorld();
    try {
      writeFileSync(join(w.run, "planner-thread"), "the-planner\n");
      w.thread({ id: "the-planner", instance: "a6g-fixture-planner" });
      w.sql("alter table orchestration_v2_projection_runs rename column requested_at to asked_at");
      assert.doesNotMatch((await w.a6g("doctor")).out, /requested_at/);
      const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
      const lines: object[] = [{ type: "agent-setting", agentSetting: "a6g:planner" }];
      const says = (min: number, over: object) => {
        lines.push({ type: "user", timestamp: ago(min), cwd: w.home, message: { content: "tick (2026-11-29 12:00)." } });
        lines.push({ type: "assistant", timestamp: ago(min - 1), cwd: w.home, ...over });
        write(join(w.env.HOME ?? "", ".claude/projects", encodePath(w.home)), { "p.jsonl": lines.map((line) => `${JSON.stringify(line)}\n`).join("") });
      };
      const heard = async (): Promise<string[]> => {
        const ran = await w.a6g("watchdog", "run", "fixture");
        assert.equal(ran.code, 0, ran.out);
        return w.calls().filter((call) => call.startsWith("osascript") && /planner/.test(call));
      };
      for (const min of [9, 6, 3])
        says(min, {
          isApiErrorMessage: true,
          error: "invalid_request",
          message: { model: "<synthetic>", content: [{ type: "text", text: "API Error: too large" }] },
        });
      assert.match((await heard()).join(), /last 3 turns.*failed.*too large/);
      says(1, { message: { model: "claude-opus-5-5", content: [] } });
      assert.match((await heard())[1] ?? "", /planner works again/);
    } finally {
      await w.close();
    }
  });

  test("reaches the operator once, with what the error said, and once when a turn goes through", async () => {
    const w = await fakeWorld();
    try {
      writeFileSync(join(w.run, "planner-thread"), "the-planner\n");
      w.thread({ id: "the-planner", instance: "a6g-fixture-planner" });
      const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString();
      let n = 0;
      const turn = (status: string, min: number) =>
        w.sql(
          `insert into orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) values ('run-${++n}', 'the-planner', ${n}, 'claudeAgent', '${status}', '${ago(min)}', '{}')`
        );
      const lines: object[] = [{ type: "agent-setting", agentSetting: "a6g:planner" }];
      const says = (min: number, over: object) => {
        lines.push({ type: "user", timestamp: ago(min), cwd: w.home, message: { content: "tick (2026-11-29 12:00)." } });
        lines.push({ type: "assistant", timestamp: ago(min - 1), cwd: w.home, ...over });
        write(join(w.env.HOME ?? "", ".claude/projects", encodePath(w.home)), { "p.jsonl": lines.map((line) => `${JSON.stringify(line)}\n`).join("") });
      };
      const failed = (text: string) => ({
        isApiErrorMessage: true,
        error: "invalid_request",
        message: { model: "<synthetic>", content: [{ type: "text", text }] },
      });
      const heard = async (): Promise<string[]> => {
        const ran = await w.a6g("watchdog", "run", "fixture");
        assert.equal(ran.code, 0, ran.out);
        return w.calls().filter((call) => call.startsWith("osascript") && /planner/.test(call));
      };
      turn("completed", 40);
      turn("failed", 20);
      turn("failed", 10);
      says(10, failed("API Error: the first words"));
      assert.deepEqual(await heard(), [], "two in twenty minutes may pass by themselves");
      turn("failed", 3);
      says(3, failed("API Error: the request is too large"));
      const once = await heard();
      assert.equal(once.length, 1);
      assert.match(once.join(), /last 3 turns.*failed.*the request is too large.*a6g rotate fixture/);
      turn("failed", 2);
      assert.equal((await heard()).length, 1, "said once");
      turn("completed", 1);
      says(1, { message: { model: "claude-opus-5-5", content: [] } });
      const over = await heard();
      assert.equal(over.length, 2);
      assert.match(over[1] ?? "", /planner works again/);
      assert.equal((await heard()).length, 2);
    } finally {
      await w.close();
    }
  });
});
