// What keeps a walker from the code (the guard's rule for that role, lib/guard.ts). A walker is a person who has only
// the app: what it finds is worth something because it can't know how the app was meant to work. So it reads its own
// notes, the screenshots and the task graph, and never a file of the repository, the specs or a review's copy; and its
// shell runs the factory's commands for a walk and plain work on its own notes, nothing that runs code.
//
// By the instance's own role (A6G_ROLE), so a walker's subagents are held to it too.
import { basename, join } from "node:path";
import { expandPath, parseShell, type ShellCommand, unwrap } from "./shell.ts";

export const isWalker = (role = process.env.A6G_ROLE): boolean => role === "walker";
const ONLY_THE_APP = "a walker has only the app: it never reads the code or the specs, so what it finds is what a person would.";

// Where a walker's own files are, inside .a6g/run.
const OWN = ["scratch", "shots"];
// Where Claude Code keeps the output of the walker's own long commands.
const OUTPUT = /\/tool-results\/[^/]+$/;

// The a6g commands a walk needs, by their first words.
const COMMANDS = /^(?:walk (?:start|look|data|record|status)|task (?:add|note|show|list|help)|env status|ready|help)(?: |$)/;
// Plain work on its own notes: what each reads is checked as a path.
const PLAIN = new Set(["cat", "head", "tail", "ls", "wc", "sort", "uniq", "jq", "grep", "mkdir", "cp", "mv", "rm", "touch"]);
// Their options that take the next word, which is no file: a count, a pattern, a separator.
const TAKES: Record<string, RegExp> = {
  head: /^(?:-[nc]|--lines|--bytes)$/,
  tail: /^(?:-[nc]|--lines|--bytes)$/,
  sort: /^(?:-[kt]|--key|--field-separator)$/,
  uniq: /^(?:-[fsw]|--skip-fields|--skip-chars|--check-chars)$/,
  grep: /^(?:-[a-zA-Z]*[emABC]|--(?:regexp|max-count|context|after-context|before-context|include|exclude|exclude-dir))$/,
  jq: /^(?:--indent|--tab)$/,
  mkdir: /^-m$/,
};
// Words only: nothing they're given is a file they read (cd moves where the next one's paths start, which is followed).
const WORDS = new Set(["echo", "printf", "date", "sleep", "true", "pwd", "cd", "tr"]);

export interface Asked {
  tool: string;
  args: Record<string, unknown>;
  // Where the call is made from, the team's .a6g/run, and a path as it really is (links followed).
  start: string;
  work: string;
  canonical(path: string): string;
}

// Why a walker may not make this call, or null.
export function walkerRefusal({ tool, args, start, work, canonical }: Asked): string | null {
  const own = (path: string | null): boolean => {
    if (path === null) return false;
    const real = canonical(path);
    // The pictures of the app are in its own folders: one anywhere else could be a mock-up of what was meant.
    return OUTPUT.test(real) || OWN.some((dir) => real === canonical(join(work, dir)) || real.startsWith(`${canonical(join(work, dir))}/`));
  };
  const NOTES = `Read the app itself (T3 Code's browser, a6g walk look) or your own notes in .a6g/run/scratch/.`;
  if (tool === "Read" || tool === "Grep") {
    const path = String((tool === "Read" ? args["file_path"] : args["path"]) ?? "");
    return own(expandPath(path || ".", start)) ? null : `${ONLY_THE_APP} ${NOTES}`;
  }
  // What a language server says of the code is the code.
  if (tool === "LSP") return ONLY_THE_APP;
  if (tool.startsWith("mcp__"))
    // A browser drops tabs and line breaks inside an address, so they're dropped here before it's read.
    return /\b(?:file|view-source|filesystem|blob):/i.test(JSON.stringify(args).replace(/\\[tnr]|\s/g, ""))
      ? `${ONLY_THE_APP} A page is opened by its address in the app.`
      : null;
  if (tool === "WebFetch") return "a walker uses the app through a browser; it reads nothing else.";
  if (tool !== "Bash" && tool !== "Monitor") return null;
  for (const command of parseShell(String(args["command"] ?? ""), start)) {
    const why = shellRefusal(command, own);
    if (why) return why;
  }
  return null;
}

function shellRefusal(command: ShellCommand, own: (path: string | null) => boolean): string | null {
  const [first = "", ...rest] = command.words;
  // An assignment alone, or nothing left of a line that only redirects.
  if (!first && !command.redirects.length && !command.reads.length) return null;
  const verb = basename(first);
  const at = (word: string): string | null => expandPath(word, command.cwd);
  const elsewhere = [...command.reads, ...command.redirects].filter((path) => !/^\/dev\/(null|stdout|stderr)$/.test(path)).find((path) => !own(at(path)));
  if (elsewhere) return `${ONLY_THE_APP} ${elsewhere} isn't one of your notes (.a6g/run/scratch/).`;
  if (first === "a6g") {
    if (!COMMANDS.test(rest.join(" ")))
      return `a walker runs a6g walk, a6g task add, note, show and list, and a6g ready; a6g ${rest[0] ?? ""} is another role's.`;
    for (const [i, word] of rest.entries()) {
      const [flag = "", inline] = word.split(/=(.*)/s, 2);
      if (!/^--(?:body-file|steps)$/.test(flag)) continue;
      const file = inline ?? rest[i + 1] ?? "";
      if (!own(at(file))) return `${ONLY_THE_APP} ${file} isn't one of your notes: write it in .a6g/run/scratch/.`;
    }
    return null;
  }
  if (WORDS.has(verb) || !first) return null;
  if (!PLAIN.has(verb) || unwrap(command.words).length > 1)
    return `a walker's shell runs a6g walk, a6g task and plain work on its own notes (cat, grep, jq …), not ${verb}: nothing that runs code or reaches the repository.`;
  // The words that name files: every one the command is given but its options and what they take.
  const operands: string[] = [];
  const takes = TAKES[verb] ?? /^$/;
  // grep takes a pattern first and jq a filter, unless an option gives it (-e, -f), wherever that option stands.
  let pattern = (verb === "grep" || verb === "jq") && !rest.some((word) => /^-[a-zA-Z]*[ef]|^--(?:regexp|file|from-file)\b/.test(word));
  let past = false;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] as string;
    if (!past && word === "--") past = true;
    else if (!past && /^-./.test(word)) {
      // A file an option names (grep -f words, --file=words) is read like any other.
      if (/^-[a-zA-Z]*f$|^--(?:file|from-file)$/.test(word)) operands.push(rest[++i] ?? "");
      else if (/^-[a-zA-Z]*f./.test(word) && !/^--/.test(word) && (verb === "grep" || verb === "jq")) operands.push(word.replace(/^-[a-zA-Z]*?f/, ""));
      else if (takes.test(word)) i++;
      else if (word.includes("=")) operands.push(word.slice(word.indexOf("=") + 1));
    } else if (pattern) pattern = false;
    else operands.push(word);
  }
  // What the shell makes of a word isn't known here: a wildcard or a brace could name anything.
  const open = operands.find((word) => /[*?[\]{}]|\$/.test(word));
  if (open !== undefined) return `${ONLY_THE_APP} Name each of your own files in full: ${open} could be any file.`;
  const reading = operands.find((word) => !own(at(word)));
  if (reading !== undefined) return `${ONLY_THE_APP} ${reading} isn't one of your notes (.a6g/run/scratch/).`;
  // With no file named, ls lists where it stands, and grep -r reads it.
  const here = verb === "ls" || (verb === "grep" && rest.some((word) => /^-[a-zA-Z]*[rR]|^--recursive/.test(word)));
  if (here && !operands.length && !own(command.cwd)) return `${ONLY_THE_APP} Name one of your own folders: ls .a6g/run/scratch.`;
  return null;
}
