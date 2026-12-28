// What a role may change (team.json roles): what a merge holds its branch to, and so which work it's worth giving it.
import { factoryWrite, laneAllows, STANDING_BRIEF, type Team } from "./config.ts";
import { CLAIMS, type Task } from "./tasks/model.ts";

// The paths in a diff that a role may not change: outside its lane, the factory's own files, or the paths only the
// team's scripts write (team.json protect).
export function outsideLane(team: Team, role: string, paths: string[]): string[] {
  return paths.filter(
    (path) =>
      // Its standing briefs, which the guard lets it write only on a team whose code starts members.
      !(role === "planner" && STANDING_BRIEF.test(path)) &&
      (factoryWrite(team, role, path) || !laneAllows(team, role, path) || team.protect.some((rule) => new RegExp(rule).test(path)))
  );
}

// Why a role can't do a task: every file it names is one that role may not change, so its branch would be refused at the
// merge, after all the work. Null whenever that isn't sure: a task names its files as a guess, often as a folder or a
// pattern, and work that has a branch goes on.
//
// Where only some of what it names is outside, another role that takes its kind and may change all of it is the one to
// give it to: a tester was handed work on four files, may write one of them, and could only stop and say so.
export function laneRefusal(team: Team, role: string, t: Pick<Task, "id" | "files" | "branch"> & Partial<Pick<Task, "kind" | "role">>): string | null {
  if (!team.roles[role] || t.branch || !t.files.length) return null;
  const outside = (who: string): string[] => t.files.filter((name) => !mayTouch(team, who, name.trim().replace(/^\.\//, "")));
  const off = outside(role);
  if (off.length < t.files.length) {
    const { kind } = t;
    const better =
      off.length && kind && !t.role
        ? Object.keys(team.roles).find((other) => other !== role && CLAIMS[other]?.includes(kind) && !outside(other).length)
        : null;
    return better
      ? `task ${t.id} names ${off.slice(0, 3).join(", ")}${off.length > 3 ? `, and ${off.length - 3} more` : ""}, outside the ${role}'s lane, and the ${better} may change all it names`
      : null;
  }
  return `all that task ${t.id} names (${t.files.slice(0, 3).join(", ")}${t.files.length > 3 ? `, and ${t.files.length - 3} more` : ""}) is outside the ${role}'s lane, so its branch couldn't merge`;
}
export const renameFiles = (t: Pick<Task, "id">): string => `a6g task edit ${t.id} --files <what it really changes>, or --role <one that may>`;

function mayTouch(team: Team, role: string, name: string): boolean {
  const pattern = name.search(/[*?{]/);
  // One file, by its name ("infra/main.tf"; ".github" and "e2e" are folders more often than not).
  if (pattern < 0 && /[^/]\.[^/]*$/.test(name)) return !outsideLane(team, role, [name]).length;
  // Anything under a folder, or that starts as a pattern does.
  const under = pattern >= 0 ? name.slice(0, pattern) : `${name.replace(/\/$/, "")}/`;
  const { write = [], deny = [] } = team.roles[role] ?? {};
  if ([...deny, ...team.protect].some((rule) => takesAllUnder(rule, under))) return false;
  return write.some((rule) => {
    const start = rule === "*" ? "" : startOf(rule);
    return start.startsWith(under) || under.startsWith(start);
  });
}
// Whether a rule that matches a folder matches all that's in it: one that looks at how a path ends may not.
const takesAllUnder = (rule: string, under: string): boolean => under !== "" && !/\$|\(\?|\\b/i.test(rule) && new RegExp(rule).test(under);
// What every path that a rule matches starts with, as far as the rule says it in plain letters; "" when it doesn't.
function startOf(rule: string): string {
  if (!rule.startsWith("^") || rule.replace(/\([^()]*\)/g, "").includes("|")) return "";
  const plain = /^(?:[^\\.*+?()[\]{}|^$]|\\[^a-z0-9])*/i.exec(rule.slice(1))?.[0] ?? "";
  // A letter that may be left out, or come again, isn't one they all have.
  const letters = /[*?{]/.test(rule[1 + plain.length] ?? "") ? plain.replace(/\\?.$/, "") : plain;
  return letters.replace(/\\(.)/g, "$1");
}
