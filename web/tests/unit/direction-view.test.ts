// A direction proposal's review page (server/direction-view.ts): the words that change between the direction today and
// as proposed, marked on each side and read as they were written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { wordDiff } from "../../server/direction-view.ts";

test("the words that go on today's side, the words that come on the proposed side, the rest as it was", () => {
  const { today, proposed } = wordDiff("The app books one person into one class.", "The app books people into classes, alone or as a group.");
  assert.equal(today.map((p) => p.text).join(""), "The app books one person into one class.");
  assert.equal(proposed.map((p) => p.text).join(""), "The app books people into classes, alone or as a group.");
  assert.deepEqual(
    today.filter((p) => p.changed).map((p) => p.text.trim()),
    ["one person", "one class."]
  );
  assert.deepEqual(
    proposed.filter((p) => p.changed).map((p) => p.text.trim()),
    ["people", "classes, alone or as a group."]
  );
  // The same words, whatever their case or the stop after them, aren't a change.
  assert.ok(wordDiff("Serve members first.", "serve members first").today.every((p) => !p.changed));
});
