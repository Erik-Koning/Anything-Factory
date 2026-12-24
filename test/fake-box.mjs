// A stand-in for the docker command that makes no container: what lib/sandbox/run.ts asks to be run in one runs here,
// with the environment that container would have, so the factory's side can be tested without an engine. It writes down
// every call, and stands for no wall of the real thing (test/escape.test.ts tries those).
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import { join } from "node:path";
import { Duplex } from "node:stream";

const [dir, ...argv] = process.argv.slice(2);
appendFileSync(join(dir, "asked"), `${JSON.stringify(argv)}\n`);
const boxOf = (name) => join(dir, "boxes", `${name}.json`);
const [verb, ...rest] = argv;

if (verb === "run") {
  const env = {};
  const mounts = {};
  let name = "";
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--name") name = rest[i + 1];
    const [, from, to] = rest[i] === "--mount" ? (/source=([^,]*),target=([^,]*)/.exec(rest[i + 1]) ?? []) : [];
    if (from) mounts[to] = from;
    if (rest[i] === "--env") {
      const [key, value] = rest[i + 1].split(/=(.*)/s, 2);
      env[key] = value;
    }
  }
  mkdirSync(join(dir, "boxes"), { recursive: true });
  writeFileSync(boxOf(name), JSON.stringify({ env, mounts }));
  console.log(name);
} else if (verb === "exec") {
  let cwd = process.cwd();
  while (rest[0]?.startsWith("--")) {
    const option = rest.shift();
    if (option === "--workdir") cwd = rest.shift();
  }
  const [name, ...words] = rest;
  if (!existsSync(boxOf(name))) {
    console.error(`No such container: ${name}`);
    process.exit(1);
  }
  const { env: its, mounts } = JSON.parse(readFileSync(boxOf(name), "utf8"));
  const env = { ...its, PATH: process.env.PATH, HOME: dir, IN_A_BOX: name };
  if (words[1]?.endsWith("/inside.mjs")) {
    const [mode, ...args] = words.slice(2);
    if (mode === "relay") {
      const session = http2.connect("http://a6g", { createConnection: () => Duplex.from({ readable: process.stdin, writable: process.stdout }) });
      session.on("error", () => process.exit(0)).on("close", () => process.exit(0));
      session.request({ ":method": "POST", ":path": "/ready" }).end();
      // What a test has it ask of this machine, as a program in there would: <dir>/asks.json, answered in <dir>/answers.
      const asks = join(dir, "asks.json");
      for (const { path, question } of existsSync(asks) ? JSON.parse(readFileSync(asks, "utf8")) : []) {
        const stream = session.request({ ":method": "POST", ":path": path }, { endStream: false });
        let said = "";
        let status = 0;
        stream.on("response", (headers) => (status = headers[":status"])).on("error", () => {});
        stream.setEncoding("utf8").on("data", (text) => (said += text));
        stream.on("close", () => appendFileSync(join(dir, "answers"), `${JSON.stringify({ question, status, said })}\n`));
        stream.end(`${JSON.stringify(question)}\n`);
      }
    } else if (mode === "run") start(args.slice(2), args[0], env, "ignore");
    else process.exit(0);
  } else if (words.some((word) => word.endsWith("/bin/claude"))) {
    // Claude Code: says what it was started with, once its input ends, and leaves the conversations a test has it
    // write (<dir>/talks.json, a name and its words each) where it would.
    process.stdin.resume().on("end", () => {
      const talks = join(dir, "talks.json");
      const folder = join(mounts[its.CLAUDE_CONFIG_DIR], "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
      for (const [talk, said] of Object.entries(existsSync(talks) ? JSON.parse(readFileSync(talks, "utf8")) : {})) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${talk}.jsonl`), said);
      }
      console.log(JSON.stringify({ argv: words.slice(words.findIndex((word) => word.endsWith("/bin/claude")) + 1), env }));
      process.exit(0);
    });
  } else start(words, cwd, env, "inherit");
}

function start([program, ...args], cwd, env, stdin) {
  const child = spawn(program, args, { cwd, env, stdio: [stdin, "inherit", "inherit"], detached: stdin === "ignore" });
  // As inside.mjs run: it goes when its caller does.
  if (stdin === "ignore")
    process.stdin.resume().on("end", () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    });
  child.on("error", (error) => {
    console.error(error.message);
    process.exit(127);
  });
  child.on("exit", (code) => process.exit(code ?? 143));
}
