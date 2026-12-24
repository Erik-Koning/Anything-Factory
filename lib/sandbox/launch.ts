#!/usr/bin/env node
// What T3 Code starts as "claude" for a member of a team with the sandbox on (team.json sandbox): the real Claude
// Code, unchanged, in a container of the member's own, with the same arguments and the same conversation on its
// standard input and output. This process stays outside: it's the member's way to what it may have (broker.ts).
//
//   launch.ts <Claude Code's arguments>     as T3 Code's Agent SDK gives them
//   launch.ts --a6g-setup                   the team's worktreeSetup, in a new worktree, in a container
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { Transform, type Writable } from "node:stream";
import { loadTeam } from "../config.ts";
import { pinOf, useEngine } from "../docker.ts";
import { defaultRunDir, findHome } from "../paths.ts";
import { checkoutOf, CLAUDE } from "./box.ts";
import { conversationsOf } from "./conversations.ts";
import { builtFor } from "./image.ts";
import { startBarred, withModels } from "../routes.ts";
import { accountOf, loginFor } from "./login.ts";
import { type Opened, openBox } from "./run.ts";

function stop(why: string): never {
  console.error(`a6g: ${why}`);
  process.exit(1);
}

const SESSION = /^[\w-]{1,80}$/;
// The arguments as the container's Claude Code gets them: no MCP server (they'd be reached with the operator's
// sign-ins), and the folders it's told of that it isn't shown.
export function forInside(argv: string[]): { argv: string[]; session: string | null; empty: string[] } {
  const next: string[] = [];
  const empty: string[] = [];
  let session: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [name = "", inline] = arg.split(/=(.*)/s, 2);
    const value = inline ?? argv[i + 1];
    if (name === "--mcp-config") {
      // It takes several values, up to the next option.
      if (inline === undefined) while (argv[i + 1] !== undefined && !/^--/.test(argv[i + 1] as string)) i++;
      continue;
    }
    if (["--resume", "-r", "--session-id"].includes(name) && value && SESSION.test(value)) session = value;
    if (name === "--add-dir" && value?.startsWith("/")) empty.push(value);
    next.push(arg);
  }
  return { argv: next, session, empty };
}

// T3 Code gives a session its own tools by naming a server of its own, with a key to it, once Claude Code is up. A
// member in a container gets none: they'd act on this machine. The request still goes in, naming nothing, so Claude
// Code answers it.
export function withoutServers(line: string): string {
  if (!line.includes('"mcp_set_servers"')) return line;
  try {
    const message = JSON.parse(line) as { request?: { subtype?: string; servers?: unknown } };
    if (message.request?.subtype !== "mcp_set_servers") return line;
    return JSON.stringify({ ...message, request: { ...message.request, servers: {} } });
  } catch {
    return line;
  }
}

// Each line of what passes, through `change`. A message is a line, ended by nothing but a newline.
export function perLine(change: (line: string) => string): Transform {
  let parts: Buffer[] = [];
  return new Transform({
    transform(chunk: Buffer, _, done) {
      let from = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
        this.push(`${change(Buffer.concat([...parts, chunk.subarray(from, end)]).toString("utf8"))}\n`);
        parts = [];
        from = end + 1;
      }
      if (from < chunk.length) parts.push(chunk.subarray(from));
      done();
    },
    flush(done) {
      if (parts.length) this.push(change(Buffer.concat(parts).toString("utf8")));
      done();
    },
  });
}

async function setup(): Promise<number> {
  const home = findHome({ cwd: process.env.T3CODE_PROJECT_ROOT ?? process.cwd() }) ?? stop("this isn't a team's worktree");
  const team = loadTeam(home);
  const run = process.env.A6G_RUN ?? defaultRunDir(team.name);
  useEngine(pinOf(team.name, home));
  const built = builtFor(run);
  if (!team.sandbox || !team.worktreeSetup) return 0;
  if (!built) stop(`the members' image isn't made yet: a6g register ${team.name}`);
  const box = await openBox({
    team,
    run,
    image: built.image,
    sandbox: team.sandbox,
    checkout: checkoutOf(process.env.T3CODE_WORKTREE_PATH ?? process.cwd(), home),
    session: "setup",
    member: null,
    hosts: team.hosts,
  });
  try {
    return await exitOf(box.start(["sh", "-c", team.worktreeSetup], ["ignore", "inherit", "inherit"]));
  } finally {
    box.close();
  }
}
const exitOf = (child: ReturnType<Opened["start"]>): Promise<number> =>
  new Promise((done) => {
    child.on("error", () => done(127));
    child.on("exit", (code, signal) => done(code ?? (signal ? 1 : 0)));
  });

async function member(argv: string[]): Promise<number> {
  const role = process.env.A6G_ROLE;
  const home = process.env.A6G_HOME_DIR;
  const run = process.env.A6G_RUN;
  if (!role || !home || !run) stop("this starts a team's member, and T3 Code didn't say which");
  const team = loadTeam(home);
  const built = builtFor(run) ?? stop(`the members' image isn't made yet: a6g register ${team.name}`);
  if (argv.length === 1 && /^(--version|-v)$/.test(argv[0] ?? "")) {
    console.info(`${built.claude} (Claude Code)`);
    return 0;
  }
  if (!team.sandbox) stop(`the sandbox is off in team.json now: a6g register ${team.name} starts members without it`);
  useEngine(pinOf(team.name, home));
  const account = accountOf(process.env.CLAUDE_CONFIG_DIR) ?? stop("T3 Code runs this member on a subscription that isn't in a6g subscriptions");
  const login = loginFor(account);
  if ("problem" in login) stop(login.problem);
  const barred = startBarred(account.name, account.route, team.name, argv);
  if (barred) stop(`${barred} (a6g subscriptions models)`);
  const config = account.configDir ?? join(homedir(), ".claude");

  const given = forInside(withModels(argv, account.route?.models?.[team.name]));
  // T3 Code asks a new Claude Code what it can do, in no particular folder and keeping nothing: it needs none of the
  // team's.
  const probe = argv.includes("--no-session-persistence");
  const checkout = probe ? null : checkoutOf(process.cwd(), home);
  if (checkout) process.env.CLAUDE_PROJECT_DIR = checkout.path;
  // Its conversation: the one T3 Code names, and the first its hooks tell of, for a new one that has a name of its own.
  const talks = new Set(given.session ? [given.session] : []);
  let heard = false;
  let share = (_last?: boolean): void => {};
  const box = await openBox({
    team,
    run,
    image: built.image,
    sandbox: team.sandbox,
    checkout,
    session: given.session ?? randomBytes(8).toString("hex"),
    member: { role, env: { ...process.env } },
    hosts: [...login.hosts, ...team.hosts],
    env: login.env,
    empty: given.empty.filter(
      (folder) => !checkout || (folder !== checkout.path && !checkout.path.startsWith(`${folder}/`) && !folder.startsWith(`${checkout.path}/`))
    ),
    onHook: (input) => {
      if (!heard && input.session_id) talks.add(input.session_id);
      heard = true;
      share();
    },
  });
  try {
    if (checkout) {
      const conversations = conversationsOf(box.dirs, config, checkout.path);
      const said = (work: () => void): void => {
        try {
          work();
        } catch (error) {
          console.error(`a6g: this conversation couldn't be shared with T3 Code: ${(error as Error).message}`);
        }
      };
      if (given.session) said(() => conversations.bring(given.session as string));
      share = (last = false) => said(() => conversations.share(talks, last));
    }
    // The secret is the first line in; the shell that reads it becomes Claude Code.
    const name = login.secret?.name ?? "";
    const claude = box.start(
      ["sh", "-c", 'echo $$ > /run/a6g/claude.pid; IFS= read -r S; [ -z "$0" ] || export "$0=$S"; unset S; exec "$@"', name, CLAUDE, ...given.argv],
      ["pipe", "inherit", "inherit"]
    );
    const into = claude.stdin as Writable;
    into.write(`${login.secret?.value ?? ""}\n`);
    process.stdin.pipe(perLine(withoutServers)).pipe(into);
    // T3 Code ends a turn with a signal: Claude Code gets it, and has a moment to end by itself.
    let ending = false;
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
      process.on(signal, () => {
        if (ending) return;
        ending = true;
        box.start(["sh", "-c", "kill -TERM $(cat /run/a6g/claude.pid)"], ["ignore", "ignore", "ignore"]);
        setTimeout(() => box.close(), 4000).unref();
      });
    const code = await exitOf(claude);
    if (checkout && !checkout.shared && !ending) {
      const sent = box.inside("sync");
      if (sent.code !== 0) console.error(`a6g: ${sent.err}`);
    }
    share(true);
    return code;
  } finally {
    box.close();
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const argv = process.argv.slice(2);
  try {
    process.exit(await (argv[0] === "--a6g-setup" ? setup() : member(argv)));
  } catch (error) {
    stop((error as Error).message);
  }
}
