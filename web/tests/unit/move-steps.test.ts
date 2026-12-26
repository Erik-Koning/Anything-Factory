// The steps Teams gives for a team whose tasks are in files on its Mac (components/move-steps.ts): every one the move
// takes, in the order the factory's own command needs them (lib/commands/task.ts migrateTasks).
import assert from "node:assert/strict";
import { test } from "node:test";
import { moveSteps } from "../../components/move-steps.ts";

test("moving a team's tasks here says each step: connect, pause, copy, say so in team.json, register, resume", () => {
  const steps = moveSteps({ name: "notes", home: "~/code/notes-a6g" }, "attic");
  assert.deepEqual(
    steps.map((step) => step.command),
    [
      "a6g connect mongo",
      "a6g pause notes",
      "a6g task migrate --to mongo",
      'git commit -m "Tasks in MongoDB" .a6g/team.json',
      "a6g register",
      "a6g resume notes",
    ]
  );
  assert.match(steps[0]?.says ?? "", /on attic/);
  assert.match(steps[2]?.says ?? "", /~\/code\/notes-a6g/, "where its tasks are: those after it are run there too");
  assert.match(steps[3]?.says ?? "", /"store": "mongo" beside what's in it already/, "its other settings of tasks stay");
});
