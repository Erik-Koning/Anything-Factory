// Who is calling a hook or an agent-facing command: which team (its T3 instance sets A6G_TEAM, A6G_HOME_DIR and
// A6G_RUN), which role (Claude Code's agent type, "a6g:<role>") and where the team's run folder is. People's own
// Claude sessions in the same repository set none of these, so the factory never affects them.
import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { type LoadedTeam, loadTeam, roleOfAgent } from "./config.ts";
import { pinOf, useEngine } from "./docker.ts";
import { defaultRunDir, findHome } from "./paths.ts";
import { platform } from "./platform/index.ts";
import { die } from "./util.ts";

// What Claude Code sends a hook on stdin (the fields the factory's hooks read).
export interface HookInput {
  session_id?: string;
  hook_event_name?: string;
  transcript_path?: string;
  cwd?: string;
  agent_type?: string;
  agent_id?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
  stop_hook_active?: boolean;
  prompt?: string;
  source?: string;
}

export const inTeam = (): boolean => Boolean(process.env.A6G_TEAM);
// The operator, for the commands that give them more than a member: a person runs them with none of a member's
// identity set, so a member that clears one of these (env -u A6G_TEAM) is still a member.
export const asOperator = (): boolean => !process.env.A6G_TEAM && !process.env.A6G_ROLE && !process.env.A6G_HOME_DIR;
// Whether a member's process is among those this one came from: what clears a member's identity (env -u A6G_TEAM …) was
// still started by something that has it (its claude: a Mac doesn't say what its own shells were started with). A
// seatbelt: a process that lets go of its parents first gets past it.
export function underMember(): boolean {
  const parents = new Map(
    (spawnSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "").split("\n").map((line) => {
      const [pid, parent] = line.trim().split(/\s+/).map(Number);
      return [pid ?? 0, parent ?? 0];
    })
  );
  const before: number[] = [];
  for (let pid = process.ppid; pid > 1 && !before.includes(pid); pid = parents.get(pid) ?? 0) before.push(pid);
  return before.some((pid) => /(?:^|\s)A6G_(?:TEAM|ROLE|HOME_DIR)=\S/.test(platform.startedWith(pid)));
}
// Whether someone could be sitting at it: a terminal of its own, though its input may come from a pipe.
export function atTerminal(): boolean {
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}
export const inSetup = (): boolean => process.env.A6G_SETUP === "1";

// The operator's own commands (init, register, start, pause, …) refuse an agent on a team, as merge and verdict
// refuse the wrong role: belt and braces with the guard, which can be got past.
export function operatorOnly(command: string): void {
  if (inTeam()) die(`${command} is the operator's; an agent on a team (A6G_TEAM=${process.env.A6G_TEAM}) doesn't run it`);
}

export interface TeamSession {
  home: string;
  team: LoadedTeam;
  run: string;
  role: string;
}

export function teamSession({
  cwd,
  team: name,
  agentType,
  strict = true,
}: { cwd?: string | undefined; team?: string | undefined; agentType?: string | undefined; strict?: boolean } = {}): TeamSession {
  const home = findHome({ ...(cwd === undefined ? {} : { cwd }), team: name });
  if (!home) throw new Error("not in a team: no A6G_HOME_DIR and no .a6g/team.json above the working directory");
  const team = loadTeam(home, { strict });
  const run = process.env.A6G_RUN ? resolve(process.env.A6G_RUN) : defaultRunDir(team.name);
  // What the command goes on to run (the gate, the environment's script, a check after a merge) reaches the team's
  // Docker engine, whoever runs it: a member's instance sets it too, but a person's shell doesn't.
  useEngine(pinOf(team.name, home));
  return { home, team, run, role: roleFor(agentType) };
}

// The member's role comes from its T3 instance (A6G_ROLE). Claude Code's agent type only lowers it: a session whose
// agent type isn't the member's own is a subagent (Explore, or even one named a6g:planner), and a role the team
// doesn't have writes nothing and runs none of the owned commands.
export function roleFor(agentType: string | undefined): string {
  const own = process.env.A6G_ROLE ?? "";
  if (agentType === undefined || agentType === "") return own;
  if (!own) return roleOfAgent(agentType);
  // A role of the team's own runs as its base's agent (lib/config.ts agentOf).
  const agent = process.env.A6G_BASE ? `a6g:own-${process.env.A6G_BASE}` : `a6g:${own}`;
  return agentType === agent ? own : `subagent:${agentType}`;
}

// In setup the session is the setup agent's (agent type a6g:setup, or none); its own subagents write nothing.
export const setupRole = (agentType: string | undefined): string =>
  agentType === undefined || agentType === "" || agentType === "a6g:setup" ? "setup" : `subagent:${agentType}`;
