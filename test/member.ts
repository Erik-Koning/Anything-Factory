// A member in a container, without one: the real broker (lib/sandbox/broker.ts) over a channel held here, asked as a
// program the member wrote would ask it. What inside.mjs would send is only what a well-behaved one does.
import { baseTeam, git, makeRepo, ROOT, tmp, write } from "./helpers.ts";
import http2 from "node:http2";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Duplex, PassThrough } from "node:stream";
import { loadTeam, type RawTeam } from "../lib/config.ts";
import { type BoxDirs, boxDirs, boxId, type Checkout, checkoutOf, makeDirs } from "../lib/sandbox/box.ts";
import { type Box, serve } from "../lib/sandbox/broker.ts";
import type { Ways } from "../lib/sandbox/egress.ts";
import { headOf, makeGit, noteHead, own, writeReceiveHook } from "../lib/sandbox/git.ts";
import type { HookInput } from "../lib/session.ts";

export interface Answer {
  status: number;
  code: number | undefined;
  said: string;
  out: string;
}
export interface Member {
  home: string;
  // Its worktree, which it writes as it likes.
  wt: string;
  run: string;
  checkout: Checkout;
  dirs: BoxDirs;
  box: Box;
  ask(question: unknown, path?: string): Promise<Answer>;
  a6g(...argv: string[]): Promise<Answer>;
  // A stream to the broker, for what isn't one question and one answer.
  open(path: string): http2.ClientHttp2Stream;
  end(): void;
}
let n = 0;
// `role`: null for a container of the factory's own (a gate's), which is nobody.
export async function member(
  raw: RawTeam = {},
  files: Record<string, unknown> = {},
  {
    role = "builder",
    before,
    hosts = [],
    ports = [],
    onHook,
    ways,
  }: {
    role?: string | null;
    before?: (home: string) => void;
    hosts?: string[];
    ports?: number[];
    onHook?: (input: HookInput) => void;
    ways?: Ways;
  } = {}
): Promise<Member> {
  const name = `boxed-${process.pid}-${++n}`;
  const home = makeRepo(baseTeam({ name, board: "tasks", sandbox: true, ...raw }), files);
  before?.(home);
  const wt = join(tmp("a6g-wts-"), "wt-1");
  git(home, "worktree", "add", "-q", "-b", "t3code/m1", wt, "a6g/next");
  const run = join(process.env.A6G_HOME as string, "runs", name);
  mkdirSync(run, { recursive: true });
  write(process.env.A6G_HOME as string, { [`teams/${name}.json`]: { team: name, title: `The team ${name}`, home, run, version: "0.0.0" } });
  const team = loadTeam(home);
  const checkout = checkoutOf(wt, home);
  const id = boxId(checkout, "");
  const dirs = boxDirs(name, id);
  makeDirs(dirs, checkout);
  makeGit(checkout, dirs, team.branch);
  own(dirs, ["t3code/m1"]);
  noteHead(dirs, headOf(checkout));
  const env = { ...process.env, A6G_TEAM: name, A6G_ROLE: role ?? "", A6G_HOME_DIR: home, A6G_RUN: run, A6G_VERSION: "0.0.0-test" };
  const hooks = writeReceiveHook(join(dirs.dir, "..", "hooks"), join(ROOT, "lib", "sandbox", "refs.ts"));
  const box: Box = { name: `a6g-${name}-nobox`, id, team, run, checkout, dirs, hosts, ports, member: role === null ? null : { role, env }, hooks };
  const [there, here] = [new PassThrough(), new PassThrough()];
  const pair = (readable: PassThrough, writable: PassThrough): Duplex => Duplex.from({ readable, writable } as unknown as NodeJS.ReadableStream);
  const server = serve(pair(there, here), box, { ready: () => {}, ...(onHook ? { onHook } : {}), ...(ways ? { ways } : {}) });
  const channel = pair(here, there);
  const session = http2.connect("http://a6g", { createConnection: () => channel });
  session.on("error", () => {});
  const open = (path: string): http2.ClientHttp2Stream => {
    const stream = session.request({ ":method": "POST", ":path": path }, { endStream: false });
    stream.on("error", () => {});
    return stream;
  };
  const ask = (question: unknown, path = "/local"): Promise<Answer> =>
    new Promise((done) => {
      const stream = open(path);
      let text = "";
      let status = 0;
      stream.on("response", (headers) => (status = Number(headers[":status"])));
      stream.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      stream.on("close", () => {
        const answer: Answer = { status, code: undefined, said: "", out: "" };
        for (const line of text.split("\n").filter(Boolean))
          try {
            const part = JSON.parse(line) as { o?: string; e?: string; code?: number; said?: string };
            if (part.o ?? part.e) answer.out += Buffer.from((part.o ?? part.e) as string, "base64").toString("utf8");
            else Object.assign(answer, { code: part.code, said: part.said ?? "" });
          } catch {
            answer.out += line;
          }
        done(answer);
      });
      stream.end(`${JSON.stringify(question)}\n`);
    });
  return {
    home,
    wt,
    run,
    checkout,
    dirs,
    box,
    ask,
    open,
    a6g: (...argv) => ask({ op: "a6g", argv, cwd: wt, files: {} }),
    end: () => {
      session.destroy();
      channel.destroy();
      server.close();
      there.destroy();
      here.destroy();
    },
  };
}

// A program that writes down that it ran, for a place where nothing of a member's may run.
export const telltale = (log: string, what: string): string => `#!/bin/sh\necho "${what} ran in $PWD" >> '${log}'\n`;

// Containers for a team with the sandbox on, by a stand-in for docker (test/fake-box.mjs) that's first on PATH from
// here on. What was asked of it, a call each.
export interface Boxes {
  asked(): string[][];
  // The members' image, as a6g register writes down that it made it.
  made(run: string): void;
  // Has every container made from now on ask this of the machine as it starts; what it was answered.
  asks(questions: { path: string; question: unknown }[]): void;
  answers(): { question: unknown; status: number; said: string }[];
  // What the Claude Code of each leaves among its conversations, by their names.
  talks(said: Record<string, string>): void;
}
export function fakeBoxes(): Boxes {
  const dir = tmp("a6g-boxes-");
  const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;
  writeFileSync(join(dir, "docker"), `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(join(ROOT, "test", "fake-box.mjs"))} ${quoted(dir)} "$@"\n`, {
    mode: 0o755,
  });
  process.env.PATH = `${dir}:${process.env.PATH ?? ""}`;
  const lines = <T>(name: string): T[] =>
    existsSync(join(dir, name))
      ? readFileSync(join(dir, name), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as T)
      : [];
  return {
    asked: () => lines<string[]>("asked"),
    asks: (questions) => {
      write(dir, { "asks.json": JSON.stringify(questions), answers: "" });
    },
    answers: () => lines("answers"),
    talks: (said) => {
      write(dir, { "talks.json": JSON.stringify(said) });
    },
    made: (run) => write(run, { "sandbox.json": { image: "a6g/members:test", claude: "2.0.0", playwright: null } }),
  };
}
