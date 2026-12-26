// What the form that asks a Mac to start a project keeps of a choice made before (components/start-choices.ts): asked
// again after one stopped, on another Mac, or on one that was linked again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { carriesOn, type Earlier, theMac } from "../../components/start-choices.ts";

const LOFT = `m${"1".repeat(24)}`;
const CELLAR = `m${"2".repeat(24)}`;

test("an ask made again names the repository the one before it did, though its Mac no longer offers it, or has it already", () => {
  const made: Earlier[] = [
    { team: "hello", machine: LOFT, repo: { create: "hello" } },
    { team: "blog", machine: LOFT, repo: { existing: "blog-engine" } },
    { team: "port", machine: LOFT, repo: { github: "octocat/port" } },
  ];
  // One it was making, stopped before its first commit or after: made again, not refused as there already.
  assert.equal(carriesOn(made, "hello", LOFT, { create: "hello" }), true);
  assert.equal(carriesOn(made, "hello", LOFT, { create: "hello", publish: "private" }), true);
  // One already on the Mac, which stopped being offered once the team's checkout was beside it.
  assert.equal(carriesOn(made, "blog", LOFT, { existing: "blog-engine" }), true);
  // The one it made or cloned may be named as one that's there, too.
  assert.equal(carriesOn(made, "hello", LOFT, { existing: "hello" }), true);
  assert.equal(carriesOn(made, "port", LOFT, { existing: "port" }), true);
  assert.equal(carriesOn(made, "port", LOFT, { github: "Octocat/port" }), true);
  // Only that name's own, on that Mac: the Mac keeps what it made by the team's name.
  assert.equal(carriesOn(made, "hello-two", LOFT, { create: "hello" }), false);
  assert.equal(carriesOn(made, "hello", CELLAR, { create: "hello" }), false);
  assert.equal(carriesOn(made, "hello", LOFT, { create: "other" }), false);
  assert.equal(carriesOn(made, "blog", LOFT, { create: "blog-engine" }), false, "it was there before: nothing of that name was made");
  assert.equal(carriesOn(made, "port", LOFT, { github: "someone-else/port" }), false);
});

test("the Mac an ask was for is found by its id, or, linked again, by its name when only one has it", () => {
  const loft = { id: LOFT, name: "loft" };
  const cellar = { id: CELLAR, name: "cellar" };
  assert.equal(theMac([cellar, loft], LOFT, "loft"), loft);
  assert.equal(theMac([cellar, loft], LOFT, "renamed since"), loft);
  assert.equal(theMac([cellar, loft], `m${"9".repeat(24)}`, "loft"), loft);
  assert.equal(theMac([cellar, loft, { id: `m${"3".repeat(24)}`, name: "loft" }], `m${"9".repeat(24)}`, "loft"), null, "two have it: neither is guessed");
  assert.equal(theMac([cellar], LOFT, "loft"), null);
});
