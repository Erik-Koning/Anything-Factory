// Which of the repository's own files a command of the operator's runs: sh scripts/up.sh, cd scripts && ./up.sh,
// npm run up, npx tsx scripts/up.ts. Two things go by it: a branch's preview takes them from the integration branch, so a
// branch can't bring its own; and the operator is told which of them changed before they agree to them. What can't be
// worked out is said, never left out: `unsure` has the words that name something nobody can know from here.
import { posix } from "node:path";
import { parseShell, SUBSTITUTED, unwrap } from "../shell.ts";
import { git } from "../util.ts";

export interface Runs {
  files: string[];
  unsure: string[];
}
// Programs that run a file they're given, and runners of a command in some environment, by the word it follows.
const RUNTIME = /^(?:node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php|Rscript|swift|lua)$/;
const RUNNER: Record<string, string> = { uv: "run", poetry: "run", pipenv: "run", pdm: "run", rye: "run", hatch: "run", bundle: "exec" };
const PACKAGES = /^(?:npm|pnpm|yarn|bun)$/;
// Those that do what a file of the repository says, in words this doesn't read.
const BUILDERS = /^(?:just|task|rake|gradlew?|mvnw?|ant|invoke|fab|nx|turbo|lerna|cmake|ninja|bazel|mage|eval|xargs|parallel)$/;
const ELSEWHERE = /^(?:-C|--dir|--prefix|--cwd|--filter|-F|-w|--workspaces?|-r|--recursive|workspace)(?:=|$)/;
const SHELL_FILE = /\.(?:sh|bash|zsh)$/;
const DEEPEST = 6;

export function runsOf(home: string, ref: string, commands: (string | null)[]): Runs {
  const tracked = new Set(git(home, "ls-tree", "-r", "--name-only", "-z", ref).split("\0").filter(Boolean));
  const files = new Set<string>();
  const unsure = new Set<string>();
  const read = (path: string): string => git(home, "show", `${ref}:${path}`);
  const inside = (dir: string, word: string): string | null => {
    const path = posix.relative(home, posix.resolve(dir, word));
    return path.startsWith("..") || path === "" ? null : path;
  };
  // A file it runs, and what that one runs in turn, where it's a shell's and can be read as these are.
  const runs = (path: string, depth: number): void => {
    if (files.has(path)) return;
    files.add(path);
    if (!SHELL_FILE.test(path)) return;
    const inner = new Set(unsure);
    visit(read(path), home, depth + 1, (found) => SHELL_FILE.test(found));
    // A script is full of words only it knows: those it can't be asked about.
    for (const word of unsure) if (!inner.has(word)) unsure.delete(word);
  };
  const packages = (words: string[], raw: string[], cwd: string, depth: number): void => {
    const [name = "", ...rest] = words;
    const script =
      rest[0] === "run" ? rest[1] : /^(?:test|start|stop|restart)$/.test(rest[0] ?? "") || name === "yarn" || name === "pnpm" ? rest[0] : null;
    if (!script || script.startsWith("-")) return;
    const own = inside(cwd, "package.json") ?? "package.json";
    const all = [...tracked].filter((path) => path === "package.json" || path.endsWith("/package.json"));
    const has = all.flatMap((path) => {
      try {
        const scripts = (JSON.parse(read(path)) as { scripts?: Record<string, string> }).scripts ?? {};
        return scripts[script] === undefined ? [] : [{ path, scripts }];
      } catch {
        return [];
      }
    });
    const here = raw.some((word) => ELSEWHERE.test(word)) ? has : has.filter(({ path }) => path === own);
    // yarn add, pnpm install: a command of its own, and no script.
    if (!here.length) return void (rest[0] === "run" && unsure.add(`${name} run ${script}`));
    for (const { path, scripts } of here) {
      files.add(path);
      for (const one of [`pre${script}`, script, `post${script}`])
        if (scripts[one] !== undefined) visit(scripts[one], posix.join(home, posix.dirname(path)), depth + 1);
    }
  };
  const make = (words: string[], cwd: string, depth: number): void => {
    const after = (flag: RegExp): string | undefined => words[words.findIndex((word) => flag.test(word)) + 1 || words.length];
    const dir = posix.resolve(cwd, after(/^(?:-C|--directory)$/) ?? ".");
    const file = [after(/^(?:-f|--file)$/) ?? "", "GNUmakefile", "makefile", "Makefile"]
      .map((name) => name && inside(dir, name))
      .find((path) => path && tracked.has(path));
    if (!file) return void unsure.add(words.join(" "));
    files.add(file);
    const text = read(file);
    for (const target of words.slice(1).filter((word, i) => /^[\w./-]+$/.test(word) && !word.startsWith("-") && !/^-[Cf]$/.test(words[i] ?? ""))) {
      const recipe = new RegExp(`^${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:(?!=)[^\\n]*\\n((?:\\t[^\\n]*\\n?)*)`, "m").exec(`${text}\n`)?.[1];
      if (!recipe) unsure.add(`make ${target}`);
      else for (const line of recipe.split("\n")) visit(line.replace(/^\t[@+-]*/, ""), dir, depth + 1);
    }
  };
  function visit(command: string, dir: string, depth: number, takes: (path: string) => boolean = () => true): void {
    if (depth > DEEPEST) return void unsure.add(command);
    let parsed: ReturnType<typeof parseShell>;
    try {
      parsed = parseShell(command.replace(/\$\{?PWD\}?/g, dir), dir);
    } catch {
      return void unsure.add(command);
    }
    const take = (path: string | null): boolean => {
      if (!path || !tracked.has(path)) return false;
      if (takes(path)) runs(path, depth);
      return true;
    };
    for (const { words: raw, cwd, reads } of parsed) {
      const known = (word: string): boolean => !word.includes(SUBSTITUTED) && !/[$`*?]/.test(word);
      const program = (words: string[]): void => {
        const variants = unwrap(words);
        const [first = "", ...rest] = variants.at(-1) ?? [];
        const name = posix.basename(first);
        if (!known(first)) return void unsure.add(first);
        // What a shell is handed is a file, whatever its name.
        if (/^(?:(?:ba|z|da|k)?sh|source|\.)$/.test(posix.basename(variants.at(-2)?.[0] ?? ""))) {
          if (!take(inside(cwd, first)) && inside(cwd, first) !== null) unsure.add(first);
          return;
        }
        if (rest.includes("--")) return program(rest.slice(rest.indexOf("--") + 1));
        if (/^(?:ba|z|da|k)?sh$/.test(name)) {
          // What's on its input: another command's words, or a file's.
          if (!rest.some((word) => /^-[a-z]*c$/.test(word)) && !reads.some((path) => take(inside(cwd, path)))) unsure.add(command.trim());
        } else if (RUNNER[name] && rest[0] === RUNNER[name]) program(rest.slice(1));
        else if (name === "make" || name === "gmake") make([name, ...rest], cwd, depth);
        else if (BUILDERS.test(name)) unsure.add([first, ...rest].join(" "));
        else if (RUNTIME.test(name) && !(name === "bun" && rest[0] === "run" && !/[./]/.test(rest[1] ?? ""))) {
          const module = rest[rest.indexOf("-m") + 1];
          if (/^python/.test(name) && rest.includes("-m") && module) {
            const at = module.replaceAll(".", "/");
            if (!take(inside(cwd, `${at}.py`))) take(inside(cwd, `${at}/__main__.py`));
            return;
          }
          // Up to the script itself: what comes after is what it's run on.
          for (const [i, word] of rest.entries()) {
            const value = word.startsWith("-") ? word.slice(word.indexOf("=") + 1) : word;
            if (!known(value)) unsure.add(value);
            const found = take(inside(cwd, value));
            if (word.startsWith("-") || word === "run" || word === "watch" || (rest[i - 1] ?? "").startsWith("-")) continue;
            if (!found && /[./]/.test(word)) unsure.add(word);
            break;
          }
        } else if (PACKAGES.test(name)) packages([name, ...rest], raw, cwd, depth);
        else if (first.includes("/") && !take(inside(cwd, first)) && inside(cwd, first) !== null) unsure.add(first);
      };
      program(raw);
      // What's handed to a shell further on: cat scripts/up.sh | sh.
      if (parsed.length > 1 && posix.basename(raw[0] ?? "") === "cat") for (const word of raw.slice(1)) take(inside(cwd, word));
    }
  }
  for (const command of commands) if (command) visit(command, home, 0);
  return { files: [...files], unsure: [...unsure] };
}

// What the operator reads before they agree to `commands` as they are at `to`: the files those run that changed since
// `from`, or all of them when nothing was agreed before; and where what they run can't be told, everything that did.
export interface Changed {
  files: string[];
  unsure: string[];
  all: string[];
}
export function changedIn(home: string, from: string | null, to: string, commands: (string | null)[]): Changed {
  const now = runsOf(home, to, commands);
  if (from === null) return { files: now.files, unsure: now.unsure, all: [] };
  const was = runsOf(home, from, commands);
  const all = git(home, "diff", "--name-only", "--no-renames", "-z", from, to).split("\0").filter(Boolean);
  const run = new Set([...now.files, ...was.files]);
  return { files: all.filter((path) => run.has(path)), unsure: now.unsure, all };
}
const MOST_NAMED = 12;
// Nothing, when none did and nothing is unknown.
export function changedWords(changed: Changed, from: string | null, to: string): string[] {
  const diff = (paths: string[]): string => `git diff ${from?.slice(0, 9)} ${to.slice(0, 9)}${paths.length ? ` -- ${paths.join(" ")}` : ""}`;
  const { files, unsure, all } = changed;
  const rest = all.filter((path) => !files.includes(path));
  return [
    ...(!files.length
      ? []
      : from === null
        ? [`You haven't agreed to any of this yet. Read first: ${files.join(", ")}`]
        : [`Changed since you last agreed to them: ${files.join(", ")} (${diff(files)})`]),
    ...(unsure.length
      ? [
          `What this runs can't be told from here: ${unsure.join("; ")}. ${
            from === null
              ? "Read it first."
              : rest.length
                ? `So every other file that changed may be part of it: ${rest.slice(0, MOST_NAMED).join(", ")}${rest.length > MOST_NAMED ? ` and ${rest.length - MOST_NAMED} more` : ""} (${diff([])})`
                : "No other file changed since you last agreed."
          }`,
        ]
      : []),
  ];
}
