// Git for a member's container. The member commits in a git folder of its own, with everyone's branches and history to
// read; what it makes reaches the team's repository only as a push, which git checks object by object and refs.ts
// ref by ref. This machine's git never reads a file of git's that a member wrote: such a file can name a program to
// run (core.fsmonitor), and git here runs as the operator.
//
//   down: the team's branches, with the answer to whatever it asks, for its git folder's packed-refs
//   up:   its own branches and its HEAD, pushed after each of its commands (inside.mjs sync)
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { roleForBranch, type Team } from "../config.ts";
import { ticketOf } from "../tasks/model.ts";
import { claimMark } from "../tasks/ops.ts";
import { git, QUIET, quietGit, quietGitOk, readJson, writeJson } from "../util.ts";
import { type BoxDirs, type Checkout, OBJECTS } from "./box.ts";

export interface Head {
  // The branch it's on, whole (refs/heads/…), or null when it's on a commit.
  ref: string | null;
  sha: string;
}
export function headOf(checkout: Checkout): Head {
  const ref = spawnSync("git", [...QUIET, "symbolic-ref", "-q", "HEAD"], { cwd: checkout.path, encoding: "utf8" });
  return { ref: ref.status === 0 ? ref.stdout.trim() : null, sha: quietGit(checkout.path, "rev-parse", "HEAD") };
}

// As the repository has it, whatever quietWorktree turned off for one worktree.
const setting = (checkout: Checkout, name: string): string | null => {
  const found = spawnSync("git", ["--git-dir", checkout.common, "config", "--get", name], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : null;
};
const quoted = (value: string): string => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", " ")}"`;

// The member's git configuration: how the files here are kept, who commits, and nothing that names a program, an
// address or a credential of the operator's. A repository's own hooks folder (core.hooksPath inside it) stays: they
// run in the container. It's the member's to change from there: nothing here reads it again.
export function boxConfig(checkout: Checkout): string {
  const lines = ["[core]", "\tbare = false", "\tlogallrefupdates = true"];
  const sha256 = setting(checkout, "extensions.objectFormat");
  lines.push(`\trepositoryformatversion = ${sha256 ? 1 : 0}`);
  for (const name of ["filemode", "ignorecase", "symlinks", "autocrlf", "eol", "precomposeunicode"]) {
    const value = setting(checkout, `core.${name}`);
    if (value !== null && /^\w+$/.test(value)) lines.push(`\t${name} = ${value}`);
  }
  const hooks = setting(checkout, "core.hooksPath");
  lines.push(`\thooksPath = ${hooks && !hooks.startsWith("/") && !hooks.startsWith("~") && !hooks.includes("..") ? quoted(hooks) : "/dev/null"}`);
  if (checkout.shared) lines.push("\tsparseCheckout = true", "[sparse]", "\texpectFilesOutsideOfPatterns = true");
  if (sha256) lines.push("[extensions]", `\tobjectFormat = ${quoted(sha256)}`);
  lines.push("[user]");
  for (const name of ["name", "email"])
    lines.push(`\t${name} = ${quoted(setting(checkout, `user.${name}`) ?? (name === "name" ? "a6g member" : "member@localhost"))}`);
  lines.push("[commit]", "\tgpgSign = false", "[tag]", "\tgpgSign = false", "[gc]", "\tauto = 0", "[maintenance]", "\tauto = false", "");
  return lines.join("\n");
}

// Why this repository's members can't be boxed in, or null.
export function repositoryProblem(checkout: Checkout, ref = "HEAD"): string | null {
  if (existsSync(join(checkout.common, "objects", "info", "alternates")))
    return "the repository borrows its objects from another (git clone --shared or --reference), which a container doesn't see: git repack -a -d, then remove .git/objects/info/alternates";
  // A submodule's git folder is in the worktree, where the member writes it and this machine's git status would read it.
  if (hasSubmodules(checkout.path, ref)) return "the repository has submodules, which the sandbox doesn't cover";
  return programProblem(checkout) ?? sharedConfigProblem(checkout);
}

// Git starts the programs its settings name for a file's content from the worktree's folder, and .gitattributes, which
// a member writes, says for which files. One that's a file there, or that an interpreter looks for there, would be the
// member's own, run on this machine.
const CONTENT_PROGRAMS = "^(filter\\..*\\.(clean|smudge|process)|diff\\.(external|.*\\.(textconv|command))|merge\\..*\\.driver)$";
const INTERPRETER = /^["']?(?:\S*\/)?(?:env|sh|bash|zsh|dash|node|npx|npm|pnpm|yarn|bun|bunx|deno|tsx|python[\d.]*|ruby|perl|php|make)["']?$/;
const fromTheTree = (command: string): boolean => {
  const words = command.trim().split(/\s+/);
  return INTERPRETER.test(words[0] ?? "") || /[;&|`$]/.test(command) || words.some((word) => word.includes("/") && !/^["']?[/~]/.test(word));
};
function programProblem(checkout: Checkout): string | null {
  const found = spawnSync("git", ["--git-dir", checkout.common, "config", "-z", "--get-regexp", CONTENT_PROGRAMS], { encoding: "utf8" });
  for (const entry of (found.stdout ?? "").split("\0").filter(Boolean)) {
    const [name = "", command = ""] = entry.split(/\n([^]*)/, 2);
    if (command && fromTheTree(command))
      return `git's setting ${name} runs "${command}" from the folder a member writes in, on this machine: git config --unset ${name}, or name a program outside the repository`;
  }
  return null;
}

// T3 Code's git and the operator's look into a member's worktree too. Where the repository's settings lead them to its
// own files for a program (core.hooksPath .husky, a relative core.fsmonitor), those are off in that one worktree, by
// git's own settings for one (extensions.worktreeConfig). The member's git, in its container, still runs its hooks.
const leadsIn = (value: string | null): boolean =>
  value !== null && !isAbsolute(value) && !value.startsWith("~") && !/^(true|false|\d+|yes|no|on|off)?$/i.test(value);
const toQuiet = (checkout: Checkout): string[] => ["core.hooksPath", "core.fsmonitor"].filter((name) => leadsIn(setting(checkout, name)));
// With settings for one worktree on, git takes these two from the shared file for all of them.
function sharedConfigProblem(checkout: Checkout): string | null {
  if (!toQuiet(checkout).length || setting(checkout, "extensions.worktreeConfig") === "true") return null;
  const found = spawnSync("git", ["config", "--file", join(checkout.common, "config"), "--get-regexp", "^core\\.(bare|worktree)$"], { encoding: "utf8" });
  return /^core\.(worktree |bare true)/m.test(found.stdout ?? "")
    ? "the repository keeps its hooks among its own files (core.hooksPath), and as a bare one can't have them off in a member's worktree alone: git config --unset core.hooksPath"
    : null;
}
export function quietWorktree(checkout: Checkout): void {
  if (checkout.shared) return;
  for (const name of toQuiet(checkout)) {
    if (setting(checkout, "extensions.worktreeConfig") !== "true")
      git(checkout.common, "--git-dir", checkout.common, "config", "extensions.worktreeConfig", "true");
    git(checkout.path, "config", "--worktree", name, name === "core.hooksPath" ? "/dev/null" : "false");
  }
}
export function hasSubmodules(cwd: string, ref: string): boolean {
  const tree = spawnSync("git", [...QUIET, "ls-tree", "-r", "-z", "--format=%(objectmode)", ref], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (tree.error || tree.status !== 0) throw new Error(`git ls-tree ${ref} failed: ${(tree.error?.message ?? tree.stderr).trim()}`);
  return tree.stdout.split("\0").includes("160000");
}

// The member's git folder, made once; it keeps it (its index, its stash) from one turn to the next. Whether it's new.
export function makeGit(checkout: Checkout, dirs: BoxDirs, branch: string): boolean {
  const at = checkout.gitDir === checkout.common ? dirs.git : join(dirs.git, "worktrees", basename(checkout.gitDir));
  const made = join(dirs.dir, "made");
  if (existsSync(made)) return false;
  rmSync(dirs.git, { recursive: true, force: true });
  for (const dir of ["objects/info", "objects/pack", "refs/heads", "refs/tags", "info"]) mkdirSync(join(dirs.git, dir), { recursive: true });
  mkdirSync(at, { recursive: true });
  writeFileSync(join(dirs.git, "objects/info/alternates"), `${OBJECTS}\n`);
  for (const file of ["shallow", "info/exclude"])
    if (existsSync(join(checkout.common, file))) copyFileSync(join(checkout.common, file), join(dirs.git, file));
  const head = headOf(checkout);
  writeFileSync(join(dirs.git, "HEAD"), `ref: refs/heads/${branch}\n`);
  writeFileSync(join(dirs.git, "config"), boxConfig(checkout));
  // A copy of the team's checkout leaves .a6g/ to the real one, which is over it.
  if (checkout.shared) writeFileSync(join(dirs.git, "info", "sparse-checkout"), "/*\n!/.a6g/\n");
  writeFileSync(join(at, "HEAD"), head.ref ? `ref: ${head.ref}\n` : `${head.sha}\n`);
  if (at !== dirs.git) {
    writeFileSync(join(at, "commondir"), "../..\n");
    writeFileSync(join(at, "gitdir"), `${join(checkout.path, ".git")}\n`);
  }
  writeFileSync(made, "");
  return true;
}

// Everyone's branches as they are now, as git keeps them in packed-refs. The container writes the file itself (inside.mjs
// settle): one written here can take a moment to be seen there, through the engine's shared folders.
export function refsNow(checkout: Checkout): string {
  const refs = quietGit(
    checkout.common,
    "for-each-ref",
    "--format=%(objectname) %(refname)%(if)%(*objectname)%(then)%0a^%(*objectname)%(end)",
    "refs/heads",
    "refs/remotes",
    "refs/tags"
  );
  return refs ? `# pack-refs with: peeled fully-peeled sorted \n${refs}\n` : "";
}

// The branches this container made, kept where it can't write.
const ownedFile = (dirs: BoxDirs): string => join(dirs.dir, "owned.json");
export const ownedBy = (dirs: BoxDirs): string[] => readJson<string[]>(ownedFile(dirs), []);
export const own = (dirs: BoxDirs, names: string[]): void => writeJson(ownedFile(dirs), [...new Set(names)]);

// What a push from a container is judged by.
export interface PushRules {
  id: string;
  // The branches nobody but the merge queue moves.
  kept: string[];
  owned: string[];
  // The tasks this worktree has claimed, whose branches (an earlier member's) it carries on.
  claimed: string[];
  prefix: string;
  role: string;
  file: string;
}
export function pushRules(team: Team, role: string, id: string, checkout: Checkout, dirs: BoxDirs, run: string): PushRules {
  const mark = readJson<{ worktree?: string; ids?: string[] } | null>(claimMark(run, checkout.path), null);
  return {
    id,
    kept: [...new Set([team.branch, team.base, ...team.protectedBranches, team.push?.branch ?? "", team.push?.pullRequest ?? ""])].filter(Boolean),
    owned: ownedBy(dirs),
    claimed: mark?.worktree === checkout.path ? (mark.ids ?? []) : [],
    prefix: team.branchPrefix,
    role,
    file: ownedFile(dirs),
  };
}
export const boxRef = (id: string): string => `refs/a6g/boxes/${id}`;

// Why a container may not move `ref`, or null. `exists`: the team's repository has it already; `belongs`: the role
// whose branches are named like this.
export function refProblem(ref: string, exists: boolean, belongs: string | null, rules: PushRules, refs: string[] = []): string | null {
  if (ref === boxRef(rules.id)) return null;
  const name = /^refs\/heads\/(.+)$/.exec(ref)?.[1];
  if (!name) return `${ref} isn't a branch: a member pushes nothing else`;
  const twin = sameButForCase(ref, [...refs, ...rules.kept.map((kept) => `refs/heads/${kept}`), `refs/heads/${rules.prefix}/`]);
  if (twin) return `${name} is ${twin.replace(/^refs\/heads\//, "")} but for its capitals, and on this machine that can be the same branch`;
  if (!/^[\x21-\x7e]+$/.test(name)) return `${name.replace(/[^\x20-\x7e]/g, "?")}: a branch's name is plain letters, digits and signs`;
  if (rules.kept.includes(name)) return `${name} moves only through the merge queue (a6g merge)`;
  if (rules.owned.includes(name)) return null;
  if (belongs !== null && belongs !== rules.role) return `${name} is named like a ${belongs}'s branch, and this is a ${rules.role}`;
  if (!exists) return null;
  const task = ticketOf(name, rules.prefix);
  if (task && rules.claimed.includes(task)) return null;
  return `${name} is another member's branch${task ? `: claim task ${task} to carry it on (a6g task claim ${task})` : ""}`;
}
// A Mac's disk takes A6G/next and a6g/next for one file, so git may write the one for the other. The ref that `ref`
// differs from only in capitals, in its name or in a folder it starts with.
export function sameButForCase(ref: string, refs: string[]): string | null {
  const mine = ref.split("/");
  return (
    refs.find((other) => {
      const theirs = other.split("/");
      const at = theirs.findIndex((part, i) => part !== mine[i]);
      return at !== -1 && theirs[at]?.toLowerCase() === mine[at]?.toLowerCase();
    }) ?? null
  );
}
export const belongsTo = (team: Team, name: string): string | null => roleForBranch(team, name);

// git receive-pack for one push, as this machine runs it: every object checked, none of the repository's own hooks,
// and lib/sandbox/refs.ts (through `hooks`) judging each ref.
export const receiveArgs = (checkout: Checkout, hooks: string): string[] => [
  ...["-c", `core.hooksPath=${hooks}`, "-c", "core.fsmonitor=false"],
  ...["-c", "receive.fsckObjects=true", "-c", "receive.maxInputSize=1g"],
  ...["-c", "receive.denyCurrentBranch=ignore", "-c", "receive.denyDeletes=false", "-c", "receive.denyNonFastForwards=false"],
  ...["-c", "receive.autogc=false", "-c", "receive.hideRefs=refs/t3"],
  "receive-pack",
  checkout.common,
];
// The hooks git runs for a push, as files it can start: one asked about each ref before it moves, one told what moved.
export function writeReceiveHook(folder: string, refs: string): string {
  mkdirSync(folder, { recursive: true });
  const shell = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;
  for (const name of ["update", "post-receive"]) {
    const hook = join(folder, name);
    writeFileSync(`${hook}.${process.pid}`, `#!/bin/sh\nexec ${shell(process.execPath)} ${shell(refs)} ${name} "$@"\n`, { mode: 0o755 });
    renameSync(`${hook}.${process.pid}`, hook);
  }
  return folder;
}

// The worktree here follows its member: on the branch it's on when that's its own, else on the commit. The files are
// the same ones; only git's record of them moves. A branch of its own that isn't among the ones it has now (`names`)
// was renamed or dropped, and goes here too.
export function follow(checkout: Checkout, dirs: BoxDirs, head: Head, names: string[] | null): void {
  if (!/^[0-9a-f]{40,64}$/.test(head.sha) || !quietGitOk(checkout.path, "cat-file", "-e", `${head.sha}^{commit}`))
    throw new Error("that commit isn't here");
  if (hasSubmodules(checkout.path, head.sha)) throw new Error("it adds a submodule, which the sandbox doesn't cover");
  const owned = ownedBy(dirs);
  const name = /^refs\/heads\/(.+)$/.exec(head.ref ?? "")?.[1];
  const at = headOf(checkout);
  const mine = name !== undefined && owned.includes(name) && quietGit(checkout.path, "rev-parse", `refs/heads/${name}`) === head.sha;
  if (mine && at.ref !== head.ref) quietGit(checkout.path, "symbolic-ref", "HEAD", `refs/heads/${name}`);
  else if (!mine && (at.ref !== null || at.sha !== head.sha)) quietGit(checkout.path, "update-ref", "--no-deref", "HEAD", head.sha);
  quietGit(checkout.path, "reset", "--quiet", "--mixed");
  const dropped = names ? owned.filter((branch) => branch !== name && !names.includes(branch)) : [];
  for (const branch of dropped)
    if (quietGitOk(checkout.path, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`))
      quietGit(checkout.path, "update-ref", "-d", `refs/heads/${branch}`);
  if (dropped.length)
    own(
      dirs,
      owned.filter((branch) => !dropped.includes(branch))
    );
}
export const seenHead = (dirs: BoxDirs): Head | null => {
  try {
    return JSON.parse(readFileSync(join(dirs.dir, "head.json"), "utf8")) as Head;
  } catch {
    return null;
  }
};
export const noteHead = (dirs: BoxDirs, head: Head): void => writeJson(join(dirs.dir, "head.json"), head);
