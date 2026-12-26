// Claude out of reach (lib/outages.ts), read from the transcripts of members that ended on its error: what holds the
// starts on a subscription, what lets one try again, and what the operator hears.
import { tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { endedOn, noteOutages, outageNews, outageRefusal, type Talk, talksSince } from "../lib/outages.ts";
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
  ...over,
});
const cutOff = (min: number, kind: "down" | "login" | "limit" = "down"): Talk => talk({ failed: { at: at(min), kind, why: UNREACHED } });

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
    const of = (role: string, task: string, min = 0) => endedOn({ role, task, at: at(min) }, talks);
    assert.equal(of("builder", "1"), UNREACHED);
    assert.equal(of("builder", "1", 10), null, "one started since has no session yet");
    assert.equal(of("builder", "2"), null, "it answered after");
    assert.equal(of("builder", "3"), null, "the request's own fault");
    assert.equal(of("reviewer", "1"), UNREACHED);
    assert.equal(talks.find((t) => t.role === "builder" && t.task === "1")?.answered, at(1));
  });
});
