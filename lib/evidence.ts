// Evidence for a line of the app checklist (lib/ready.ts) that nothing in the repository can show: a backup that was
// restored, a rollback that was tried, a load test, what the app costs. One file a line, .a6g/run/state/evidence/<line>.json,
// always the newest. Only the factory's own code writes one, after it did the thing itself: a check the operator
// registered (a6g ready --check), or the hosting commands. There's no command that takes an agent's word for a line, and
// the guard refuses any agent the folder. docs/ready.md documents the format.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./paths.ts";
import { writeJson } from "./util.ts";

export interface Evidence {
  // The line it's for, as the checklist names it.
  line: string;
  // Whether it shows what the line asks: a restore that failed is evidence too, and leaves the line open.
  ok: boolean;
  // What was done and what came of it, in a line for the operator.
  what: string;
  // When it was done, and the commit it was done on (null when no commit has a say: a monthly bill).
  at: string;
  commit: string | null;
  // The factory code that did it: "check", or the command ("a6g backup").
  by: string;
  // For a registered check, the command as it ran: another command's evidence isn't this one's.
  check?: string;
  // The last it said, or where to see more.
  detail?: string;
  link?: string;
}

const LINE = /^[a-z][a-z0-9-]{0,39}$/;
export const evidenceFile = (home: string, line: string): string => join(stateDir(home), "evidence", `${line}.json`);

// Why this isn't a record the checklist can read, or null.
export function evidenceProblem(value: unknown, line?: string): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "it isn't an object";
  const record = value as Record<string, unknown>;
  if (typeof record["line"] !== "string" || !LINE.test(record["line"])) return "line names no line";
  if (line !== undefined && record["line"] !== line) return `it's for ${record["line"]}`;
  if (typeof record["ok"] !== "boolean") return "ok isn't true or false";
  if (typeof record["what"] !== "string" || !record["what"].trim()) return "what says nothing";
  if (typeof record["at"] !== "string" || Number.isNaN(Date.parse(record["at"]))) return "at isn't a time";
  if (record["commit"] !== null && (typeof record["commit"] !== "string" || !/^[0-9a-f]{40,64}$/.test(record["commit"])))
    return "commit is neither a full commit id nor null";
  if (typeof record["by"] !== "string" || !record["by"].trim()) return "by doesn't say what made it";
  return null;
}

// Keeps a line's newest evidence. For the factory's own code, once it has done the thing.
export function writeEvidence(home: string, record: Evidence): void {
  const problem = evidenceProblem(record);
  if (problem) throw new Error(`evidence for ${record.line}: ${problem}`);
  mkdirSync(join(stateDir(home), "evidence"), { recursive: true });
  writeJson(evidenceFile(home, record.line), record);
}

// A line's evidence, null when there's none, or why the file can't be read.
export function readEvidence(home: string, line: string): Evidence | null | { problem: string } {
  let text: string;
  try {
    text = readFileSync(evidenceFile(home, line), "utf8");
  } catch {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    const problem = evidenceProblem(value, line);
    return problem ? { problem } : (value as Evidence);
  } catch {
    return { problem: "it isn't JSON" };
  }
}
