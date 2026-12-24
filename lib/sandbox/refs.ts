#!/usr/bin/env node
// git's hooks for a push from a member's container (git.ts receiveArgs). Nothing the push says of the refs is believed:
// whether a branch is there is asked of git here, and whose it is written down only once git has moved it.
//   update <ref> <old> <new>   before each ref: exit 1 refuses it and says why, which git shows the member
//   post-receive               after: the refs that moved, one a line on its input
import { readFileSync } from "node:fs";
import { loadTeam } from "../config.ts";
import { quietGit, readJson, writeJson } from "../util.ts";
import { belongsTo, hasSubmodules, type PushRules, refProblem } from "./git.ts";

const [hook = "", ...words] = process.argv.slice(2);
const none = (sha: string): boolean => /^0+$/.test(sha);
const branchOf = (ref: string): string | undefined => /^refs\/heads\/(.+)$/.exec(ref)?.[1];
function refuse(why: string): never {
  console.error(`a6g: ${why}`);
  process.exit(1);
}
try {
  const rules = JSON.parse(process.env.A6G_PUSH ?? "") as PushRules;
  if (hook === "post-receive") {
    // A branch it made is its own from then on, and one it took away is nobody's.
    const owned = new Set(readJson<string[]>(rules.file, []));
    for (const line of readFileSync(0, "utf8").split("\n")) {
      const [, next = "", ref = ""] = line.split(" ");
      const name = branchOf(ref);
      if (!name) continue;
      if (none(next)) owned.delete(name);
      else owned.add(name);
    }
    writeJson(rules.file, [...owned]);
  } else {
    const [ref = "", , next = ""] = words;
    const team = loadTeam(process.env.A6G_HOME_DIR ?? "");
    const refs = quietGit(process.cwd(), "for-each-ref", "--format=%(refname)").split("\n").filter(Boolean);
    const why = refProblem(ref, refs.includes(ref), belongsTo(team, branchOf(ref) ?? ""), rules, refs);
    if (why) refuse(why);
    if (!none(next) && hasSubmodules(process.cwd(), next)) refuse("it adds a submodule, which the sandbox doesn't cover");
  }
} catch (error) {
  refuse(`this push couldn't be judged: ${(error as Error).message.split("\n")[0]}`);
}
