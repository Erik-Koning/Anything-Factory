// This machine's end of a member's container: one process per member (launch.ts), which T3 Code started as that member.
// Who is asking is never in what's asked: it's the member this process was started for, by the environment T3 Code
// gave it, and nothing reaches it but the channel into that one container. So there's no token to steal and no port
// to find.
//
// What a container may ask: a connection out (egress.ts), a listed port of this machine, a factory command its role
// may run, one of the plugin's hooks, and to send its commits (git.ts). Every string in it is a member's.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { loadTeam, type Team } from "../config.ts";
import { check, Refusal } from "../guard.ts";
import { packNames } from "../handoffs.ts";
import { FACTORY_ROOT } from "../paths.ts";
import type { HookInput } from "../session.ts";
import { list, parseArgs, quietly } from "../util.ts";
import { askingFor } from "./asking.ts";
import { type BoxDirs, type Checkout, NODE, withinCheckout } from "./box.ts";
import { join as joinHost, NotAllowed, openHost, type Ways } from "./egress.ts";
import { follow, type Head, headOf, noteHead, own, ownedBy, pushRules, receiveArgs, refsNow } from "./git.ts";

export interface Box {
  // The container, and the member's id (box.ts boxId).
  name: string;
  id: string;
  team: Team;
  run: string;
  checkout: Checkout | null;
  dirs: BoxDirs;
  // Where it may connect: the team's hosts and the model's own, and ports of this machine.
  hosts: string[];
  ports: number[];
  // The member it is, as T3 Code said (A6G_TEAM, A6G_ROLE, …); null for a command of the factory's (a gate, a
  // worktree's setup), which has nobody to run commands as.
  member: { role: string; env: NodeJS.ProcessEnv } | null;
  // The folder with git's hook for its pushes (git.ts writeReceiveHook).
  hooks: string;
}

// The factory commands a member in a container may ask for, on top of what its role may (the guard, and each command
// itself). The rest are the operator's, or the planner's, who isn't in one.
const HERE = new Set([
  ...["task", "verdict", "progress", "decision", "council", "principle", "direction", "request", "cycle"],
  ...["prompt", "status", "handoffs", "harness", "gate", "lock", "finish", "metrics"],
]);
// Commands that run a member's code in a browser or against the team's app: in its container, holding the app.
const INSIDE_HOLDING: Record<string, string[]> = { pages: ["shots"], e2e: ["try"] };
const HERE_ONLY: Record<string, string[]> = {
  pages: ["status", "done"],
  e2e: ["status", "done"],
  env: ["status", "use"],
  ready: ["status", "--json", "--level"],
  walk: ["start", "look", "data", "record", "status"],
  // What a team prepares, never what puts it live or takes it back (Article 7).
  release: ["status", "show", "prepare", "ready", "drop", "fault"],
};
// The positionals with which a command names a team, or a folder to read one from. Here that's the member's own team by
// its name and nothing else: another's is none of its business, and a folder would be one it made, with a team.json,
// links and git settings of its own, read and run as the operator. The commands hold to it too (lib/paths.ts).
const HANDOFFS = ["show", "check", "graph", "history", "try"];
const NAMES_A_TEAM: Record<string, (positional: string[]) => (string | undefined)[]> = {
  status: (words) => words,
  prompt: (words) => words.slice(0, 1),
  ready: (words) => words,
  walk: ([verb, ...words]) => (verb === "status" ? words : []),
  handoffs: (words) => {
    const [verb, ...rest] = HANDOFFS.includes(words[0] ?? "") ? words : ["show", ...words];
    // A map to try is one of the factory's packs, never a file.
    return verb === "try" ? (packNames().includes(rest.at(-1) ?? "") ? rest.slice(0, -1) : rest) : rest;
  },
};
function namesAnother(own: string[], team: string): string | null {
  const [command = "", ...rest] = own;
  const { positional, options } = parseArgs(rest, { booleans: ["json"], repeat: ["team"] });
  const named = [...(NAMES_A_TEAM[command]?.(positional) ?? []), ...list(options["team"])];
  const other = named.find((name) => name !== undefined && name !== team);
  return other === undefined ? null : `a6g ${command}: a member asks about its own team, not ${other}`;
}
// Options that make a command write where it's told: nothing here writes to a path a member names.
const WRITES = /^--out(=|$)/;
export const FILE_OPTIONS = ["--body-file", "--file", "--report-file", "--notes-file", "--test-file", "--steps", "--walk"];

const APP_WAIT = "8";
export type Plan = { argv: string[] } | { refused: string };
// What to run on this machine for `a6g <argv>`, or why nothing. `files`: where each file option's content is now.
export function planFor(argv: string[], files: Record<string, string>, team = ""): Plan {
  const [command = "", verb = "status"] = argv;
  const split = argv.indexOf("--");
  const own = split === -1 ? argv : argv.slice(0, split);
  if (INSIDE_HOLDING[command]?.includes(verb))
    return { argv: ["lock", "app", "--wait-min", APP_WAIT, "--", "env", "A6G_APP_LOCK=held", NODE, join(FACTORY_ROOT, "bin", "a6g.ts"), ...argv] };
  const bare = command === "release" && own.length === 2 && verb === "--json";
  if (!HERE.has(command) && !HERE_ONLY[command]?.includes(verb) && !bare)
    return { refused: `a6g ${[command, HERE_ONLY[command] || INSIDE_HOLDING[command] ? verb : ""].join(" ").trim()} isn't for a member in a container` };
  const another = namesAnother(own, team);
  if (another) return { refused: another };
  if (own.some((arg) => WRITES.test(arg))) return { refused: "--out isn't for a member in a container: leave it out, and it's printed" };
  const next: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const [name = "", inline] = arg.split(/=(.*)/s, 2);
    if (i >= own.length || !FILE_OPTIONS.includes(name)) {
      next.push(arg);
      continue;
    }
    const at = files[name];
    if (!at) return { refused: `${name}: the file didn't come with the command` };
    next.push(name, at);
    if (inline === undefined) i++;
  }
  return { argv: next };
}

const shell = (text: string): string => (/^[\w./:=@,+-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
// What the guard says of the command, asked as if the member had run it here: its role's rules hold whichever way it
// asks. The guard hook has asked already when it came from Claude Code's Bash tool; a script in the container hasn't.
function guarded(box: Box, argv: string[], cwd: string): string | null {
  try {
    check({ tool_name: "Bash", tool_input: { command: ["a6g", ...argv].map(shell).join(" ") }, cwd, agent_type: `a6g:${box.member?.role ?? ""}` });
    return null;
  } catch (error) {
    return error instanceof Refusal ? `refused by the guard: ${error.message}` : `the guard failed (${(error as Error).message}), so it doesn't run`;
  }
}

const HOOKS = ["guard", "heartbeat", "stop", "context"];
// A hook's input as the real hook gets it. What a hook uses to name a file, or to say where the member works, is
// this process's to say, not the container's.
export function hookInput(name: string, input: HookInput, checkout: Checkout | null): HookInput | string {
  if (!HOOKS.includes(name)) return "not one of the factory's hooks";
  if (typeof input !== "object" || input === null) return "not a hook's input";
  if (!/^[\w-]{1,80}$/.test(input.session_id ?? "")) return "no session named";
  const { transcript_path: _, ...rest } = input;
  if (name === "guard" || !checkout) return rest;
  return { ...rest, cwd: (typeof input.cwd === "string" && withinCheckout(input.cwd, checkout)) || checkout.path };
}

// What one container's questions may take of this machine: one question's first line (a command's files are in it), all
// it has under way together, how long one may take to be asked, how much runs for it at once, and how long a command has
// to end once its member's side is gone.
export const LIMITS = { line: 48 << 20, held: 64 << 20, waitMs: 60_000, commands: 16, hooks: 16, endMs: 20_000 };
// A stream's first line, with the rest of it left to read. `held` is what the container has under way, this one with it
// until its stream closes.
function firstLine(stream: Duplex, held: { bytes: number }, most: number): Promise<Record<string, unknown>> {
  return new Promise((done, failed) => {
    let parts: Buffer[] = [];
    let size = 0;
    const settled = (): void => {
      clearTimeout(timer);
      stream.off("data", read).off("end", over).pause();
      parts = [];
    };
    const fail = (why: string): void => {
      settled();
      failed(new Error(why));
    };
    const over = (): void => fail("nothing asked");
    const read = (chunk: Buffer): void => {
      const end = chunk.indexOf(10);
      const line = end === -1 ? chunk : chunk.subarray(0, end);
      size += line.length;
      held.bytes += line.length;
      parts.push(line);
      if (size > most) return fail("too long");
      if (held.bytes > LIMITS.held) return fail("too much asked at once");
      if (end === -1) return;
      const text = Buffer.concat(parts).toString("utf8");
      settled();
      if (end + 1 < chunk.length) stream.unshift(chunk.subarray(end + 1));
      try {
        done(JSON.parse(text) as Record<string, unknown>);
      } catch {
        failed(new Error("not a question"));
      }
    };
    const timer = setTimeout(() => fail("nothing asked in time"), LIMITS.waitMs);
    stream.on("data", read).on("end", over);
    stream.once("close", () => {
      clearTimeout(timer);
      held.bytes -= size;
      parts = [];
    });
  });
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string" && !item.includes("\0"));

// `ways`: how a host is looked up and reached, for a test.
export function serve(
  channel: Duplex,
  box: Box,
  { ready, onHook, ways }: { ready: () => void; onHook?: (input: HookInput) => void; ways?: Ways }
): http2.Http2Server {
  // Everyone's branches, when they aren't what this container was told last.
  let told = "";
  const news = (): { refs?: string } => {
    if (!box.checkout) return {};
    const refs = refsNow(box.checkout);
    if (refs === told) return {};
    told = refs;
    return { refs };
  };
  const held = { bytes: 0 };
  let commands = 0;
  // Hooks wait for one another past a number: one that's refused would refuse the member's own next step.
  let hooks = 0;
  const waiting: (() => void)[] = [];
  const hookTurn = async (): Promise<() => void> => {
    if (hooks >= LIMITS.hooks) await new Promise<void>((go) => waiting.push(go));
    else hooks++;
    return () => {
      const next = waiting.shift();
      if (next) next();
      else hooks--;
    };
  };
  // One thing at a time that moves the worktree's git.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => T | Promise<T>): Promise<T> => {
    const mine = turn.then(work, work);
    turn = mine.catch(() => {});
    return mine;
  };

  // Runs a command of the factory's here as the member, telling the container what it prints as it comes.
  const run = (stream: Duplex, args: string[], env: Record<string, string>, cwd: string, input?: string): Promise<number> =>
    new Promise((done) => {
      const child = spawn(process.execPath, args, {
        cwd,
        // It works in the member's worktree, so its git runs nothing it finds there.
        env: quietly({ ...box.member?.env, A6G_HANDED_OVER: "1", A6G_BOX: box.name, ...env }),
        stdio: ["pipe", "pipe", "pipe"],
      });
      const say = (key: string) => (chunk: Buffer) => stream.writable && stream.write(`${JSON.stringify({ [key]: chunk.toString("base64") })}\n`);
      child.stdout.on("data", say("o"));
      child.stderr.on("data", say("e"));
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
      // The member's side went (its command was stopped): so does this one.
      let hard: NodeJS.Timeout | undefined;
      const gone = (): void => {
        child.kill("SIGTERM");
        hard = setTimeout(() => child.kill("SIGKILL"), LIMITS.endMs);
      };
      stream.once("close", gone);
      if (stream.destroyed) gone();
      child.on("error", () => done(127));
      child.on("close", (code, signal) => {
        clearTimeout(hard);
        stream.off("close", gone);
        done(code ?? (signal ? 1 : 0));
      });
    });
  const answer = (stream: Duplex, said: { code: number; said?: string; follow?: Head; refs?: string }): void =>
    void stream.end(`${JSON.stringify(said)}\n`);
  // Where the worktree is after a command run here, when that moved it (a claim that brings a branch over).
  const movedBy = (before: Head | null): { follow?: Head } => {
    if (!box.checkout || !before || box.checkout.shared) return {};
    const now = headOf(box.checkout);
    if (now.sha === before.sha && now.ref === before.ref) return {};
    noteHead(box.dirs, now);
    const name = now.ref?.replace(/^refs\/heads\//, "");
    const kept = [box.team.branch, box.team.base, ...box.team.protectedBranches];
    if (name && !kept.includes(name)) own(box.dirs, [...ownedBy(box.dirs), name]);
    return { follow: now };
  };

  const asked: Record<string, (stream: Duplex, question: Record<string, unknown>) => Promise<void>> = {
    a6g: async (stream, { argv, cwd, files }) => {
      const at = typeof cwd === "string" ? cwd : "/";
      if (!box.member || !box.checkout || !strings(argv) || !argv.length)
        return answer(stream, { code: 2, said: "there's no factory command to run here" });
      const refused = guarded(box, argv, at);
      if (refused) return answer(stream, { code: 2, said: refused });
      if (commands >= LIMITS.commands)
        return answer(stream, { code: 2, said: `${commands} factory commands of yours are running already: wait for one to end` });
      const folder = mkdtempSync(join(box.dirs.dir, "in-"));
      commands++;
      try {
        const brought: Record<string, string> = {};
        for (const [name, text] of Object.entries((files ?? {}) as Record<string, unknown>))
          if (FILE_OPTIONS.includes(name) && typeof text === "string") {
            brought[name] = join(folder, name.replace(/^--/, ""));
            writeFileSync(brought[name], Buffer.from(text, "base64"));
          }
        const plan = planFor(argv, brought, box.team.name);
        if ("refused" in plan) return answer(stream, { code: 2, said: plan.refused });
        const before = box.checkout.shared ? null : headOf(box.checkout);
        const env = { A6G_BOX_CWD: at, ...(plan.argv[0] === "verdict" ? askingFor(box.team, box.name, box.member.role) : {}) };
        const code = await run(stream, [join(FACTORY_ROOT, "bin", "a6g.ts"), ...plan.argv], env, box.checkout.path);
        answer(stream, { code, ...(await inTurn(() => ({ ...movedBy(before), ...news() }))) });
      } finally {
        commands--;
        rmSync(folder, { recursive: true, force: true });
      }
    },
    hook: async (stream, { name, input }) => {
      if (!box.member) return answer(stream, { code: 0 });
      const hook = String(name);
      const given = hookInput(hook, input as HookInput, box.checkout);
      if (typeof given === "string") return answer(stream, { code: 2, said: `the factory's hook: ${given}` });
      const dir = box.checkout?.path;
      const over = await hookTurn();
      if (stream.destroyed) return over();
      onHook?.(given);
      const code = await run(
        stream,
        [join(FACTORY_ROOT, "plugin", "hooks", `${hook}.ts`)],
        { CLAUDE_PLUGIN_ROOT: join(FACTORY_ROOT, "plugin"), ...(dir ? { CLAUDE_PROJECT_DIR: dir } : {}) },
        dir ?? box.dirs.dir,
        JSON.stringify(given)
      ).finally(over);
      // A member in the team's checkout starts each turn on what's merged now.
      const fresh = hook === "context" && box.checkout?.shared ? { follow: headOf(box.checkout) } : {};
      // Everyone's branches, as they are before a command that may read them.
      answer(stream, { code, ...fresh, ...(hook === "context" || given.tool_name === "Bash" ? news() : {}) });
    },
    receive: async (stream) => {
      const { checkout, member } = box;
      if (!checkout || !member || checkout.shared) return void stream.destroy();
      const rules = pushRules(loadTeam(box.team.home), member.role, box.id, checkout, box.dirs, box.run);
      await new Promise<void>((done) => {
        const child = spawn("git", receiveArgs(checkout, box.hooks), {
          cwd: box.dirs.dir,
          env: { ...member.env, A6G_PUSH: JSON.stringify(rules) },
          stdio: ["pipe", "pipe", "ignore"],
        });
        child.stdin.on("error", () => {});
        stream.pipe(child.stdin);
        child.stdout.pipe(stream);
        stream.once("close", () => child.kill("SIGTERM"));
        child.on("error", () => stream.destroy());
        child.on("close", () => done());
      });
    },
    head: async (stream, { ref, sha, names }) => {
      const { checkout } = box;
      if (!checkout || checkout.shared || !box.member) return answer(stream, { code: 0 });
      try {
        await inTurn(() => {
          follow(checkout, box.dirs, { ref: typeof ref === "string" ? ref : null, sha: String(sha) }, strings(names) ? names : null);
          noteHead(box.dirs, headOf(checkout));
        });
        answer(stream, { code: 0 });
      } catch (error) {
        answer(stream, { code: 1, said: (error as Error).message.split("\n")[0] ?? "" });
      }
    },
  };

  const reached = async (
    stream: http2.ServerHttp2Stream,
    open: (question: Record<string, unknown>) => Promise<[Socket, string | null]>
  ): Promise<void> => {
    try {
      const [socket, tls] = await open(await firstLine(stream, held, 4096));
      if (stream.destroyed) return void socket.destroy();
      stream.respond({ ":status": 200 });
      joinHost(stream, socket, tls);
    } catch (error) {
      if (stream.destroyed) return;
      stream.resume();
      stream.respond({ ":status": error instanceof NotAllowed ? 403 : 502 });
      stream.end((error as Error).message);
    }
  };

  const server = http2.createServer({ settings: { initialWindowSize: 1 << 20, maxConcurrentStreams: 1000 } });
  server.on("sessionError", () => {});
  server.on("stream", (opened, headers) => {
    const stream = opened as http2.ServerHttp2Stream;
    stream.on("error", () => {});
    const path = headers[":path"];
    if (path === "/ready") {
      stream.respond({ ":status": 200 }, { endStream: true });
      ready();
    } else if (path === "/connect")
      void reached(stream, async ({ host, port }) => {
        const [name, on] = [String(host), Number(port)];
        return [await openHost(name, on, box.hosts, ways), name];
      });
    else if (path === "/port")
      void reached(stream, async ({ port }) => {
        if (!box.ports.includes(Number(port)))
          throw new NotAllowed(`port ${String(port)} isn't one this team's members may reach (team.json sandbox.ports)`);
        const socket = connect({ host: "localhost", port: Number(port) });
        await new Promise((done, failed) => socket.once("connect", done).once("error", failed));
        return [socket, null];
      });
    else if (path === "/local") {
      stream.respond({ ":status": 200 });
      firstLine(stream, held, LIMITS.line)
        .then((question) => {
          const op = String(question["op"]);
          const handler = Object.hasOwn(asked, op) ? asked[op] : undefined;
          return handler ? handler(stream, question) : answer(stream, { code: 2, said: "not something to ask" });
        })
        .catch((error: Error) => {
          // Whatever more it sends isn't kept.
          stream.resume();
          if (stream.writable) answer(stream, { code: 2, said: error.message.split("\n")[0] ?? "" });
        });
    } else stream.close();
  });
  server.emit("connection", channel);
  return server;
}
