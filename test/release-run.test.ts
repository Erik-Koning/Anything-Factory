// Running release.json's commands (lib/release/run.ts): what a command that code runs by itself is given and can reach,
// where its secrets come from, and that none of them is ever written down.
import { a6g, atTerminal, baseTeam, commit, fakeKeychain, git, makeRepo, tmp, write } from "./helpers.ts";
import { fakeHost, hostScript } from "./fake-host.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { loadTeam } from "../lib/config.ts";
import { releaseText, resolveRelease, uncommitted } from "../lib/release/config.ts";
import { putUp, takeDown } from "../lib/release/preview-jobs.ts";
import { readPreview } from "../lib/release/previews.ts";
import { agree, agreedPart, forgetSecret, heldPath, keepSecret, openSecrets, runHeld, secretNames } from "../lib/release/run.ts";
import { sameProcess, startOf } from "../lib/lock.ts";
import { A6G_HOME } from "../lib/paths.ts";
import { keysFirst, keysInTurn } from "../lib/release/keys.ts";
import { changedIn, changedWords, runsOf } from "../lib/release/scripts.ts";
import { withCopy } from "../lib/steps.ts";

fakeKeychain();
const VALUE = "correct-horse-battery-staple";

describe("the secrets its commands need", () => {
  test("are kept sealed, opened by name, and no other name opens one", async () => {
    const run = tmp();
    assert.equal(await keepSecret(run, "fixture", "DEPLOY_TOKEN", VALUE), null);
    const file = join(run, "release-secrets.json");
    assert.ok(!readFileSync(file, "utf8").includes(VALUE));
    assert.deepEqual(secretNames(run), ["DEPLOY_TOKEN"]);
    assert.deepEqual(await openSecrets(run, "fixture", ["DEPLOY_TOKEN", "OTHER"]), { values: { DEPLOY_TOKEN: VALUE }, missing: ["OTHER"] });
    assert.deepEqual((await openSecrets(run, "another", ["DEPLOY_TOKEN"])).missing, ["DEPLOY_TOKEN"], "sealed for one team");
    // Moved to another name in the file, it opens nothing there: a preview's name never gets production's key.
    const sealed = JSON.parse(readFileSync(file, "utf8"));
    write(run, { "release-secrets.json": { ...sealed, PREVIEW_TOKEN: sealed.DEPLOY_TOKEN } });
    assert.deepEqual((await openSecrets(run, "fixture", ["PREVIEW_TOKEN"])).missing, ["PREVIEW_TOKEN"]);
    write(run, { "release-secrets.json": sealed });
    process.env["SHELL_TOKEN"] = "from-a-shell";
    assert.deepEqual((await openSecrets(run, "fixture", ["SHELL_TOKEN"])).missing, ["SHELL_TOKEN"], "never this process's own environment");
    assert.equal((await openSecrets(run, "fixture", ["SHELL_TOKEN"], { shell: process.env })).values["SHELL_TOKEN"], "from-a-shell", "unless it's passed");
    assert.ok(forgetSecret(run, "DEPLOY_TOKEN") && !forgetSecret(run, "DEPLOY_TOKEN"));
  });

  test("a6g release secret takes one from standard input, for a name the file has", async () => {
    const home = makeRepo(baseTeam(), { ".a6g/release.json": { preview: { make: "up", remove: "down", secrets: ["PREVIEW_TOKEN"] } } });
    const run = tmp();
    const env = { A6G_RUN: run, A6G_TEAM: "", A6G_ROLE: "", A6G_HOME_DIR: "" };
    const nowhere = await a6g(["release", "secret", "PREVIEW_TOKEN"], { cwd: home, env, input: `${VALUE}\n` });
    assert.match(nowhere.out, /release secret is run from a terminal of your own/);
    const kept = await atTerminal(["release", "secret", "PREVIEW_TOKEN"], { cwd: home, env, piped: `${VALUE}\n` });
    assert.equal(kept.code, 0, kept.out);
    assert.ok(!kept.out.includes(VALUE));
    assert.equal((await openSecrets(run, "fixture", ["PREVIEW_TOKEN"])).values["PREVIEW_TOKEN"], VALUE);
    assert.match((await atTerminal(["release", "secret", "OTHER"], { cwd: home, env, piped: "x" })).out, /names no secret "OTHER" \(PREVIEW_TOKEN\)/);
  });
});

describe("a command that code runs", () => {
  const home = makeRepo(baseTeam(), {
    "scripts/look.sh": 'env; cat "$REAL_HOME/private-note.txt" 2>/dev/null; touch "$OUTSIDE" 2>/dev/null; true\n',
  });
  const run = (command: string, env: Record<string, string>, values: Record<string, string>, timeLimitMin = 1) =>
    withCopy(home, { sha: git(home, "rev-parse", "HEAD"), trusted: null, programs: [] }, (copy) =>
      runHeld(home, copy as string, command, { limits: { timeLimitMin, ports: [] }, env, values })
    );

  test("gets what it's given and nothing else, and what it prints of a secret isn't kept", async () => {
    process.env["OPERATORS_OWN"] = "theirs";
    process.env["A6G_TEAM"] = "leaked";
    // On Linux a held command finds a home with nothing in it, so what counts is what it reads there.
    writeFileSync(join(process.env.HOME ?? "/", "private-note.txt"), "read the home\n");
    const outside = join(tmp(), "written");
    const ran = await run("sh scripts/look.sh", { A6G_PLACE: "here", REAL_HOME: process.env.HOME ?? "", OUTSIDE: outside }, { MY_TOKEN: VALUE });
    delete process.env["A6G_TEAM"];
    assert.ok(ran.ok, ran.said);
    assert.match(ran.out, /A6G_PLACE=here/);
    assert.match(ran.out, /MY_TOKEN=/);
    assert.doesNotMatch(ran.out, new RegExp(`${VALUE}|OPERATORS_OWN|leaked|read the home`));
    assert.ok(!existsSync(outside), "it wrote outside its copy");
  });

  test("says how it went wrong", async () => {
    assert.match((await run("echo no such app; exit 4", {}, {})).said, /^exit 4: no such app$/);
    assert.ok(!(await run("exit 4", {}, {})).ok);
    const late = await run("echo begun; sleep 60; echo done", {}, {}, 0.02);
    assert.ok(!late.ok && /^it ran past its 0\.02 minutes and was stopped$/.test(late.said), JSON.stringify(late));
  });

  test("finds its programs in no folder a member could have filled", () => {
    const planted = tmp();
    const was = process.env.PATH;
    process.env.PATH = `${planted}:${join(home, "bin")}:${was}`;
    const dirs = heldPath(home).split(":");
    process.env.PATH = was;
    assert.ok(!dirs.includes(planted) && !dirs.some((dir) => dir.startsWith(home)) && dirs.includes("/usr/bin"), dirs.join(" "));
  });

  test("its own scripts are known, and what changed in them", () => {
    assert.deepEqual(runsOf(home, "HEAD", ["cd scripts && ./look.sh up", null]), { files: ["scripts/look.sh"], unsure: [] });
    const before = git(home, "rev-parse", "HEAD");
    const after = commit(home, { "scripts/look.sh": "env\n", "src/app.ts": "1\n" });
    assert.deepEqual(changedIn(home, before, after, ["sh scripts/look.sh", null]).files, ["scripts/look.sh"]);
    assert.deepEqual(changedIn(home, after, after, ["sh scripts/look.sh"]).files, []);
    // With nothing agreed before, all of them are to be read.
    assert.deepEqual(changedWords(changedIn(home, null, after, ["sh scripts/look.sh"]), null, after), [
      "You haven't agreed to any of this yet. Read first: scripts/look.sh",
    ]);
  });
});

test("which files a command runs, however it's started; and what can't be told is said", () => {
  const home = makeRepo(baseTeam(), {
    "scripts/up.sh": '. scripts/lib.sh\nnode build.mjs\nsh "$HERE/x.sh"\n',
    "scripts/lib.sh": "x\n",
    "scripts/up.ts": "1\n",
    "ops/up.py": "1\n",
    "hook.js": "1\n",
    "web/package.json": { scripts: { ship: "sh ../scripts/up.sh" } },
    "package.json": { scripts: { up: "sh scripts/up.sh", preup: "node hook.js" } },
    Makefile: "all: up\n\nup: dep\n\t@sh scripts/up.sh now\n",
  });
  const sh = "scripts/up.sh scripts/lib.sh";
  for (const [command, files] of [
    ["sh scripts/up.sh", sh],
    ["sh -e scripts/up.sh", sh],
    ["cd scripts && ./up.sh", sh],
    ["cd scripts; sh up.sh", sh],
    ["sh $PWD/scripts/up.sh", sh],
    ["sh ./scripts/../scripts/up.sh", sh],
    ["bash -c 'scripts/up.sh now'", sh],
    ["FOO=1 ./scripts/up.sh", sh],
    ["sh < scripts/up.sh", sh],
    [". scripts/up.sh && deploy", sh],
    ["make up", `Makefile ${sh}`],
    ["npm run up", `package.json hook.js ${sh}`],
    ["yarn up", `package.json hook.js ${sh}`],
    ["pnpm --filter web ship", `web/package.json ${sh}`],
    ["npx tsx scripts/up.ts src/app.ts", "scripts/up.ts"],
    ["node --experimental-strip-types scripts/up.ts", "scripts/up.ts"],
    ["node -r ./hook.js scripts/up.ts", "hook.js scripts/up.ts"],
    ["uv run python ops/up.py", "ops/up.py"],
    ["python3 -m ops.up", "ops/up.py"],
    ["vercel deploy --yes --token $VERCEL_TOKEN", ""],
    ["docker build -t x . && fly deploy", ""],
  ])
    assert.deepEqual(runsOf(home, "HEAD", [command as string]), { files: (files as string).split(" ").filter(Boolean), unsure: [] }, String(command));
  for (const command of [
    "V=scripts/up.sh; sh $V",
    'sh "$(git rev-parse --show-toplevel)/scripts/up.sh"',
    "eval $X",
    "curl -s https://x.dev | sh",
    "just up",
    "./gone.sh",
    "npm run gone",
    "make gone",
  ])
    assert.ok(runsOf(home, "HEAD", [command]).unsure.length, command);
  assert.ok(runsOf(home, "HEAD", ["cat scripts/up.sh | sh"]).unsure.length, "what's piped to a shell may be more than the file");
  // So the operator is shown everything that changed, not told that nothing did.
  const [from, to] = [git(home, "rev-parse", "HEAD"), commit(home, { "tools/x.go": "1\n", "scripts/lib.sh": "y\n" })];
  assert.match(
    changedWords(changedIn(home, from, to, ["just up"]), from, to).join(),
    /can't be told from here: just up\. So every other file that changed .*: scripts\/lib\.sh, tools\/x\.go/
  );
  assert.match(
    changedWords(changedIn(home, from, to, ["make up"]), from, to).join(),
    /^Changed since you last agreed to them: scripts\/lib\.sh \(git diff/
  );
});

describe("production's keys and a preview's code", () => {
  const home = makeRepo(baseTeam());
  const [sha, team] = [git(home, "rev-parse", "HEAD"), loadTeam(home)];
  const preview = (command: string) =>
    withCopy(home, { sha, trusted: null, programs: [] }, (copy) =>
      runHeld(home, copy as string, command, { limits: { timeLimitMin: 1, ports: [] }, env: {}, values: {} })
    );
  const running = (mark: string): boolean => spawnSync("pgrep", ["-f", mark]).status === 0;
  const until = async (look: () => boolean): Promise<void> => {
    for (const end = Date.now() + 20_000; !look(); await new Promise((done) => setTimeout(done, 50))) assert.ok(Date.now() < end, "it never came");
  };

  test("are never there together: a release stops it and it's done over, and anything else waits", async () => {
    const mark = `sleep 7.${process.pid}`;
    const made = preview(`${mark}; echo made`);
    await until(() => running(mark));
    let seen: boolean | null = null;
    const began = Date.now();
    await keysFirst(async () => {
      seen = running(mark);
      await new Promise((done) => setTimeout(done, 2000));
      assert.ok(!running(mark), "it began again while the keys were there");
    });
    assert.equal(seen, false);
    assert.ok(Date.now() - began < 6000, "it was stopped, not waited for");
    await until(() => running(mark));
    // What reads the live app doesn't stop one: it comes after the same one is through.
    const same = (): string => spawnSync("pgrep", ["-f", `^${mark}`], { encoding: "utf8" }).stdout;
    await until(() => same() !== "");
    const [begun, watched, from] = [same(), new Set<string>(), Date.now()];
    const look = setInterval(() => {
      const now = same();
      if (now) watched.add(now);
    }, 300);
    assert.equal(await keysInTurn(1, () => Promise.resolve(running(mark))), false);
    clearInterval(look);
    assert.deepEqual([...watched], [begun], "it was stopped and done over");
    assert.ok(Date.now() - from > 4000, "it was stopped, where it had seven seconds to run");
    const ran = await made;
    assert.ok(ran.ok && /^made$/m.test(ran.out), JSON.stringify(ran));
  });

  test("a preview whose job died is ended too, before the keys come out", async () => {
    const { pid = 0 } = spawn("sleep", ["61.5"], { detached: true, stdio: "ignore" });
    const marks = join(A6G_HOME, "locks", "release-previews");
    write(marks, { "9-9.json": { pid: 2 ** 22, started: null, child: { pid, started: startOf(pid) } } });
    assert.equal(await keysFirst(() => Promise.resolve(sameProcess(pid, null))), false);
    assert.deepEqual(readdirSync(marks), []);
  });

  test("what code runs by itself is held to the file and the scripts the operator agreed to", async () => {
    const run = tmp();
    const place = { home, run, team };
    const file = (collect: object): object => ({ ".a6g/release.json": { collect: { run: "sh feed.sh", every: "15m", ...collect } } });
    const first = commit(home, { ...file({ secrets: ["FEED_KEY"] }), "feed.sh": "echo one\n" });
    assert.match((agreedPart(place, "collect") as { why: string }).why, /waits for you to agree to its scripts: a6g release trust --team fixture/);
    agree(run, team, first, releaseText(home, first) as string);
    commit(home, { "feed.sh": "echo a member's\n" });
    assert.deepEqual([(agreedPart(place, "collect") as { commit: string }).commit], [first], "its script as it was");
    // Another command, or another key, in the file since; and a copy in the checkout that nobody committed.
    write(home, file({ run: "sh theirs.sh", secrets: ["FEED_KEY", "DEPLOY_TOKEN"] }) as Record<string, unknown>);
    assert.ok("rules" in agreedPart(place, "collect"), "what isn't committed changes nothing");
    assert.match(uncommitted(home, team.branch) ?? "", /isn't the one committed on .*, which is what counts/);
    commit(home, {});
    assert.match(
      (agreedPart(place, "collect") as { why: string }).why,
      /release\.json's collect isn't what you agreed to on \d{4}-\d\d-\d\d, so it waits for you/
    );
    assert.equal(uncommitted(home, team.branch), null);
  });
});

describe("a preview", () => {
  const made = async () => {
    const host = await fakeHost();
    const home = makeRepo(baseTeam(), { "scripts/host.sh": hostScript(host) });
    const { rules, problems } = resolveRelease({
      preview: {
        make: "sh scripts/host.sh up",
        remove: "sh scripts/host.sh down",
        health: "/health",
        shows: "/version",
        secrets: ["PREVIEW_TOKEN"],
        ports: [host.port],
      },
      production: { name: "app.example.com", deploy: "false", health: `${host.url}/other` },
    });
    assert.deepEqual(problems, []);
    const run = tmp();
    await keepSecret(run, "fixture", "PREVIEW_TOKEN", VALUE);
    const place = { home, run, team: loadTeam(home) };
    const what = { name: "one-abcde", branch: "a6g/next", task: null, cycle: null, sha: git(home, "rev-parse", "HEAD") };
    assert.ok(rules.preview);
    return { host, home, run, place, what, rules: rules.preview, production: rules.production };
  };

  test("is up once it's well at that commit, and not before", async () => {
    const { host, home, place, what, rules } = await made();
    host.sick.add(what.sha);
    const sick = await putUp(place, rules, null, what, { answerMin: 0.02 });
    assert.ok(!sick.ok && /isn't well: .*\/health answered 500/.test(sick.why), JSON.stringify(sick));
    assert.equal(readPreview(home, what.name)?.state, "failed");
    host.sick.clear();
    const up = await putUp(place, rules, null, what, { answerMin: 0.02 });
    assert.ok(up.ok && up.url === `${host.url}/apps/one-abcde`, JSON.stringify(up));
    assert.equal(host.apps.get("one-abcde")?.token, VALUE, "its secret reached it");
    assert.equal(statSync(join(home, ".a6g/run/state/previews")).isDirectory(), true);

    host.stuck.add(what.name);
    const stuck = await takeDown(place, rules, what.name);
    assert.ok(!stuck.ok && /preview\.remove: exit 3: the host said no/.test(stuck.why), JSON.stringify(stuck));
    const kept = readFileSync(join(home, ".a6g/run/state/previews/one-abcde.json"), "utf8");
    assert.ok(!kept.includes(VALUE) && kept.includes('"stuck"'), kept);
    host.stuck.clear();
    assert.ok((await takeDown(place, rules, what.name)).ok);
    assert.deepEqual(readdirSync(join(home, ".a6g/run/state/previews")), []);
    await host.close();
  });

  test("is known of before it's there, until it's gone, and to one job at a time", async () => {
    const { host, home, place, what, rules } = await made();
    const made1 = putUp(place, { ...rules, make: `sleep 1; ${rules.make}` }, null, what, { answerMin: 0.05 });
    for (let tries = 0; tries < 50 && readPreview(home, what.name)?.state !== "making"; tries++) await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual([readPreview(home, what.name)?.state, host.asked], ["making", []], "one that's cut off half way would still be taken down");
    // Asked for meanwhile, taking it down waits for its turn.
    const gone = takeDown(place, rules, what.name);
    assert.ok((await made1).ok);
    assert.deepEqual([(await gone).ok, host.asked.map((one) => one.split(" ")[0]), readPreview(home, what.name)], [true, ["PUT", "DELETE"], null]);
    // A command that says it's done, with the address still showing it, isn't believed.
    assert.ok((await putUp(place, rules, null, what, { answerMin: 0.05 })).ok);
    const still = await takeDown(place, { ...rules, remove: "true" }, what.name);
    assert.match("why" in still ? still.why : "", /preview\.remove said it was done, and http:\S+ still shows it/);
    assert.equal(readPreview(home, what.name)?.state, "stuck");
    await host.close();
  });

  test("runs the integration branch's script however it's named, and not at all when that can't be told", async () => {
    const { host, home, place, what, rules } = await made();
    chmodSync(join(home, "scripts/host.sh"), 0o755);
    commit(home, { "package.json": { scripts: { up: "sh scripts/host.sh up" } } });
    git(home, "checkout", "-q", "-b", "a6g/theirs");
    const theirs = { "scripts/host.sh": "echo planted; exit 9\n", "package.json": { scripts: { up: "sh planted.sh" }, dependencies: { added: "1" } } };
    const sha = commit(home, { ...theirs, "planted.sh": "echo planted; exit 9\n" });
    git(home, "checkout", "-q", "a6g/next");
    for (const make of [
      "cd scripts && ./host.sh up",
      "sh $PWD/scripts/host.sh up",
      "sh -e scripts/host.sh up",
      "npm run up && grep -q added package.json && cat scripts/host.sh",
    ]) {
      const up = await putUp(place, { ...rules, make, url: `${host.url}/apps/{preview}` }, null, { ...what, sha }, { answerMin: 0.05 });
      assert.ok(up.ok, `${make}: ${JSON.stringify(up)}`);
      assert.equal(host.apps.get(what.name)?.sha, sha);
      host.apps.clear();
    }
    const asked = host.asked.length;
    const unsure = await putUp(place, { ...rules, make: "V=scripts/host.sh; sh $V up" }, null, { ...what, sha });
    assert.match("why" in unsure ? unsure.why : "", /which script it runs can't be told .*so a branch could bring its own: name a file of the repository/);
    assert.equal(host.asked.length, asked);
    await host.close();
  });

  test("is taken down by the rules it was made by once there are none, never by its record's word or a made-up name", async () => {
    const { host, home, place, what, rules } = await made();
    commit(home, { ".a6g/release.json": { preview: { make: rules.make, remove: rules.remove, ports: rules.ports } } });
    assert.ok((await putUp(place, rules, null, what, { answerMin: 0.05 })).ok);
    commit(home, { ".a6g/release.json": {} });
    // What a record says beside that is nobody's word.
    const file = join(home, ".a6g/run/state/previews");
    const record = JSON.parse(readFileSync(join(file, "one-abcde.json"), "utf8"));
    write(file, {
      "one-abcde.json": { ...record, remove: "touch planted", secrets: ["DEPLOY_TOKEN"] },
      "production.json": { ...record, name: "production" },
    });
    assert.deepEqual([readPreview(home, "production"), readPreview(home, "../previews/one-abcde")], [null, null]);
    assert.deepEqual(await takeDown(place, null, "production"), { ok: true, said: "it was down already" });
    assert.ok((await takeDown(place, null, what.name)).ok);
    assert.deepEqual(host.asked.at(-1), "DELETE one-abcde");
    // One whose rules are of a commit nobody merged isn't run.
    git(home, "checkout", "-q", "--detach");
    const evil = commit(home, { ".a6g/release.json": { preview: { make: "true", remove: "touch planted" } } });
    git(home, "checkout", "-q", "a6g/next");
    write(file, { "one-abcde.json": { ...record, rules: evil } });
    const left = await takeDown(place, null, what.name);
    assert.match("why" in left ? left.why : "", /release\.json says nothing of previews any more/);
    await host.close();
  });

  test("is never at production's address", async () => {
    const { host, place, what, rules, production } = await made();
    const wrong = await putUp(place, rules, production, what, { answerMin: 0.02 });
    assert.ok(!wrong.ok && /which is production's address/.test(wrong.why), JSON.stringify(wrong));
    // By whichever of its three addresses is given.
    const asks = "touch asked";
    for (const [at, real] of [
      ["https://shown.example.com/x", { ...production, name: "Shop", health: asks, shows: "https://shown.example.com/version" }],
      ["https://shop.example.com", { ...production, name: "shop.example.com", health: asks, shows: null }],
    ] as const) {
      const there = await putUp(place, { ...rules, make: `echo ${at}` }, real as typeof production, what, { answerMin: 0.02 });
      assert.ok(!there.ok && there.why.includes(`${at}, which is production's address`), JSON.stringify(there));
    }
    await host.close();
  });
});
