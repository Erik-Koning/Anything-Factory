// What Start a project says of each of the person's Macs (components/mac-standing.ts): every linked one stands
// somewhere, so none is left out without a word, and what's run on one that can't be asked works on a Mac as it comes.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MachineNeed, NeedId } from "../../../lib/fleet.ts";
import { whyClosed } from "../../components/subscription-words.ts";
import { waysOf } from "../../server/machine-health.ts";
import { hasSetup, JOINS, keepsTasksHere, linkAndSetUp, macStanding, OFF_WORDS, REPORT_NOW, TURN_ON, whyOff } from "../../components/mac-standing.ts";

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
  const no = (id: NeedId): MachineNeed => ({ id, level: "stop", says: `${id} is in the way` });
  const yes: MachineNeed = { id: "claude", level: "ready", says: "Claude Code 2.1.400" };
  const standing = (needs?: MachineNeed[], up = true) => macStanding({ projects, canStart: true, at, health: needs ? { needs } : {} }, up);
  assert.equal(standing([no("database"), yes]), "cut-off");
  assert.equal(standing([no("watchdog")], false), "cut-off", "it was so when it last said anything");
  // T3 Code down, or every subscription closed: it sees the ask, and the form says what's in the way.
  assert.equal(standing([no("t3"), yes]), "ready");
  const { asks, starts } = waysOf({ needs: [no("database"), no("t3"), { ...no("docker"), level: "look" }, yes] });
  assert.deepEqual(asks, [{ said: "database is in the way.", command: "a6g connect mongo" }]);
  assert.deepEqual(starts, [{ said: "t3 is in the way.", command: "t3 service restart" }], "one to look at stops nothing");
  // An older factory sends no list: what it does say of itself counts as much.
  const older = {
    watchdog: { installed: true, lastRun: null },
    t3: { version: "0.1.9", range: ">=0.1.4 <0.2.0", down: null },
    claude: { version: "2.1.400", range: ">=2.1.300" },
  };
  const old = (over: object) => ({ projects, canStart: true, at, health: { ...older, ...over } });
  assert.equal(macStanding(old({}), true), "ready");
  assert.equal(macStanding(old({ watchdog: { installed: false, lastRun: null } }), true), "cut-off");
  assert.deepEqual(waysOf({ ...older, t3: { ...older.t3, down: at } }).starts, [
    { said: "T3 Code is installed, but its server doesn't answer.", command: "t3 service restart" },
  ]);
  assert.deepEqual(
    waysOf({ ...older, t3: { ...older.t3, version: null, down: at } }).starts.map(({ command }) => command),
    ["npm install -g t3"]
  );
  assert.equal(standing(undefined), "ready");
  assert.equal(macStanding({ projects, canStart: true, at, health: null }, true), "ready");
  assert.deepEqual(waysOf(null), { asks: [], starts: [] });
  // One that hasn't been told it may start projects says that first.
  assert.equal(macStanding({ projects: null, canStart: true, at, health: { needs: [no("database")] } }, true), "off");
});

test("a subscription that's closed says why, unless its week being used up says it already", () => {
  assert.equal(whyClosed({ percent: null, closed: "work is signed out of Claude" }), "work is signed out of Claude");
  assert.equal(whyClosed({ percent: 40, closed: "work is at its limit of 40%" }), "work is at its limit of 40%");
  assert.equal(whyClosed({ percent: 100, closed: "work has used its week" }), null);
  assert.equal(whyClosed({ percent: 40 }), null);
});

test("a Mac that has a6g setup is told to run that, and an older one what it knows", () => {
  for (const factory of ["0.10.0", "0.10.2", "0.11.0", "1.0.0"]) assert.equal(hasSetup(factory), true, factory);
  for (const factory of ["0.9.0", "0.9.12", "0.8.34", null]) assert.equal(hasSetup(factory), false, String(factory));
  assert.equal(linkAndSetUp("https://factory.example.com"), "a6g setup --url https://factory.example.com");
});

test("the reason names what's missing, and an older factory's version when it said one", () => {
  assert.match(whyOff({ standing: "off", factory: "0.9.0" }), /hasn't been told that it may start projects/);
  assert.match(whyOff({ standing: "old", factory: "0.7.2" }), /^Its factory \(0\.7\.2\) is too old/);
  assert.match(whyOff({ standing: "old", factory: null }), /^Its factory is too old/);
  // Wanted for a team that's there already, it says that.
  assert.equal(whyOff({ standing: "old", factory: "0.9.0" }, JOINS), "Its factory (0.9.0) is too old to join a team from here.");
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

test("the older command makes the folder before naming it, since a6g refuses one that isn't there, and reports at once", () => {
  assert.equal(TURN_ON, `mkdir -p ~/code && a6g connect app --projects ~/code && ${REPORT_NOW}`);
});
