// What Start a project says of each of the person's Macs (components/mac-standing.ts): every linked one stands
// somewhere, so none is left out without a word, and what's run on one that can't be asked works on a Mac as it comes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keepsTasksHere, linkAndTurnOn, macStanding, OFF_WORDS, REPORT_NOW, TURN_ON, whyOff } from "../../components/mac-standing.ts";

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

test("the reason names what's missing, and an older factory's version when it said one", () => {
  assert.match(whyOff({ standing: "off", factory: "0.9.0" }), /hasn't been told that it may start projects/);
  assert.match(whyOff({ standing: "old", factory: "0.7.2" }), /^Its factory \(0\.7\.2\) is too old/);
  assert.match(whyOff({ standing: "old", factory: null }), /^Its factory is too old/);
  assert.match(whyOff({ standing: "silent", factory: null }), /it hasn't reported yet/);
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
