// The kit's own part (test/prove.ts makes the kit): on this machine, in a temporary home with nothing of the factory's
// source, it runs the commands of docs/administrators.md, read from the release itself, and looks at what each left.
// T3 Code, Claude Code and systemd's systemctl are stand-ins. It uses only Node, git, sqlite3 and tar.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const KIT = import.meta.dirname;
const { now, next } = JSON.parse(readFileSync(join(KIT, "kit.json"), "utf8")) as { now: string; next: string };

const which = (tool: string): string | null => {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, tool), constants.X_OK);
      return join(dir, tool);
    } catch {}
  }
  return null;
};
const TOOLS = ["git", "sqlite3", "tar", "sh"];
const missing = TOOLS.filter((tool) => !which(tool));
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) missing.push(`Node 22.18 or later (this is ${process.versions.node})`);
if (missing.length) {
  console.error(`prove: nothing was proved: this machine hasn't ${missing.join(", ")}`);
  process.exit(3);
}
const on = platform();
console.info(
  `prove: on ${on}${on === "linux" ? (existsSync("/run/systemd/system") ? ", which runs systemd" : ", without systemd") : ", so Linux's own parts are tried here and not on Linux"}; systemctl is a stand-in either way, so no unit is started`
);

const root = realpathSync(mkdtempSync(join(tmpdir(), "a6g-prove-run-")));
// A team's watch, started in the background, may still be on its last look, and write a line as its folder goes.
const gone = (dir: string): void => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
let machines = 0;
const problems: string[] = [];
function check(what: string, holds: boolean, detail = ""): void {
  console.info(`${holds ? "ok  " : "FAIL"}  ${what}${holds || !detail ? "" : `\n${detail.trim().replace(/^/gm, "      | ")}`}`);
  if (!holds) problems.push(what);
}

// A T3 Code server that answers. A home with no address of one would ask the usual port, where a real one may be.
const server = spawn(
  process.execPath,
  [
    "-e",
    'const s = require("node:http").createServer((_, r) => r.end("ok")); s.listen(0, "127.0.0.1", () => console.log(s.address().port)); process.stdin.on("end", () => process.exit(0)).resume();',
  ],
  { stdio: ["pipe", "pipe", "inherit"] }
);
const port = await new Promise<string>((done) => server.stdout.once("data", (chunk: Buffer) => done(String(chunk).trim())));

// A machine: a home, a PATH of stand-ins and the system's own tools, and nothing else of ours.
function machine(): { home: string; env: NodeJS.ProcessEnv; file(path: string): string } {
  const at = join(root, `machine${++machines}`);
  const [home, bin, t3] = [join(at, "home"), join(at, "bin"), join(at, "t3")];
  for (const dir of [home, bin, join(t3, "userdata"), join(at, "tmp")]) mkdirSync(dir, { recursive: true });
  const stub = (name: string, script: string): void => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  cpSync(join(KIT, "fake-t3", "t3"), join(bin, "t3"));
  chmodSync(join(bin, "t3"), 0o755);
  stub("claude", 'echo "2.1.300 (Claude Code)"');
  stub("systemctl", `echo "$*" >> ${at}/systemctl.log`);
  for (const name of ["gh", "docker", "secret-tool", "loginctl", "notify-send", "launchctl", "security", "osascript"]) stub(name, "exit 1");
  for (const tool of TOOLS) if (!existsSync(join(bin, tool))) symlinkSync(which(tool) as string, join(bin, tool));
  symlinkSync(process.execPath, join(bin, "node"));
  execFileSync("sqlite3", [join(t3, "userdata", "statev2.sqlite")], { input: readFileSync(join(KIT, "fake-t3", "schema.sql"), "utf8") });
  writeFileSync(join(t3, "userdata", "settings.json"), "{}\n");
  writeFileSync(join(t3, "userdata", "server-runtime.json"), JSON.stringify({ origin: `http://127.0.0.1:${port}` }));
  writeFileSync(join(at, "show.json"), JSON.stringify({ thread: { status: "idle", updatedAt: new Date().toISOString(), pendingRequestCount: 0 } }));
  writeFileSync(join(at, "gitconfig"), "[user]\n  name = Admin\n  email = admin@example.com\n[init]\n  defaultBranch = main\n");
  return {
    home,
    file: (path) => join(home, path),
    env: {
      HOME: home,
      A6G_HOME: join(home, ".a6g"),
      T3CODE_HOME: t3,
      TMPDIR: join(at, "tmp"),
      PATH: [join(home, ".local/bin"), bin, "/usr/bin", "/bin"].join(delimiter),
      A6G_PLATFORM: "linux",
      A6G_SKIP_BROWSER: "1",
      A6G_SKIP_DOCTOR: "1",
      FAKE_T3_LOG: join(at, "t3.log"),
      FAKE_T3_SHOW: join(at, "show.json"),
      GIT_CONFIG_GLOBAL: join(at, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
}
type Machine = ReturnType<typeof machine>;
const run = (m: Machine, script: string): { code: number | null; out: string } => {
  const { status, stdout, stderr } = spawnSync("sh", ["-e", "-c", script], { cwd: m.home, env: m.env, encoding: "utf8", timeout: 180_000 });
  return { code: status, out: `${stdout}${stderr}` };
};

// The guide as it's in the release, and the commands it has under a mark, with the names put in.
const guide = execFileSync(
  "tar",
  ["-xzOf", join(KIT, "releases", now, `anything-factory-${now}.tar.gz`), `anything-factory-${now}/docs/administrators.md`],
  { encoding: "utf8" }
);
const done = new Set<string>();
function follow(m: Machine, name: string, names: Record<string, string> = {}): { code: number | null; out: string } {
  const block = new RegExp(`<!-- prove: ${name} -->\\s*\`\`\`sh\\n([\\s\\S]*?)\`\`\``).exec(guide)?.[1];
  if (!block) throw new Error(`the guide has no commands marked ${name}`);
  done.add(name);
  const script = Object.entries(names).reduce((text, [from, to]) => text.replaceAll(`<${from}>`, `'${to}'`), block);
  const left = /<[a-z][\w. ']*>/.exec(script)?.[0];
  if (left) throw new Error(`${left} in the guide's ${name} has nothing put in its place`);
  const said = run(m, script);
  check(`the guide's "${name}" runs`, said.code === 0, said.out);
  return said;
}

try {
  const pub = join(root, "release.pub");
  cpSync(join(KIT, "release.pub"), pub);
  const files = (version: string): Record<string, string> => ({
    "the folder with the release's files": join(KIT, "releases", version),
    "the folder with the new release's files": join(KIT, "releases", version),
    "release.pub": pub,
  });
  const first = machine();
  // Somebody's repository, and where they push it.
  const repository = join(root, "shop.git");
  run(
    first,
    `git init -q --bare '${repository}'; mkdir -p code/shop; cd code/shop; git init -q; echo '{"name":"shop"}' > package.json; git add -A; git commit -qm start; git remote add origin '${repository}'; git push -q origin main`
  );

  follow(first, "check", files(now));
  follow(first, "install", files(now));
  check(
    "a6g runs from what was installed, and from nowhere else",
    run(first, "a6g --version").out.trim() === now && realpathSync(first.file(".a6g/current")).startsWith(root)
  );
  follow(first, "team");
  const status = (m: Machine): string => run(m, "a6g status shop").out;
  check("the team runs: it has a planner", /planner mcp:/.test(status(first)), status(first));
  check(
    "its watchdog is a systemd user timer",
    existsSync(first.file(".config/systemd/user/ca.a6g.watchdog.timer")) &&
      /restart ca\.a6g\.watchdog\.timer/.test(readFileSync(join(first.home, "../systemctl.log"), "utf8"))
  );
  const service = readFileSync(first.file(".config/systemd/user/ca.a6g.watchdog.service"), "utf8");
  const [, exec = ""] = /^ExecStart=(.*)$/m.exec(service) ?? [];
  const once = run(first, `A6G_LAUNCHD=1 ${exec}`);
  check("what the timer starts, started by hand, runs", once.code === 0 && existsSync(first.file(".a6g/runs/shop/watchdog.log")), once.out);
  // Work of the team's, and a stakeholder.
  const add = (m: Machine, title: string): void => {
    const said = run(m, `cd code/shop-a6g; a6g task add "${title}" --kind feature`);
    if (said.code !== 0) check(`a task is added (${title})`, false, said.out);
  };
  for (const title of ["Sell things", "Take returns"]) add(first, title);
  const tasks = (m: Machine): string[] => {
    const at = m.file(".a6g/runs/shop/tasks");
    return readdirSync(at)
      .filter((name) => /^\d+\.json$/.test(name))
      .map((name) => JSON.parse(readFileSync(join(at, name), "utf8")).title as string)
      .sort();
  };

  const disk = join(root, "another disk");
  mkdirSync(disk);
  const backup = (): string =>
    join(
      disk,
      readdirSync(disk)
        .filter((name) => name.startsWith("shop-"))
        .sort()
        .at(-1) ?? "none"
    );
  follow(first, "backup", { "a folder on another disk": disk });
  const rehearsed = follow(first, "rehearse", { "the backup": backup() });
  check("the rehearsal says it's the same, and how long it took", /in \d+\.\d s: .* the same\./.test(rehearsed.out), rehearsed.out);

  const pin = (m: Machine): string => JSON.parse(readFileSync(m.file("code/shop-a6g/.a6g/team.json"), "utf8")).factory;
  const up = follow(first, "upgrade", files(next));
  check(
    `the team is on ${next}, its data moved and backed up first`,
    pin(first) === next && /backup of it first/.test(up.out) && /form 2/.test(up.out),
    up.out
  );
  add(first, "Send receipts");
  follow(first, "back", { "the version before": now });
  check(
    `the team is back on ${now}, and so is the machine`,
    pin(first) === now && run(first, "a6g --version").out.trim() === now && status(first).includes(`factory ${now}`),
    status(first)
  );
  check("with the work it did meanwhile", tasks(first).includes("Send receipts"), tasks(first).join(", "));
  add(first, "Print labels");
  const looked = run(first, "cd code/shop-a6g; a6g check");
  check("and it's as it should be there", looked.code === 0 && tasks(first).includes("Print labels"), looked.out);

  // The disk dies. What's left is the repository and the backup on the other one.
  follow(first, "backup", { "a folder on another disk": disk });
  run(first, "cd code/shop-a6g; git push -q origin a6g/next");
  const [had, kept] = [tasks(first), backup()];
  gone(join(first.home, ".."));
  const second = machine();
  follow(second, "install", files(now));
  const back = follow(second, "restore", { "the repository": repository, "the backup": kept });
  check(
    "on a new machine it has every task it had",
    had.length > 3 && JSON.stringify(tasks(second)) === JSON.stringify(had),
    `${had.join(", ")}\n${tasks(second).join(", ")}\n${back.out}`
  );
  check("and runs", /planner mcp:/.test(status(second)), status(second));
  const over = run(second, `a6g restore '${kept}' --into code/shop-a6g`);
  check("a restore over it, now that it's live, is refused", over.code !== 0 && /never writes over one/.test(over.out), over.out);

  const marked = [...guide.matchAll(/<!-- prove: (\w+) -->/g)].map((m) => m[1] as string);
  check(
    "every command the guide marks was run",
    marked.every((name) => done.has(name)),
    marked.filter((name) => !done.has(name)).join(", ")
  );
} catch (error) {
  check((error as Error).message, false);
} finally {
  server.stdin.end();
  if (!process.env.A6G_PROVE_KEEP) gone(root);
}
console.info(problems.length ? `prove: ${problems.length} of it didn't hold` : `prove: ${now} does what its guide says, on ${on}`);
process.exit(problems.length ? 1 : 0);
