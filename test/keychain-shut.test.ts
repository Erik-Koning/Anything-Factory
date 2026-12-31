// A Mac whose login session ends while merges are queued. What began in that session can't read the Keychain again, whoever
// signs in after, and with it the connection to the team's tasks. That isn't a Mac that was never connected.
import { write } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { acquire } from "../lib/lock.ts";
import { locksDir } from "../lib/paths.ts";
import { holdsTip, keychain, pair, type Pair, raw, status, until } from "./pair.ts";

// What macOS 27 says to a process of an ended session, with status 44 (a real logout, 30 December 2026).
const OVER = `security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.
security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.
`;
const signOut = (): void => write(keychain, { shut: OVER });
const signIn = (): void => rmSync(join(keychain, "shut"), { force: true });
const state = (p: Pair): string => join(p.studio.home, ".a6g/run/state");
const log = (p: Pair): string => (existsSync(join(state(p), "merges.log")) ? readFileSync(join(state(p), "merges.log"), "utf8") : "");
const waiting = (p: Pair): string[] => {
  const dir = join(state(p), "merges/pending");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};
const cutOff = (p: Pair, count: number): Promise<void> =>
  until(
    `${count} cut off`,
    () => waiting(p).filter((name) => name.endsWith(".again")).length === count && !waiting(p).some((name) => name.endsWith(".json"))
  );

describe("the login session ends while merges are queued", () => {
  test("they go back in the line once somebody is signed in, in the order they were queued", async () => {
    const p = await pair();
    try {
      const [one, two] = [await p.ready("one"), await p.ready("two")];
      signOut();
      for (const { branch } of [two, one]) {
        const queued = await p.studio.a6g("merge", branch, "--no-after", "--queue");
        assert.equal(queued.code, 0, queued.out);
      }
      await cutOff(p, 2);
      assert.doesNotMatch(log(p), / refused /);
      // Nobody is signed in yet, so the watchdog leaves them.
      await p.studio.a6g("watchdog", "run", "fixture");
      assert.equal(waiting(p).length, 2);
      signIn();
      const ran = await p.studio.a6g("watchdog", "run", "fixture");
      assert.equal(ran.code, 0, ran.out);
      await until("both to merge", async () => (await status(p, one.id)) === "done" && (await status(p, two.id)) === "done");
      assert.ok(holdsTip(p, one.tip) && holdsTip(p, two.tip));
      const queuedAgain = [...p.studio.log().matchAll(/queued (\S+) again/g)].map(([, branch]) => branch);
      assert.deepEqual(queuedAgain, [two.branch, one.branch]);
      // The task is closed a moment before the merge is written down.
      const merged = (): (string | undefined)[] => [...log(p).matchAll(/ (\S+) merged /g)].map(([, branch]) => branch);
      await until("both to be written down", () => merged().length === 2);
      assert.deepEqual(merged(), [two.branch, one.branch]);
      await until("the marks to go", () => waiting(p).length === 0);
    } finally {
      signIn();
      await p.close();
    }
  });

  test("one whose gate it cut off goes back too, and no gate failed", async () => {
    const p = await pair();
    try {
      const { id, branch, tip } = await p.ready("work");
      const gate = p.studio.env.FIXTURE_GATE;
      p.studio.env.FIXTURE_GATE = `printf '%s\\n' "security: SecKeychainSearchCreateFromAttributes: not valid." > ${join(keychain, "shut")}; exit 1`;
      const queued = await p.studio.a6g("merge", branch, "--no-after", "--queue");
      assert.equal(queued.code, 0, queued.out);
      await cutOff(p, 1);
      assert.doesNotMatch(log(p), /gate-failed|refused/);
      assert.ok(!holdsTip(p, tip));
      signIn();
      p.studio.env.FIXTURE_GATE = gate;
      await p.studio.a6g("watchdog", "run", "fixture");
      await until("it to merge", async () => (await status(p, id)) === "done");
      assert.ok(holdsTip(p, tip));
    } finally {
      signIn();
      await p.close();
    }
  });

  test("each of several that share a gate goes back by itself, with what it was asked", async () => {
    const p = await pair(raw({ gate: { full: 'sh -c "$FIXTURE_GATE"', quick: "true", together: 2 } }));
    try {
      const all = [await p.ready("one"), await p.ready("two")];
      const gate = p.studio.env.FIXTURE_GATE;
      p.studio.env.FIXTURE_GATE = `printf '%s\\n' "security: SecKeychainSearchCreateFromAttributes: not valid." > ${join(keychain, "shut")}; exit 1`;
      // Both in line before the first has its turn.
      const go = await acquire(p.studio.home, "merge", { holder: "the one under way" });
      assert.ok(go);
      const line = join(locksDir(p.studio.home), "merge", "line");
      for (const [i, { branch }] of all.entries()) {
        const queued = await p.studio.a6g("merge", branch, "--no-after", "--queue");
        assert.equal(queued.code, 0, queued.out);
        await until(`${branch} in line`, () => existsSync(line) && readdirSync(line).length === i + 1);
      }
      go();
      await cutOff(p, 2);
      assert.doesNotMatch(log(p), /gate-failed|refused|merged/);
      const [one, two] = all;
      const said = readFileSync(join(state(p), "merges", `${one?.branch.replaceAll("/", "_")}.log`), "utf8");
      assert.ok(said.includes(`${one?.branch}, ${two?.branch} go to the gate together`), said);
      for (const { branch } of all) {
        const kept = JSON.parse(readFileSync(join(state(p), "merges/pending", `${branch.replaceAll("/", "_")}.again`), "utf8"));
        assert.deepEqual([kept.branch, kept.args], [branch, [branch, "--no-after"]]);
      }
      signIn();
      p.studio.env.FIXTURE_GATE = gate;
      await p.studio.a6g("watchdog", "run", "fixture");
      await until("both to merge", async () => (await status(p, one?.id ?? "")) === "done" && (await status(p, two?.id ?? "")) === "done");
      assert.ok(all.every(({ tip }) => holdsTip(p, tip)));
    } finally {
      signIn();
      await p.close();
    }
  });

  test("one asked for in a terminal is refused for what it is, and its task stays as it was", async () => {
    const p = await pair();
    try {
      const { id, branch, tip } = await p.ready("work");
      const before = await status(p, id);
      signOut();
      const { code, out } = await p.studio.a6g("merge", branch, "--no-after");
      assert.notEqual(code, 0);
      assert.match(out, /can't be read here now .*Nothing needs connecting again/);
      assert.doesNotMatch(out, /connect mongo/);
      assert.ok(!existsSync(p.gateRuns), "no gate ran for it");
      assert.ok(!holdsTip(p, tip));
      signIn();
      assert.equal(await status(p, id), before);
      assert.deepEqual(waiting(p), []);
    } finally {
      signIn();
      await p.close();
    }
  });
});
