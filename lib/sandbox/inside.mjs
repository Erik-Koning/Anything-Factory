// What runs inside a member's container, beside Claude Code. Plain JavaScript and Node alone: it's mounted there
// read-only, and nothing else of the factory's has to load. Nothing here is trusted: a member can call it, copy it or
// replace what it says. What may be done is decided on the other end (broker.ts).
//
//   relay <port>…          holds the channel to this machine: a proxy for the hosts the team lists, the listed ports of
//                          this machine, and a socket for the commands below. The container ends when it does.
//   a6g <arguments>        a factory command, run on this machine (or here, where it runs the member's code)
//   hook <name>            one of the plugin's hooks, run on this machine
//   sync                   sends the member's commits
//   settle                 puts this git folder where this machine says, on standard input: the branches there are, and
//                          where the worktree is
//   receive-pack <dir>     git push's other end
//   run <dir> -- <command> a command of the factory's that belongs in here; it ends when its caller goes
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statfsSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import { join, resolve } from "node:path";
import { Duplex } from "node:stream";

const SOCKET = "/run/a6g/a6g.sock";
const SYNCED = "/run/a6g/synced";
const PROXY_PORT = 3128;
const [mode, ...args] = process.argv.slice(2);
const shared = process.env.A6G_BOX_SHARED === "1";

// --- The channel ---------------------------------------------------------------------------------------------------

// What a member needs free on the engine's disk to start. Every container of the engine shares it, the team's database
// among them, and a full one stops them all.
const ROOM = 1 << 30;
function relay(ports) {
  const { bavail, bsize } = statfsSync("/tmp");
  if (bavail * bsize < ROOM) {
    console.error(
      `the Docker engine's disk is nearly full (${Math.floor((bavail * bsize) / (1 << 20))} MB free): make room on it first (docker system df)`
    );
    process.kill(1, "SIGTERM");
    process.exit(1);
  }
  const session = http2.connect("http://a6g", {
    createConnection: () => Duplex.from({ readable: process.stdin, writable: process.stdout }),
    settings: { initialWindowSize: 1 << 20 },
  });
  // With nothing on the other end, nothing may go on in here: PID 1's child ends, and the container with it.
  const over = () => {
    try {
      process.kill(1, "SIGTERM");
    } catch {}
    process.exit(0);
  };
  session.on("close", over).on("error", over);
  process.stdin.on("close", over);
  const open = (path, first) => {
    const stream = session.request({ ":method": "POST", ":path": path }, { endStream: false });
    stream.on("error", () => {});
    if (first) stream.write(`${JSON.stringify(first)}\n`);
    return stream;
  };
  // Resolves once the other end has let it through; else says why.
  const through = (path, first) =>
    new Promise((done, refused) => {
      const stream = open(path, first);
      stream.once("response", (headers) => {
        if (headers[":status"] === 200) return done(stream);
        let why = "";
        stream.setEncoding("utf8").on("data", (text) => (why += text));
        // Its side is done; ours ends with it.
        stream.on("end", () => {
          stream.end();
          refused(new Error(why || "refused"));
        });
      });
      stream.once("close", () => refused(new Error("the channel closed")));
    });
  const joined = (socket, stream) => {
    const end = () => {
      socket.destroy();
      stream.destroy();
    };
    socket.on("error", end).on("close", end);
    stream.on("error", end).on("close", () => socket.end());
    socket.pipe(stream);
    stream.pipe(socket);
  };
  const hostPort = (text, usual) => {
    const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(text ?? "");
    return { host: match?.[1] ?? "", port: Number(match?.[2] ?? usual) };
  };

  // Plain HTTP names its host again in each request, and one server answers for many: only a tunnel to HTTPS is let out.
  const proxy = http.createServer((_, response) => {
    response.writeHead(403, { "content-type": "text/plain" }).end("a6g: refused: only HTTPS is open to a member (https://, port 443)\n");
  });
  proxy.on("connect", (request, socket, head) => {
    socket.on("error", () => {});
    through("/connect", hostPort(request.url, 443)).then(
      (stream) => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) stream.write(head);
        joined(socket, stream);
      },
      (error) => socket.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${error.message}\n`)
    );
  });
  proxy.on("clientError", (_, socket) => socket.destroy());

  const servers = [
    [proxy, { port: PROXY_PORT, host: "127.0.0.1" }],
    [net.createServer({ allowHalfOpen: true }, (socket) => joined(socket, open("/local"))), { path: SOCKET }],
    ...ports.map((port) => [
      net.createServer((socket) => {
        socket.on("error", () => {});
        through("/port", { port }).then(
          (stream) => joined(socket, stream),
          () => socket.destroy()
        );
      }),
      { port, host: "127.0.0.1" },
    ]),
  ];
  Promise.all(
    servers.map(
      ([server, where]) =>
        new Promise((done, failed) => {
          server.once("error", failed);
          server.listen(where, done);
        })
    )
  ).then(
    () => open("/ready").end(),
    (error) => {
      console.error(`a6g: ${error.message}`);
      over();
    }
  );
}

// --- Asking this machine ---------------------------------------------------------------------------------------------

// One question and its answer: what it prints as it comes, and the last line with how it went.
function ask(question) {
  return new Promise((done) => {
    const socket = net.connect(SOCKET);
    let answered = null;
    let text = "";
    socket.on("connect", () => socket.end(`${JSON.stringify(question)}\n`));
    socket.setEncoding("utf8").on("data", (chunk) => {
      const lines = (text + chunk).split("\n");
      text = lines.pop();
      for (const line of lines) {
        const said = JSON.parse(line);
        if (said.o) process.stdout.write(Buffer.from(said.o, "base64"));
        else if (said.e) process.stderr.write(Buffer.from(said.e, "base64"));
        else answered = said;
      }
    });
    const over = (error) => done(answered ?? { code: 2, said: `the factory didn't answer${error ? `: ${error.message}` : ""}` });
    socket.on("error", over).on("close", () => over());
  });
}

// --- Git ---------------------------------------------------------------------------------------------------------------

const git = (...words) => spawnSync("git", words, { cwd: process.env.A6G_BOX_ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
const gitOut = (...words) => {
  const result = git(...words);
  return result.status === 0 ? result.stdout.trim() : null;
};
const common = () => gitOut("rev-parse", "--path-format=absolute", "--git-common-dir");
function loose(dir, under = "") {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? loose(join(dir, entry.name), `${under}${entry.name}/`) : entry.name.endsWith(".lock") ? [] : [`${under}${entry.name}`]
  );
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The member's commits, once each: its branches and where it is. What was refused, in git's words, or null.
async function sync() {
  if (shared || !process.env.A6G_BOX_ROOT) return null;
  const lock = "/run/a6g/sync.lock";
  for (let i = 0; ; i++)
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (i > 600) return "another command here is still sending its commits";
      pause(100);
    }
  try {
    const sha = gitOut("rev-parse", "--quiet", "--verify", "HEAD^{commit}");
    const dir = common();
    if (!sha || !dir) return null;
    const ref = gitOut("symbolic-ref", "--quiet", "HEAD");
    const branches = loose(join(dir, "refs/heads")).sort();
    const now = JSON.stringify([sha, ref, branches.map((name) => [name, gitOut("rev-parse", `refs/heads/${name}`)])]);
    if (existsSync(SYNCED) && readFileSync(SYNCED, "utf8") === now) return null;
    const pushed = git(
      ...["push", "--quiet", "--no-verify", `--receive-pack=${process.execPath} ${process.argv[1]} receive-pack`, dir],
      ...[`+HEAD:refs/a6g/boxes/${process.env.A6G_BOX_ID}`, ...branches.map((name) => `+refs/heads/${name}:refs/heads/${name}`)]
    );
    writeFileSync(SYNCED, now);
    const names = (gitOut("for-each-ref", "--format=%(refname)", "refs/heads") ?? "").split("\n").map((name) => name.replace("refs/heads/", ""));
    const moved = await ask({ op: "head", ref, sha, names });
    const said = pushed.stderr
      .split("\n")
      .filter((line) => /^remote: a6g: /.test(line))
      .map((line) => line.replace(/^remote: a6g: /, "").trim());
    if (pushed.status !== 0) return `your commits didn't all reach the team: ${said.join("; ") || pushed.stderr.trim().split("\n").slice(-3).join(" ")}`;
    return moved.code ? `your commits didn't reach the team: ${moved.said}` : null;
  } finally {
    rmdirSync(lock);
  }
}

// This git folder, where this machine says the worktree is; for a member with a copy of the team's checkout, its files too.
function follow({ ref, sha }) {
  if (ref) {
    git("symbolic-ref", "HEAD", ref);
    if (gitOut("rev-parse", "--quiet", "--verify", ref) !== sha) git("update-ref", ref, sha);
  } else git("update-ref", "--no-deref", "HEAD", sha);
  const reset = git("reset", "--quiet", shared ? "--hard" : "--mixed");
  if (reset.status !== 0) console.error(`a6g: ${reset.stderr.trim()}`);
  return reset.status ?? 1;
}

function settle({ refs, follow: to }) {
  if (refs !== undefined) {
    const file = join(common(), "packed-refs");
    writeFileSync(`${file}.${process.pid}`, refs);
    renameSync(`${file}.${process.pid}`, file);
  }
  return to ? follow(to) : 0;
}

// --- The commands ------------------------------------------------------------------------------------------------------

// Options that name a file of the member's: it goes with the command, since this machine opens no path a member names.
const FILES = ["--body-file", "--file", "--report-file", "--notes-file", "--test-file", "--steps", "--walk"];
function shipped(argv) {
  const files = {};
  const end = argv.indexOf("--");
  for (const [i, arg] of argv.entries()) {
    if (end !== -1 && i > end) break;
    const [name, inline] = arg.split(/=(.*)/s, 2);
    if (!FILES.includes(name)) continue;
    const path = inline ?? argv[i + 1];
    if (path === undefined) continue;
    if (path !== "-" && statSync(path).size > 4 << 20) throw new Error(`${path} is over 4 MB`);
    files[name] = readFileSync(path === "-" ? 0 : path, "base64");
  }
  return files;
}

// The address a try of the suite is for goes with the command too: the variable itself stays in here.
function addressed(argv) {
  const base = process.env.PLAYWRIGHT_BASE_URL;
  const named = argv.some((arg) => arg === "--base" || arg.startsWith("--base="));
  return base && !named && argv[0] === "e2e" && argv[1] === "try" ? ["e2e", "try", `--base=${base}`, ...argv.slice(2)] : argv;
}

async function command(given) {
  const argv = addressed(given);
  const refused = await sync();
  if (refused) console.error(`a6g: ${refused}`);
  // What only reads this checkout is read here.
  if (argv[0] === "blast")
    return spawnSync(process.execPath, [join(process.env.A6G_BOX_FACTORY, "bin/a6g.ts"), ...argv], { stdio: "inherit" }).status ?? 1;
  let files;
  try {
    files = shipped(argv);
  } catch (error) {
    console.error(`a6g ${argv[0] ?? ""}: ${error.message}`);
    return 2;
  }
  const root = argv[0] === "gate" ? spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout?.trim() : "";
  const answer = await ask({ op: "a6g", argv, cwd: root || process.cwd(), files });
  if (answer.said) console.error(`a6g: ${answer.said}`);
  settle(answer);
  return answer.code;
}

async function hook(name) {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    console.error("the factory's hook couldn't read this call, so it doesn't run");
    return 2;
  }
  // After a command and before the member stops, what it committed is sent.
  const refused = name === "heartbeat" || name === "stop" ? await sync() : null;
  const answer = await ask({ op: "hook", name, input });
  if (answer.said) console.error(answer.said);
  settle(answer);
  if (refused && answer.code === 0) {
    console.error(refused);
    return 2;
  }
  return answer.code;
}

function receivePack() {
  const socket = net.connect({ path: SOCKET, allowHalfOpen: true });
  socket.write(`${JSON.stringify({ op: "receive" })}\n`);
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  return new Promise((done) => {
    socket.on("error", () => done(1));
    socket.on("end", () => done(0));
  });
}

function runHere(dir, words) {
  return new Promise((done) => {
    const child = spawn(words[0], words.slice(1), { cwd: dir, stdio: ["ignore", "inherit", "inherit"], detached: true });
    const end = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    // Its caller holds standard input open for as long as it's there.
    process.stdin.resume().on("end", () => {
      end("SIGTERM");
      setTimeout(() => end("SIGKILL"), 8000).unref();
    });
    child.on("error", (error) => {
      console.error(`a6g: ${error.message}`);
      done(127);
    });
    child.on("exit", (code, signal) => done(code ?? (signal ? 143 : 0)));
  });
}

const out = (code) => {
  process.exitCode = code;
  // Whatever still holds the loop open (standard input) isn't waited for once what was said is written.
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
};
if (mode === "relay") relay(args.map(Number));
else if (mode === "a6g") out(await command(args));
else if (mode === "hook") out(await hook(args[0]));
else if (mode === "sync") {
  const refused = await sync();
  if (refused) console.error(refused);
  out(refused ? 1 : 0);
} else if (mode === "settle") out(settle(JSON.parse(readFileSync(0, "utf8"))));
else if (mode === "receive-pack") out(await receivePack());
else if (mode === "run") out(await runHere(resolve(args[0]), args.slice(2)));
else {
  console.error("a6g: not a command of the container's");
  process.exit(2);
}
