// What Start a project says of each of the person's Macs (components/mac-standing.ts): every linked one stands
// somewhere, so none is left out without a word, and what's run on one that can't be asked works on a Mac as it comes.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReadyCheck } from "../../../lib/fleet.ts";
import { whyClosed } from "../../components/subscription-words.ts";
import { inTheWay } from "../../server/machine-health.ts";
import { CONNECT_AND_REPORT, keepsTasksHere, linkAndTurnOn, macStanding, OFF_WORDS, REPORT_NOW, TURN_ON, whyOff } from "../../components/mac-standing.ts";

const at = "2026-12-25T12:00:00.000Z";
const projects = { dir: "~/code", repos: [], subscriptions: [] };

test("a Mac that starts projects can be asked, reporting or not; every other one says why it can't", () => {
  assert.equal(macStanding({ projects, canStart: true, at }, true), "ready");
  assert.equal(macStanding({ projects, canStart: true, at }, false), "quiet");
  // Its factory could, and its operator hasn't said so: whether it's on now changes nothing about that.
  assert.equal(macStanding({ projects: null, canStart: true, at }, true), "off");
  assert.equal(macStanding({ projects: null, canStart: true, at }, false), "off");
  assert.equal(macStanding({ projects: null, canStart: false, at }, true), "old");
  // Linked and never heard from: not called old, since what it runs isn't known.
  assert.equal(macStanding({ projects: null, canStart: false, at: null }, false), "silent");
});

test("a Mac that would see no ask can't be asked, and says what to run; one a start would stop on can, and says so", () => {
  const no = (id: string, command: string | null): ReadyCheck => ({ id, state: "stop", said: `${id} is in the way.`, command });
  const yes: ReadyCheck = { id: "claude", state: "ready", said: null, command: null };
  const standing = (ready?: ReadyCheck[], up = true) => macStanding({ projects, canStart: true, at, health: { ready } }, up);
  assert.equal(standing([no("database", "a6g connect mongo"), yes]), "cut-off");
  assert.equal(standing([no("watchdog", "a6g watchdog install")], false), "cut-off", "it was so when it last said anything");
  // T3 Code down, or every subscription closed: it sees the ask, and the form says what's in the way.
  assert.equal(standing([no("t3", "t3 service restart"), yes]), "ready");
  const { asks, starts } = inTheWay({
    ready: [no("database", "a6g connect mongo"), no("t3", "t3 service restart"), { ...no("disk", null), state: "look" }, yes],
  });
  assert.deepEqual(asks, [{ said: "database is in the way.", command: "a6g connect mongo" }]);
  assert.deepEqual(starts, [{ said: "t3 is in the way.", command: "t3 service restart" }], "one to look at stops nothing");
  // An older factory's report says nothing of any of it, and neither does the page.
  assert.equal(standing(undefined), "ready");
  assert.equal(macStanding({ projects, canStart: true, at, health: null }, true), "ready");
  assert.deepEqual(inTheWay(null), { asks: [], starts: [] });
  // One that hasn't been told it may start projects says that first.
  assert.equal(macStanding({ projects: null, canStart: true, at, health: { ready: [no("database", null)] } }, true), "off");
});

test("a subscription that's closed says why, unless its week being used up says it already", () => {
  assert.equal(whyClosed({ percent: null, closed: "work is signed out of Claude" }), "work is signed out of Claude");
  assert.equal(whyClosed({ percent: 40, closed: "work is at its limit of 40%" }), "work is at its limit of 40%");
  assert.equal(whyClosed({ percent: 100, closed: "work has used its week" }), null);
  assert.equal(whyClosed({ percent: 40 }), null);
});

test("linking a Mac comes first of the steps, since that's what asks for its name; then its database, and a report", () => {
  assert.equal(CONNECT_AND_REPORT, "a6g connect mongo && a6g connect app --test");
});

test("the reason names what's missing, and an older factory's version when it said one", () => {
  assert.match(whyOff({ standing: "off", factory: "0.9.0" }), /hasn't been told that it may start projects/);
  assert.match(whyOff({ standing: "old", factory: "0.7.2" }), /^Its factory \(0\.7\.2\) is too old/);
  assert.match(whyOff({ standing: "old", factory: null }), /^Its factory is too old/);
  assert.match(whyOff({ standing: "silent", factory: null }), /it hasn't reported yet/);
  assert.match(
    whyOff({ standing: "cut-off", factory: null, way: [{ said: "It has no database.", command: null }] }),
    /wouldn't see an ask\. It has no database\.$/
  );
  for (const words of Object.values(OFF_WORDS)) assert.ok(words.chip && words.how);
});

test("a Mac with a team in the task database needn't be connected to it again; one with files alone does", () => {
  assert.equal(keepsTasksHere([{ store: "files" }, { store: "mongo" }]), true);
  assert.equal(keepsTasksHere([{ store: "files" }]), false);
  assert.equal(keepsTasksHere([]), false);
});

test("the commands make the folder before naming it, since a6g refuses one that isn't there", () => {
  for (const command of [TURN_ON, linkAndTurnOn("https://factory.example.com")]) {
    const [first, second] = command.split(" && ");
    assert.equal(first, "mkdir -p ~/code");
    assert.match(second ?? "", /^a6g connect app .*--projects ~\/code$/);
  }
  // A Mac that's linked already says so at once; linking one reports by itself.
  assert.ok(TURN_ON.endsWith(` && ${REPORT_NOW}`));
  assert.ok(linkAndTurnOn("https://factory.example.com").includes("--url https://factory.example.com "));
});
