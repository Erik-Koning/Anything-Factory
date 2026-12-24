// What a6g register makes for a team with the sandbox on: the image its members run in, what T3 Code starts in place
// of claude, and what it runs in a new worktree. Dies, before anything of the team's changes, when it can't.
import { chmodSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { type Pin, useEngine } from "../docker.ts";
import type { Sandbox, Team } from "../config.ts";
import { versionDir } from "../paths.ts";
import { die, which } from "../util.ts";
import { checkoutOf } from "./box.ts";
import { repositoryProblem } from "./git.ts";
import { build, dockerfile, imageThere, ingredients, noteBuilt, tagOf } from "./image.ts";
import { missingLogins } from "./login.ts";

const shell = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
// A command T3 Code can start: it takes one path, and runs in a service whose PATH may have neither node nor docker.
export const launcherText = (node: string, launch: string, docker: string): string =>
  `#!/bin/sh\nPATH=${shell(dirname(docker))}${delimiter}"$PATH"\nexport PATH\nexec ${shell(node)} ${shell(launch)} "$@"\n`;

export function prepareSandbox(
  team: Team,
  sandbox: Sandbox,
  { run, version, engine }: { run: string; version: string; engine: Pin | null }
): { member: string; setup: string } {
  const problem = repositoryProblem(checkoutOf(team.home, team.home));
  if (problem) die(`the sandbox can't be on here: ${problem}`);
  const docker = which("docker");
  if (!docker || !engine)
    die("the sandbox runs each member in a container, and there's no Docker engine here: install one, or take sandbox out of team.json");
  useEngine(engine);
  const made = ingredients(sandbox.image);
  if ("problem" in made) die(made.problem);
  const text = dockerfile(made);
  if (!imageThere(tagOf(text))) console.info(`  making the members' image (${sandbox.image}, Claude Code ${made.claude}): a few minutes the first time…`);
  const failed = build(text);
  if (failed) die(`the members' image couldn't be made: ${failed}`);
  noteBuilt(run, { image: tagOf(text), claude: made.claude });
  const member = join(run, "member");
  writeFileSync(`${member}.new`, launcherText(process.execPath, join(versionDir(version), "lib", "sandbox", "launch.ts"), realpathSync(docker)));
  chmodSync(`${member}.new`, 0o755);
  renameSync(`${member}.new`, member);
  // Each subscription its members may run on needs a login a container can use.
  for (const missing of missingLogins(team.name)) console.warn(`  note: ${missing}`);
  return { member, setup: `${shell(member)} --a6g-setup` };
}
