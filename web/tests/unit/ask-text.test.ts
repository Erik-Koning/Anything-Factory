// How Waiting on you reads a recommendation or a reason (components/ask-text.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { opening, pointsOf, sentencesOf, unlabelled, unlettered, verdictOf, whyLead as whyLeadOf, yesOf } from "../../components/ask-text.ts";

// The line and whether the reason says more than it; the reason in three is proved apart.
const whyLead = (text: string): { lead: string; more: boolean } => {
  const { lead, more } = whyLeadOf(text);
  return { lead, more };
};

test("a recommendation's verdict is its short opening before a colon, and nothing with a quote or code in it", () => {
  assert.deepEqual(verdictOf("Approve, on conditions: stub stays the default; nothing is sent"), {
    lead: "Approve, on conditions",
    rest: "stub stays the default; nothing is sent",
  });
  assert.deepEqual(verdictOf("Yes: one local-only line"), { lead: "Yes", rest: "one local-only line" });
  assert.equal(verdictOf("Add '--ulimit nofile=64000:64000' to the mongo docker run"), null);
  assert.equal(verdictOf('Add "content": ["apps/web"] to team.json'), null);
  assert.equal(verdictOf("(a) on the team's runs it always seeds"), null);
  assert.equal(verdictOf("a sentence that runs on for a good long while before it ever reaches: a colon"), null);
});

test("a recommendation that names no option goes under the yes whole, its verdict apart, and a yes never said twice", () => {
  // The verdict, said in bold, and the rest.
  assert.deepEqual(yesOf("Approve, on conditions: stub stays the default; nothing is sent"), {
    verdict: "Approve, on conditions",
    rest: "stub stays the default; nothing is sent",
  });
  // A verdict that is itself a yes: the yes says it already.
  assert.deepEqual(yesOf("Yes: one local-only line in the env file; nothing hosted changes"), {
    verdict: null,
    rest: "One local-only line in the env file; nothing hosted changes",
  });
  // No verdict: whole, never cut.
  const long = "Add '--ulimit nofile=64000:64000' to the mongo docker run in .a6g/adapters/env.sh (one line), or let the lane do it";
  assert.deepEqual(yesOf(long), { verdict: null, rest: long });
  assert.deepEqual(yesOf("add the key to the vault,  then approve it again"), { verdict: null, rest: "add the key to the vault, then approve it again" });
  // A recommendation against stays whole: agreeing with it is still a yes to the team.
  assert.deepEqual(yesOf("No: keep the receipts as they are"), { verdict: null, rest: "No: keep the receipts as they are" });
});

test("a text reads in sentences, cut where a capital follows a stop and never after an abbreviation", () => {
  assert.deepEqual(sentencesOf("It skips when both are unset (only away from the team's environment). Allowing a new skip is yours. Same as #26."), [
    "It skips when both are unset (only away from the team's environment).",
    "Allowing a new skip is yours.",
    "Same as #26.",
  ]);
  assert.deepEqual(sentencesOf("Some stay, e.g. The Guardian's. Others go."), ["Some stay, e.g. The Guardian's.", "Others go."]);
  assert.deepEqual(sentencesOf("one line, v1.2 of it"), ["one line, v1.2 of it"]);
});

test("why it's the operator's leads with the line that says so: no asides, no closing command, one part of a long sentence", () => {
  // The first sentence, where it says whose it is.
  assert.deepEqual(whyLead("Only the operator edits team.json. Without pages.content every commit makes all 8 verdicts due."), {
    lead: "Only the operator edits team.json.",
    more: true,
  });
  // A later one, where the first only describes; and of its parts, the one that says whose it is.
  assert.deepEqual(
    whyLead(
      "Three bare counts end on calendar days chosen for a December pilot. No donor has been invited yet. It is the operator's because a count would be kept past the day they ruled; the lengths and what is counted don't change."
    ),
    { lead: "It is the operator's because a count would be kept past the day they ruled.", more: true }
  );
  // Asides in brackets wait in the rest, and a path keeps its dot.
  assert.deepEqual(
    whyLead(
      "The fix is in .a6g/adapters/env.sh (the container's docker run needs --ulimit raised), which is the operator's own setup file: no lane may write it."
    ),
    { lead: "The fix is in .a6g/adapters/env.sh, which is the operator's own setup file: no lane may write it.", more: true }
  );
  assert.deepEqual(
    whyLead("the merge queue reads any new skip as checking less, and only you can allow that (Article 3, rules). What it does: it skips."),
    {
      lead: "The merge queue reads any new skip as checking less, and only you can allow that.",
      more: true,
    }
  );
  // The command that closes it waits in the rest.
  assert.deepEqual(
    whyLead(
      "Merge queue refused: the new step skips when E2E_SEED_DATABASE_URL is unset. Allowing a new skip is the operator's: a6g harness allow a6g/t-192 --sha ad93e608a. Same question as #26."
    ),
    { lead: "Allowing a new skip is the operator's.", more: true }
  );
  // None says so: the first sentence.
  assert.deepEqual(whyLead("The task edits the team's own setup document. Changes there are on the list to escalate."), {
    lead: "The task edits the team's own setup document.",
    more: true,
  });
  // One line is the whole of it, as the team wrote it.
  assert.deepEqual(whyLead("needs the carrier's API key"), { lead: "Needs the carrier's API key", more: false });
  assert.deepEqual(whyLead("Needs the carrier's API key, which only you hold."), {
    lead: "Needs the carrier's API key, which only you hold.",
    more: false,
  });
});

test("a brief opens with its first paragraph, or the first sentences of a long one, and the rest waits", () => {
  assert.deepEqual(
    opening(
      "Found by the tester on task 27. Three specs never run.\n\n1. E2E_DOC_PATH is unset, so these skip: tabs-chip-phone-dates.spec.ts, data-integrity.spec.ts and conflict-compare.spec.ts."
    ),
    {
      first: "Found by the tester on task 27. Three specs never run.",
      rest: "1. E2E_DOC_PATH is unset, so these skip: tabs-chip-phone-dates.spec.ts, data-integrity.spec.ts and conflict-compare.spec.ts.",
    }
  );
  // Little left: whole.
  assert.deepEqual(opening("A short brief.\n\nAnd one line more."), { first: "A short brief.\n\nAnd one line more.", rest: null });
  // One long paragraph: its first sentences.
  const long = `${"A sentence of the brief that runs on a while. ".repeat(20)}`.trim();
  const cut = opening(long, 100);
  assert.equal(cut.first, "A sentence of the brief that runs on a while. A sentence of the brief that runs on a while.");
  assert.equal(`${cut.first} ${cut.rest}`, long);
});

test("a recommendation that names an option by its letter reads without it", () => {
  assert.equal(unlettered("(a) on the team's runs it always seeds"), "On the team's runs it always seeds");
  assert.equal(unlettered("(b), behind the same sign-in"), "Behind the same sign-in");
  assert.equal(unlettered("Approve: let a builder do it"), "Approve: let a builder do it");
});

test("a reason that names itself says so once", () => {
  assert.equal(unlabelled("Why it's yours: the merge queue reads any new skip as checking less"), "the merge queue reads any new skip as checking less");
  assert.equal(unlabelled("Turning on a real provider sends data out"), "Turning on a real provider sends data out");
});

test("a brief's points are set apart: its paragraphs, and each numbered or dashed line", () => {
  assert.deepEqual(
    pointsOf("1. The path is unset, so these skip.\n2. The manifest isn't there:\n   nothing copies it.\n\nNeeded: stand-ins.\n- one\n- two"),
    ["1. The path is unset, so these skip.", "2. The manifest isn't there:\n   nothing copies it.", "Needed: stand-ins.", "- one", "- two"]
  );
  assert.deepEqual(pointsOf("One paragraph, with task 2. In it."), ["One paragraph, with task 2. In it."]);
});

test("the whole reason comes in three, around the sentence its line came from, as the team wrote it", () => {
  const reason =
    "Merge queue refused: the new step skips (only away from the team's own setup). Allowing a new skip is the operator's: a6g harness allow x. Same question as #26.";
  assert.deepEqual(whyLeadOf(reason).around, [
    "Merge queue refused: the new step skips (only away from the team's own setup). ",
    "Allowing a new skip is the operator's: a6g harness allow x.",
    " Same question as #26.",
  ]);
  assert.equal(whyLeadOf(reason).around.join(""), reason);
  assert.deepEqual(whyLeadOf("Only the operator edits team.json. The rest follows.").around, [
    "",
    "Only the operator edits team.json.",
    " The rest follows.",
  ]);
});

test("the reason to allow a commit is the team's own, where its recommendation reads as allowing it", async () => {
  const { allowReason } = await import("../../components/ask-text.ts");
  assert.equal(allowReason("(a) Allow it: the old checkout test is replaced by the new flow's"), "The old checkout test is replaced by the new flow's");
  assert.equal(allowReason("Yes, allow this commit: the admin page moved to its own app"), "The admin page moved to its own app");
  assert.equal(
    allowReason("Allow it because the suite's listing was never meant to cover the demo"),
    "The suite's listing was never meant to cover the demo"
  );
  // A recommendation against it, or none, starts nothing.
  assert.equal(allowReason("(b) Don't allow it: put the skipped test back"), "");
  assert.equal(allowReason("Restore the test first"), "");
  assert.equal(allowReason(null), "");
  // "Allowance" isn't "allow".
  assert.equal(allowReason("Allowances are the operator's"), "");
});
