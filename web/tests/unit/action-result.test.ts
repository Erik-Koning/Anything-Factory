// What a refusal's toast says of an item that left the page on its decision (components/action-result.ts): how the item
// leaves and comes back is the end-to-end tests' (tests/e2e/app.spec.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { named } from "../../components/action-result.ts";

test("a refusal names the item it's about, once", () => {
  const lost = "That didn't reach the server. Check your connection, then try again.";
  assert.equal(named("#12", lost), `#12: ${lost}`);
  assert.equal(named("d7", "Say what to do instead: the planner acts on your words."), "d7: Say what to do instead: the planner acts on your words.");
  // Words that name it already are left as they are.
  const changed = "#12 changed after this page was loaded. It's shown as it stands now: read it again, then decide.";
  assert.equal(named("#12", changed), changed);
  assert.equal(named("d7", "There's no decision d7 on this team."), "There's no decision d7 on this team.");
  // Another item's number isn't its own.
  assert.equal(named("#12", "#123 is in the way."), "#12: #123 is in the way.");
  assert.equal(named("#12", "Task 5#12 is in the way."), "#12: Task 5#12 is in the way.");
  // Outside such an item nothing is added.
  assert.equal(named(null, lost), lost);
  assert.equal(named(undefined, lost), lost);
});
