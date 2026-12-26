// The container's and the cluster's parts (deploy/): checked with no engine and no cluster. The image was never built by
// this: what's shown here is that the chart renders to what it should and refuses to guess, and that the lead's loop runs,
// ends with T3 Code's server and stops when it's told to.
import { a6g, ROOT, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { which } from "../lib/util.ts";
import { fakeWorld } from "./fake-t3.ts";

const helm = which("helm");
test("the chart renders the web app and a lead, keeps no secret, and asks for what it can't guess", { skip: helm ? false : "helm isn't on PATH" }, () => {
  const home = tmp("a6g-helm-");
  const render = (...set: string[]) => {
    const env = { PATH: process.env.PATH, HOME: home, HELM_CACHE_HOME: home, HELM_CONFIG_HOME: home, HELM_DATA_HOME: home };
    const { status, stdout, stderr } = spawnSync(
      helm as string,
      ["template", "factory", join(ROOT, "deploy/chart"), ...set.flatMap((one) => ["--set", one])],
      { encoding: "utf8", env }
    );
    return { status, out: `${stdout}${stderr}` };
  };
  const web = ["web.image=registry.example.com/web:1", "web.url=https://factory.example.com", "web.secret=factory-web"];
  const full = render(...web, "web.env.AUDIT_RETENTION_DAYS=400", "lead.enabled=true", "lead.image=registry.example.com/lead:1", "lead.secret=lead-keys");
  assert.equal(full.status, 0, full.out);
  assert.deepEqual([...full.out.matchAll(/^kind: (\w+)/gm)].map((m) => m[1]).sort(), ["Deployment", "Service", "StatefulSet"]);
  assert.match(full.out, /name: AUDIT_RETENTION_DAYS\n\s+value: "400"/);
  assert.equal(full.out.match(/runAsNonRoot: true/g)?.length, 2);
  assert.match(full.out, /secretRef:\n\s+name: "lead-keys"/);
  for (const probe of ["startupProbe", "livenessProbe"])
    assert.match(full.out, new RegExp(`${probe}:\\n\\s+exec: \\{ command: \\[sh, /release/run\\.sh, alive\\] \\}`), probe);
  assert.equal(render(...web).out.includes("StatefulSet"), false, "no lead unless it's asked for");
  for (const [i, words] of [/web\.image: the image you made/, /web\.url: the address/, /web\.secret: the Secret/].entries()) {
    const said = render(...web.filter((_, n) => n !== i));
    assert.notEqual(said.status, 0);
    assert.match(said.out, words);
  }
  assert.match(render(...web, "lead.enabled=true").out, /lead\.image: the image you made/);
});

test("the image is made of a release and what's beside it, and names no version for you", () => {
  const text = readFileSync(join(ROOT, "deploy/lead/Dockerfile"), "utf8");
  for (const arg of ["T3_VERSION", "CLAUDE_VERSION"]) assert.match(text, new RegExp(`^ARG ${arg}$`, "m"));
  assert.match(text, /^USER node$/m);
  assert.match(text, /^HEALTHCHECK .* CMD \["sh", "\/release\/run\.sh", "alive"\]$/m);
  assert.ok(existsSync(join(ROOT, "deploy/lead/run.sh")) && statSync(join(ROOT, "deploy/install.sh")).isFile());
});

const children: ReturnType<typeof spawn>[] = [];
after(() => {
  for (const child of children) child.kill("SIGKILL");
});
// The lead's container: its loop with stand-ins for T3 Code, the factory and the installer, `there` of a home that has
// been used before.
function lead(serve: string, there: Record<string, string> = {}) {
  const dir = tmp("a6g-lead-");
  const script = join(dir, "run.sh");
  // /release is the image's; the same script, with a folder of the test's in its place.
  const release = (text: string) =>
    text.replaceAll("/release/", `${dir}/`).replaceAll("--from /release", `--from ${dir}`).replaceAll("cd /release", `cd ${dir}`);
  const command = `#!/bin/sh\necho "a6g $* scheduled=$A6G_LAUNCHD" >> ${dir}/log\nexit 1\n`;
  write(dir, {
    "run.sh": release(readFileSync(join(ROOT, "deploy/lead/run.sh"), "utf8")),
    "anything-factory-7.1.0.tar.gz": "",
    "install.sh": `echo "install $*" >> ${dir}/log\nmkdir -p "$HOME/.a6g/versions/7.1.0" "$HOME/.a6g/current/bin" "$HOME/.local/bin"\ntouch "$HOME/.a6g/current/bin/a6g.ts"\ncp ${dir}/a6g "$HOME/.local/bin/a6g"\n`,
    a6g: command,
    "bin/t3": `#!/bin/sh\necho "t3 $*" >> ${dir}/log\n${serve}\n`,
    "bin/sleep": "#!/bin/sh\nexec /bin/sleep 0.05\n",
    ...Object.fromEntries(Object.entries(there).map(([file, text]) => [`home/${file}`, file.endsWith("bin/a6g") ? command : text])),
  });
  for (const file of ["bin/t3", "bin/sleep", "a6g", "home/.local/bin/a6g"]) if (existsSync(join(dir, file))) chmodSync(join(dir, file), 0o755);
  const env = { HOME: join(dir, "home"), PATH: `${dir}/home/.local/bin:${dir}/bin:/usr/bin:/bin` };
  const start = () => {
    const child = spawn("/bin/sh", [script], { env, stdio: "ignore" });
    children.push(child);
    return { child, ended: new Promise<number | null>((done) => child.on("close", (code) => done(code))) };
  };
  const alive = () => spawnSync("/bin/sh", [script, "alive"], { env, encoding: "utf8" });
  const log = () => (existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8") : "");
  const goesRound = async () => {
    for (let i = 0; !log().includes("watchdog"); i++) {
      if (i > 500) throw new Error(`the loop never began: ${log()}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { ...start(), start, alive, log, dir, goesRound };
}
const USED = { ".a6g/versions/7.1.0/VERSION": "", ".a6g/current/bin/a6g.ts": "", ".local/bin/a6g": "", ".a6g/.lead-installed-7.1.0": "" };

test("the lead's loop installs, keeps the server and the watchdog going, and ends when the server does or it's told to", async () => {
  // Its server goes once the watchdog has run twice, however long that takes a busy computer.
  const falls = lead(`until [ "$(grep -c 'watchdog run' "$HOME/../log")" -ge 2 ]; do /bin/sleep 0.05; done`, { ".a6g/versions/7.0.0/VERSION": "" });
  assert.equal(await falls.ended, 1, "the cluster starts it again");
  assert.match(falls.log(), new RegExp(`^install --key ${falls.dir}/release\\.pub --from ${falls.dir}\n`));
  assert.ok((falls.log().match(/a6g watchdog run scheduled=1/g) ?? []).length >= 2, "a run that fails doesn't end it");
  // One the volume has already isn't installed again, so what the operator made current stays so.
  assert.equal(await falls.start().ended, 1);
  assert.equal(falls.log().match(/install/g)?.length, 1);
  const told = lead("exec /bin/sleep 30", USED);
  await told.goesRound();
  told.child.kill("SIGTERM");
  assert.equal(await told.ended, 0);
  assert.doesNotMatch(told.log(), /install/);
});

test("an install of the lead's that was cut off is done again at the next start, wherever it stopped", async () => {
  for (const missing of Object.keys(USED)) {
    const cut = lead("/bin/sleep 0.2", Object.fromEntries(Object.entries(USED).filter(([file]) => file !== missing)));
    assert.equal(await cut.ended, 1);
    assert.match(cut.log(), /^install .*\n[^]*a6g watchdog run/, `without ${missing}`);
  }
});

test("the lead's health probe says whether the watchdog's loop goes round, whatever its runs find", async () => {
  const one = lead("exec /bin/sleep 30", { ...USED, ".a6g/.lead-round": "" });
  await one.goesRound();
  assert.equal(one.alive().status, 0);
  one.child.kill("SIGTERM");
  await one.ended;
  const old = new Date(Date.now() - 31 * 60_000);
  utimesSync(join(one.dir, "home/.a6g/.lead-round"), old, old);
  const still = one.alive();
  assert.equal(still.status, 1);
  assert.match(still.stderr, /the watchdog's loop hasn't gone round in half an hour/);
  // What the container before left says nothing of this one, whose install may not have ended.
  utimesSync(join(one.dir, "home/.a6g/.lead-round"), new Date(), new Date());
  write(one.dir, { "install.sh": "exit 1\n" });
  rmSync(join(one.dir, "home/.local/bin/a6g"));
  assert.equal(await one.start().ended, 1);
  assert.equal(one.alive().status, 1);
});

test("where a loop runs the watchdog, nothing is installed for it, and its last run says whether it does", async () => {
  const w = await fakeWorld();
  const env = { ...w.env, A6G_WATCHDOG: "loop" };
  const wrong = async () => (JSON.parse((await a6g(["status", "--json"], { cwd: w.root, env })).out).wrong as { what: string }[]).map((one) => one.what);
  const doctor = async () => (await a6g(["doctor"], { cwd: w.root, env })).out;
  assert.ok((await wrong()).includes("watchdog"), "it hasn't run yet");
  assert.match(await doctor(), /warn +the watchdog isn't loaded/);
  const said = await a6g(["watchdog", "install"], { cwd: w.root, env });
  assert.equal(said.code, 0, said.out);
  assert.match(said.out, /this container's own loop runs the watchdog/);
  assert.equal(existsSync(join(w.root, "home/Library/LaunchAgents")) || existsSync(join(w.root, "home/.config/systemd")), false);
  await a6g(["watchdog", "run"], { cwd: w.root, env });
  assert.ok(!(await wrong()).includes("watchdog"));
  assert.match(await doctor(), /ok +the watchdog is loaded/);
  await w.close();
});
