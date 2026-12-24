// The factory's word on its own records (lib/attest.ts): with the sandbox on, the merge queue takes only a review, a
// security review, a check or an allowance this machine signed; without it, records are what they always were.
import { a6g, baseTeam, fakeKeychain, git, makeRepo, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { attested, genuine, type RecordKind } from "../lib/attest.ts";
import { missingChecks } from "../lib/checks.ts";
import { loadTeam, type RawTeam, SANDBOX } from "../lib/config.ts";
import { branchFacts } from "../lib/dispatcher.ts";
import { allowedBetween } from "../lib/verify.ts";
import { allowed } from "../lib/commands/harness.ts";

const keychain = fakeKeychain();
const on = { name: "fixture", sandbox: SANDBOX };
const off = { name: "fixture", sandbox: null };

const team = (more: RawTeam = {}): RawTeam =>
  baseTeam({ board: "tasks", roles: { planner: {}, builder: { limit: 1 }, reviewer: { limit: 1 }, "security-reviewer": { limit: 1 } }, ...more });
function withBranch(raw: RawTeam): { home: string; tip: string; file(kind: string): string } {
  const home = makeRepo(raw);
  git(home, "checkout", "-qb", "a6g/b1-x");
  write(home, { "src/b.ts": "export const b = 2;\n" });
  git(home, "add", "-A");
  git(home, "commit", "-qm", "b");
  const tip = git(home, "rev-parse", "HEAD");
  git(home, "checkout", "-q", "a6g/next");
  return { home, tip, file: (kind) => join(home, ".a6g/run/state", kind, "a6g_b1-x.json") };
}
const approve = (home: string, tip: string, env: NodeJS.ProcessEnv = {}) =>
  a6g(["verdict", "review", "a6g/b1-x", "approve", "--sha", tip, "--risk", "low", "--note", "ok"], { cwd: home, env });

describe("a record the factory signed", () => {
  test("holds as it was written, and for nothing else", () => {
    const record = { name: "a6g/b1-x", verdict: "approve", sha: "a".repeat(40), note: "", more: { b: 1, a: [2] } };
    const signed = attested(on, "review", "a6g/b1-x", record);
    assert.equal(typeof signed.sig, "string");
    const again = Object.fromEntries(Object.entries(signed).reverse());
    assert.ok(genuine(on, "review", "a6g/b1-x", again), "whatever order its fields are in");
    for (const [why, holds] of [
      ["changed", genuine(on, "review", "a6g/b1-x", { ...signed, sha: "b".repeat(40) })],
      ["added to", genuine(on, "review", "a6g/b1-x", { ...signed, risk: "low" })],
      ["of another branch", genuine(on, "review", "a6g/b2-y", signed)],
      ["of another kind", genuine(on, "security", "a6g/b1-x", signed)],
      ["of another team", genuine({ ...on, name: "other" }, "review", "a6g/b1-x", signed)],
      ["unsigned", genuine(on, "review", "a6g/b1-x", record)],
      ["signed with nonsense", genuine(on, "review", "a6g/b1-x", { ...record, sig: "AAAA" })],
      ["signed with a number", genuine(on, "review", "a6g/b1-x", { ...record, sig: 1 })],
    ] as const)
      assert.equal(holds, false, why);
  });
  test("without the sandbox nothing is signed and nothing is asked", () => {
    const record = { sha: "a" };
    assert.equal(attested(off, "review", "x", record), record);
    assert.ok(genuine(off, "review", "x", record));
  });
  test("a key that's gone or isn't one is no word at all", () => {
    const file = join(keychain, "a6g-records");
    const signed = attested(on, "review", "x", { sha: "a" });
    const key = readFileSync(file, "utf8");
    writeFileSync(file, "bm90IGEga2V5");
    assert.ok(!genuine(on, "review", "x", signed));
    writeFileSync(file, key);
    assert.ok(genuine(on, "review", "x", signed));
  });
  test("the operator's allowance and a check of the team's own, too", () => {
    const { home, tip } = withBranch(team());
    const state = join(home, ".a6g/run/state");
    const allowance = { branch: "a6g/b1-x", sha: tip, why: "", at: "" };
    write(home, { ".a6g/run/state/harness-allow/a6g_b1-x.json": allowance });
    assert.ok(allowed(off, state, "a6g/b1-x", tip));
    assert.equal(allowed(on, state, "a6g/b1-x", tip), null);
    write(home, { ".a6g/run/state/harness-allow/a6g_b1-x.json": attested(on, "allowance", "a6g/b1-x", allowance) });
    assert.ok(allowed(on, state, "a6g/b1-x", tip));
    for (const whose of [on, off]) assert.equal(allowed(whose, state, "a6g/b1-x", "f".repeat(40)), null, "of the commit it names, no other");

    const map = { checks: { privacy: { title: "Privacy", before: "merging", do: ["ask operator"] } } } as never;
    const missing = (record: object, whose: typeof on | typeof off): string[] => {
      write(home, { ".a6g/run/state/checks/privacy/a6g_b1-x.json": record });
      return missingChecks(home, whose, map, "merging", "a6g/b1-x", { files: [], risk: "low" } as never, (sha) => sha === tip);
    };
    const passed = { check: "privacy", subject: "a6g/b1-x", sha: tip, verdict: "pass" };
    assert.deepEqual(missing(passed, off), []);
    assert.match(missing(passed, on).join(), /hasn't passed this commit/);
    assert.deepEqual(missing(attested(on, "check", "privacy a6g/b1-x", passed), on), []);
  });
});

describe("whoever reads the records", () => {
  // Written by hand, and then as the factory writes them.
  const both = (raw: RawTeam) => {
    const at = withBranch(raw);
    const loaded = loadTeam(at.home);
    const keep = (dir: string, kind: RecordKind, subject: string, record: object, signed: boolean): void =>
      write(at.home, { [`.a6g/run/state/${dir}/a6g_b1-x.json`]: signed ? attested(loaded, kind, subject, record) : record });
    return { ...at, loaded, keep };
  };
  test("the dispatcher starts a reviewer for a branch whose approval nobody signed", () => {
    for (const sandbox of [true, false]) {
      const { home, tip, loaded, keep } = both(team({ sandbox }));
      const map = { checks: { privacy: {} } } as never;
      const task = { id: "1", branch: "a6g/b1-x", sha: tip, history: [] } as never;
      const seen = (): boolean[] => {
        const { review, security, checks } = branchFacts(home, loaded, map, task);
        return [review !== null, security !== null, "privacy" in checks];
      };
      const record = (signed: boolean): void => {
        keep("reviews", "review", "a6g/b1-x", { verdict: "approve", sha: tip }, signed);
        keep("security", "security", "a6g/b1-x", { verdict: "pass", sha: tip }, signed);
        keep("checks/privacy", "check", "privacy a6g/b1-x", { verdict: "pass", sha: tip }, signed);
      };
      record(false);
      assert.deepEqual(seen(), sandbox ? [false, false, false] : [true, true, true]);
      record(true);
      assert.deepEqual(seen(), [true, true, true]);
    }
  });
  test("the check after a merge takes no allowance nobody signed", () => {
    for (const sandbox of [true, false]) {
      const { home, tip, loaded, keep } = both(team({ sandbox }));
      const between = () => allowedBetween(loaded, home, join(home, ".a6g/run/state"), git(home, "rev-parse", "a6g/next"), tip);
      const allowance = { branch: "a6g/b1-x", sha: tip, why: "said so", at: "" };
      keep("harness-allow", "allowance", "a6g/b1-x", allowance, false);
      assert.equal(between(), sandbox ? null : `a6g/b1-x at ${tip.slice(0, 9)} (said so)`);
      keep("harness-allow", "allowance", "a6g/b1-x", allowance, true);
      assert.equal(between(), `a6g/b1-x at ${tip.slice(0, 9)} (said so)`);
    }
  });
});

describe("the merge queue", () => {
  test("refuses a review nobody signed, and one changed since; the factory's own gets past it", async () => {
    const { home, tip, file } = withBranch(team({ sandbox: true }));
    const forged = { kind: "review", name: "a6g/b1-x", verdict: "approve", sha: tip, risk: "low", note: "", by: "reviewer", at: new Date().toISOString() };
    const merge = () => a6g(["merge", "a6g/b1-x"], { cwd: home });
    write(home, { ".a6g/run/state/reviews/a6g_b1-x.json": forged });
    assert.match((await merge()).out, /the review of a6g\/b1-x isn't signed by this machine/);
    assert.equal((await approve(home, tip)).code, 0);
    const real = JSON.parse(readFileSync(file("reviews"), "utf8")) as Record<string, unknown>;
    assert.equal(typeof real["sig"], "string");
    // Past the review, as far as what isn't there in this test: the members' image.
    assert.match((await merge()).out, /the members' image isn't made yet/);
    write(home, { ".a6g/run/state/reviews/a6g_b1-x.json": { ...real, note: "and more" } });
    assert.match((await merge()).out, /isn't signed by this machine/);
    write(home, {
      ".a6g/run/state/reviews/a6g_b1-x.json": real,
      ".a6g/run/state/security/a6g_b1-x.json": { ...forged, kind: "security", verdict: "pass" },
    });
    assert.match((await merge()).out, /the security review of a6g\/b1-x isn't signed/);
  });
  test("a session here that says it's the reviewer isn't one, with the sandbox on", async () => {
    const { home, tip, file } = withBranch(team({ sandbox: true }));
    const posing = await approve(home, tip, { A6G_TEAM: "fixture", A6G_ROLE: "reviewer", A6G_HOME_DIR: home });
    assert.equal(posing.code, 2);
    assert.match(posing.out, /comes from the reviewer's own container/);
    assert.ok(!existsSync(file("reviews")));
  });
  test("without the sandbox: the record as it always was, and one written by hand merges as it did", async () => {
    const { home, tip, file } = withBranch(team());
    assert.equal((await approve(home, tip, { A6G_TEAM: "fixture", A6G_ROLE: "reviewer", A6G_HOME_DIR: home })).code, 0);
    const record = JSON.parse(readFileSync(file("reviews"), "utf8")) as Record<string, unknown>;
    assert.deepEqual(Object.keys(record), ["kind", "name", "verdict", "sha", "risk", "note", "by", "at"]);
    write(home, { ".a6g/run/state/reviews/a6g_b1-x.json": { ...record, note: "by hand" } });
    const merged = await a6g(["merge", "a6g/b1-x"], { cwd: home });
    assert.equal(merged.code, 0, merged.out);
  });
});
