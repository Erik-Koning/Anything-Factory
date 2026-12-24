// The guides for administrators, security teams and developers: their links lead somewhere, and what they give to copy
// holds up. The administrators' commands are run by test/prove.ts.
import { a6g, commit, makeRepo, ROOT, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

const GUIDES = ["SECURITY.md", "docs/administrators.md", "docs/security.md", "docs/developers.md", "docs/before-selling.md"];
const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");

test("each link and each file they name is there", () => {
  let looked = 0;
  for (const guide of GUIDES) {
    const text = read(guide);
    const named = [
      ...[...text.matchAll(/\]\((?!https?:)([^)#]+)[^)]*\)/g)].map((m) => join(dirname(guide), m[1] as string)),
      ...[...text.matchAll(/`((?:bin|lib|web|test|deploy|docs|templates|plugin)\/[\w./-]+)`/g)].map((m) => m[1] as string),
    ];
    for (const file of named) assert.ok(existsSync(join(ROOT, file)), `${guide} names ${file}`);
    looked += named.length;
  }
  assert.ok(looked > 25, `only ${looked} looked at`);
});

test("the developers' example of a check holds up", async () => {
  const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(read("docs/developers.md"))?.[1] ?? "");
  const home = makeRepo();
  write(home, { ".a6g/handoffs.json": JSON.stringify(example), "scripts/licences.sh": "#!/bin/sh\nexit 0\n" });
  assert.match((await a6g(["handoffs", "check", home], { cwd: home })).out, /licences\.sh isn't on a6g\/next yet/);
  // Committed as a program, as the guide says.
  chmodSync(join(home, "scripts/licences.sh"), 0o755);
  commit(home, {});
  const said = await a6g(["handoffs", "check", home], { cwd: home });
  assert.equal(said.code, 0, said.out);
  write(home, { ".a6g/handoffs.json": JSON.stringify({ ...example, steps: {} }) });
  const without = await a6g(["handoffs", "check", home], { cwd: home });
  assert.notEqual(without.code, 0);
  assert.match(without.out, /licences/);
});
