// The two systems behind lib/platform/. macOS: what's written and run is what it always was. Linux: the same commands
// against stand-ins for systemctl, loginctl, secret-tool and the rest, so it's tested on a Mac too.
import { a6g, baseTeam, git, guardAll, bash, machine, makeRepo, ROOT, sourceCopy, tmp, tool, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { serviceText, timerText } from "../lib/platform/linux.ts";

const script = (dir: string, name: string, text: string): void => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`);
  chmodSync(join(dir, name), 0o755);
};
// A machine whose factory is this checkout, linked in as the current version, and a log of what the stand-ins were
// asked.
function linked(system: "darwin" | "linux") {
  const m = machine();
  mkdirSync(m.a6gHome, { recursive: true });
  spawnSync("ln", ["-s", ROOT, join(m.a6gHome, "current")]);
  const calls = join(m.root, "calls");
  writeFileSync(calls, "");
  for (const name of ["launchctl", "systemctl", "loginctl", "notify-send", "xdg-open", "open", "osascript"])
    script(m.bin, name, `echo "${name} $*" >> "${calls}"; exit 0`);
  const env = { ...m.env, A6G_PLATFORM: system };
  return { ...m, env, calls: () => readFileSync(calls, "utf8"), run: (...args: string[]) => a6g(args, { env }) };
}
// A stand-in for secret-tool that keeps items in a folder, by service and account.
const KEYRING = (dir: string) => `
word() { n=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$n" ] && echo "$2" && return; shift; done; }
file="${dir}/$(word service "$@").$(word account "$@")"
case "$1" in
  store) cat > "$file" ;;
  lookup) [ -f "$file" ] || exit 1; cat "$file" ;;
  clear) rm -f "$file" ;;
  *) exit 2 ;;
esac`;

describe("macOS, behind the interface", () => {
  test("a Keychain that can't be read isn't one with nothing in it", () => {
    const m = linked("darwin");
    // Its bin links to the tests' own stand-ins, so this one goes in a folder ahead of it.
    const bin = tmp("a6g-security-");
    const its: NodeJS.ProcessEnv = m.env;
    const env = { ...process.env, ...its, PATH: `${bin}:${its.PATH}` };
    const said = (answer: string): string => {
      script(bin, "security", answer);
      const code = `import { platform } from ${JSON.stringify(join(ROOT, "lib", "platform", "index.ts"))};
        const s = platform.secrets; console.log(s.read("a6g-x", "me"), s.has("a6g-x", "me"), s.trouble("a6g-x", "me"));`;
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      return result.stdout.trim();
    };
    assert.equal(said("echo s3cret"), "s3cret true null");
    assert.equal(said('echo "security: The specified item could not be found in the keychain." >&2; exit 44'), "null false null");
    // The login session it began in is over: the same status, as macOS 27 gave it. Then a Keychain that's locked, and a
    // system that only fails.
    const over = "security: SecKeychainSearchCreateFromAttributes: One or more parameters passed to a function were not valid.";
    assert.equal(
      said(`echo "${over}" >&2; echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2; exit 44`),
      `null false ${over}`
    );
    assert.equal(said('echo "security: User interaction is not allowed." >&2; exit 36'), "null false security: User interaction is not allowed.");
    assert.equal(said("exit 1"), "null false security ended with 1");
  });

  test("watchdog install writes the plist it always did, and remove takes it away", async () => {
    const m = linked("darwin");
    const done = await m.run("watchdog", "install");
    assert.equal(done.code, 0, done.out);
    const entry = join(m.a6gHome, "current", "bin", "a6g.ts");
    assert.match(
      done.out,
      /^a6g: watchdog installed \(ca\.a6g\.watchdog, every minute for controls and every 5 for the rest, runs .*\/current\/bin\/a6g\.ts\)$/m
    );
    const file = join(m.home, "Library", "LaunchAgents", "ca.a6g.watchdog.plist");
    const text = readFileSync(file, "utf8");
    const path = /<key>PATH<\/key><string>([^<]*)</.exec(text)?.[1] ?? "";
    assert.ok(path.startsWith(`${m.bin}:${join(m.home, ".local/bin")}:`), path);
    assert.ok(path.endsWith("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"), path);
    // Byte for byte what the watchdog wrote before it went through lib/platform/.
    assert.equal(
      text,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>ca.a6g.watchdog</string>
  <key>ProgramArguments</key>
  <array><string>${join(m.bin, "node")}</string><string>${entry}</string><string>watchdog</string><string>run</string></array>
  <key>WorkingDirectory</key><string>${m.a6gHome}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${path}</string><key>A6G_HOME</key><string>${m.a6gHome}</string><key>NODE_COMPILE_CACHE</key><string>${join(m.a6gHome, "current", ".cache")}</string><key>A6G_NODE_CACHE</key><string>1</string><key>A6G_LAUNCHD</key><string>1</string></dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${join(m.a6gHome, "watchdog.launchd.log")}</string>
  <key>StandardErrorPath</key><string>${join(m.a6gHome, "watchdog.launchd.log")}</string>
</dict>
</plist>
`
    );
    const domain = `gui/${process.getuid?.()}`;
    assert.equal(m.calls(), `launchctl bootout ${domain}/ca.a6g.watchdog\nlaunchctl bootstrap ${domain} ${file}\n`);
    const removed = await m.run("watchdog", "remove");
    assert.equal(removed.out, "a6g: watchdog removed\n");
    assert.ok(!existsSync(file));
  });
});

describe("Linux", () => {
  const units = (m: { home: string }) => join(m.home, ".config", "systemd", "user");

  test("watchdog install writes a timer and its service, enables it, and remove takes both away", async () => {
    const m = linked("linux");
    const done = await m.run("watchdog", "install");
    assert.equal(done.code, 0, done.out);
    assert.match(done.out, /^a6g: watchdog installed \(ca\.a6g\.watchdog/m);
    const service = readFileSync(join(units(m), "ca.a6g.watchdog.service"), "utf8");
    assert.match(service, /^Type=oneshot$/m);
    assert.ok(service.includes(`ExecStart="${join(m.bin, "node")}" "${join(m.a6gHome, "current", "bin", "a6g.ts")}" "watchdog" "run"\n`), service);
    assert.match(service, /^Environment="A6G_LAUNCHD=1"$/m);
    assert.match(service, /^KillMode=process$/m);
    assert.ok(service.includes(`StandardOutput=append:${join(m.a6gHome, "watchdog.systemd.log")}\n`));
    assert.match(readFileSync(join(units(m), "ca.a6g.watchdog.timer"), "utf8"), /^OnUnitActiveSec=60$/m);
    assert.equal(
      m.calls(),
      "systemctl --user daemon-reload\nsystemctl --user enable ca.a6g.watchdog.timer\nsystemctl --user restart ca.a6g.watchdog.timer\n"
    );
    assert.equal((await m.run("watchdog", "remove")).out, "a6g: watchdog removed\n");
    assert.ok(!existsSync(join(units(m), "ca.a6g.watchdog.timer")) && !existsSync(join(units(m), "ca.a6g.watchdog.service")));
    assert.ok(!existsSync(join(m.home, "Library")), "nothing of macOS's");
  });

  test("a systemd that refuses says so, and the install fails", async () => {
    const m = linked("linux");
    script(m.bin, "systemctl", 'echo "Failed to connect to bus: No medium found" >&2; exit 1');
    const done = await m.run("watchdog", "install");
    assert.equal(done.code, 2);
    assert.match(done.out, /systemctl --user daemon-reload failed: Failed to connect to bus: No medium found/);
  });

  test("what a unit file reads specially is escaped", () => {
    const job = { label: "x", command: ["/opt/a b/node", 'say "hi" $HOME 100%'], cwd: "/a%b", env: { V: 'q"\\%' }, everySeconds: 5, log: "/l%g" };
    const text = serviceText(job);
    assert.ok(text.includes('ExecStart="/opt/a b/node" "say \\"hi\\" $$HOME 100%%"\n'), text);
    assert.ok(text.includes('Environment="V=q\\"\\\\%%"\n') && text.includes("WorkingDirectory=/a%%b\n") && text.includes("append:/l%%g\n"), text);
    assert.match(timerText(job), /^OnUnitActiveSec=5$/m);
  });

  test("self-install points an installed watchdog at the new version", async () => {
    const m = linked("linux");
    rmSync(join(m.a6gHome, "current"));
    write(units(m), { "ca.a6g.watchdog.timer": "[Timer]\n" });
    const installed = spawnSync(process.execPath, [join(sourceCopy(), "bin", "a6g.ts"), "self-install"], {
      env: { ...process.env, ...m.env },
      encoding: "utf8",
    });
    assert.equal(installed.status, 0, installed.stdout + installed.stderr);
    assert.match(installed.stdout, /^a6g: watchdog installed/m);
    assert.match(readFileSync(join(units(m), "ca.a6g.watchdog.timer"), "utf8"), /OnUnitActiveSec=60/);
  });

  test("doctor speaks of systemd, reads the PATH T3 Code's agents get, and says what would stop the watchdog", async () => {
    const m = linked("linux");
    const shell = join(m.bin, "login-shell");
    script(m.bin, "login-shell", `printf '\\n%s' "${m.bin}:${join(m.home, ".local", "bin")}"`);
    script(m.bin, "systemctl", 'case "$*" in *show-environment*) echo "PATH=/usr/bin:/bin" ;; *is-active*) exit 0 ;; esac');
    script(m.bin, "loginctl", "echo no");
    mkdirSync(join(m.home, ".local", "bin"), { recursive: true });
    spawnSync("ln", ["-s", join(ROOT, "bin", "a6g.ts"), join(m.home, ".local", "bin", "a6g")]);
    const doctor = async () => (await a6g(["doctor"], { env: { ...m.env, SHELL: shell } })).out;
    assert.match(await doctor(), /^warn {2}T3 Code's service isn't a systemd user unit here \(.*\/\.config\/systemd\/user\/t3code\.service\)/m);
    write(units(m), { "t3code.service": "[Service]\n" });
    const said = await doctor();
    assert.match(said, /^ok {4}agents can run a6g/m);
    assert.match(said, /^ok {4}the hooks run .*\/bin\/node, which runs TypeScript/m);
    assert.match(said, /^ok {4}the watchdog is loaded \(ca\.a6g\.watchdog\)/m);
    assert.match(said, /^warn {2}the watchdog and T3 Code stop when you sign out of this machine, .*loginctl enable-linger/m);
    assert.doesNotMatch(said, /Mac|Keychain|launchd/);
  });

  // Reads and writes the store in a process of its own, as the platform is chosen when it's loaded.
  const toRun = (code: string): string[] => [
    "--input-type=module",
    "-e",
    `import { platform } from ${JSON.stringify(join(ROOT, "lib", "platform", "index.ts"))};\nconst s = platform.secrets;\n${code}`,
  ];
  const storing = (env: NodeJS.ProcessEnv, code: string): Promise<string> =>
    new Promise((done) => {
      const child = spawn(process.execPath, toRun(code), { env: { ...process.env, ...env } });
      let out = "";
      child.stdout.on("data", (chunk) => (out += String(chunk)));
      child.stderr.on("data", (chunk) => (out += String(chunk)));
      child.on("close", () => done(out.trim()));
    });
  const store = (env: NodeJS.ProcessEnv, code: string): string => {
    const result = spawnSync(process.execPath, toRun(code), { env: { ...process.env, ...env }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };

  test("a secret goes in the keyring where one answers, and in the encrypted file where none does", () => {
    const m = linked("linux");
    const kept = tmp("a6g-keyring-");
    script(m.bin, "secret-tool", KEYRING(kept));
    assert.equal(
      store(m.env, `console.log(s.store("a6g-x", "me", "A key", "s3cret-one"), s.read("a6g-x", "me"), s.has("a6g-x", "you"), s.caution())`),
      "true s3cret-one false null"
    );
    assert.equal(readFileSync(join(kept, "a6g-x.me"), "utf8"), "s3cret-one");
    const file = join(m.a6gHome, "secrets.enc");
    assert.ok(!existsSync(file), "nothing in a file");

    // The keyring goes (nobody signed in at the desktop): the next one is kept in the file, and says what that's worth.
    script(m.bin, "secret-tool", 'echo "Cannot autolaunch D-Bus" >&2; exit 1');
    assert.equal(store(m.env, `console.log(s.store("a6g-y", "me", "A key", "s3cret-two"), s.read("a6g-y", "me"))`), "true s3cret-two");
    const key = join(m.home, ".config", "anything-factory", "secrets.key");
    for (const path of [file, key]) assert.equal(statSync(path).mode & 0o777, 0o600, path);
    assert.ok(!readFileSync(file, "utf8").includes("s3cret-two"));
    assert.match(
      store(m.env, "console.log(s.caution())"),
      /^1 of the factory's keys is in .*secrets\.enc, encrypted with .*secrets\.key.*not from a program that runs as you$/
    );
    // Without its key the file is no use, and reads as nothing kept.
    const moved = readFileSync(key, "utf8");
    rmSync(key);
    assert.equal(store(m.env, `console.log(s.read("a6g-y", "me"))`), "null");
    writeFileSync(key, moved);
    assert.equal(store(m.env, `s.forget("a6g-y", "me"); console.log(s.has("a6g-y", "me"))`), "false");
    assert.ok(!existsSync(file));
  });

  test("many kept at the same moment are all kept", async () => {
    const m = linked("linux");
    script(m.bin, "secret-tool", "exit 1");
    const names = Array.from({ length: 8 }, (_, i) => `k${i}`);
    const at = Date.now() + 1500;
    const all = await Promise.all(
      names.map((name) => storing(m.env, `while (Date.now() < ${at}); console.log(s.store("a6g-x", "${name}", "l", "v-${name}"))`))
    );
    assert.deepEqual(
      all,
      names.map(() => "true")
    );
    assert.equal(store(m.env, `console.log(${JSON.stringify(names)}.map((n) => s.read("a6g-x", n)).join())`), names.map((n) => `v-${n}`).join());
  });

  test("a file its key doesn't open is never written over, and says what to do", () => {
    const m = linked("linux");
    script(m.bin, "secret-tool", "exit 1");
    const [file, key] = [join(m.a6gHome, "secrets.enc"), join(m.home, ".config", "anything-factory", "secrets.key")];
    assert.equal(store(m.env, `console.log(s.store("a6g-email", "me", "l", "one"))`), "true");
    const [was, its] = [readFileSync(file, "utf8"), readFileSync(key, "utf8")];
    for (const now of [null, "", `${Buffer.alloc(32, 7).toString("base64")}\n`]) {
      if (now === null) rmSync(key);
      else writeFileSync(key, now);
      const said = store(
        m.env,
        `console.log(s.store("a6g-x", "me", "l", "two"), s.read("a6g-email", "me")); s.forget("a6g-email", "me"); console.log(platform.vaultFailed); console.log(s.caution())`
      );
      assert.match(said, /^false null\n(.*secrets\.enc doesn't open with .*secrets\.key, so nothing is kept in it: put that key back.*)\n\1$/, `${now}`);
      assert.equal(readFileSync(file, "utf8"), was);
      assert.equal(existsSync(key) ? readFileSync(key, "utf8") : null, now, "and no key is made in place of the one it needs");
    }
    writeFileSync(key, its);
    assert.equal(store(m.env, `console.log(s.store("a6g-x", "me", "l", "two"), s.read("a6g-email", "me"))`), "true one");
  });

  test("a step sees none of the places where this machine's programs listen", () => {
    const m = linked("linux");
    script(m.bin, "bwrap", "exit 0");
    const held = (open: boolean): string[] =>
      JSON.parse(
        store(
          m.env,
          `const { linux } = await import(${JSON.stringify(join(ROOT, "lib", "platform", "linux.ts"))});\nconsole.log(JSON.stringify(linux.hold("true", { copy: "/tmp/copy", home: "/home/me", reads: ["/home/me/tools"], open: ${open} }).argv))`
        )
      ) as string[];
    for (const open of [false, true]) {
      const argv = held(open);
      const at = (...words: string[]): number => argv.findIndex((_, i) => words.every((word, j) => argv[i + j] === word));
      // /tmp and /var/run as they are on the machine this runs on: a link leads to one that's covered already.
      for (const dir of ["/run", "/var/run", "/tmp", "/var/tmp"].filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory()))
        assert.ok(at("--tmpfs", dir) > at("--ro-bind", "/", "/"), `${dir}: ${argv.join(" ")}`);
      assert.ok(at("--bind", "/tmp/copy", "/tmp/copy") > at("--tmpfs", "/home/me"), "what it's given comes after");
      assert.equal(argv.includes("--share-net"), open);
    }
  });

  test("starting Docker: a rootless engine is started, and one of the system's says what only root can do", () => {
    const m = linked("linux");
    const uid = process.getuid?.();
    const say = (host: string) =>
      spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { startEngine } from ${JSON.stringify(join(ROOT, "lib", "docker.ts"))};\nconsole.log(startEngine({ host: ${JSON.stringify(host)}, context: null }));`,
        ],
        { env: { ...process.env, ...m.env }, encoding: "utf8" }
      ).stdout.trim();
    assert.match(say(`unix:///run/user/${uid}/docker.sock`), /; starting it \(systemctl --user start docker\)$/);
    assert.match(say("unix:///var/run/docker.sock"), /it's a service of the system's: have it start at boot \(sudo systemctl enable --now docker\)$/);
    assert.match(say("tcp://10.0.0.2:2375"), /the watchdog doesn't know how to start it/);
  });
});

test("the guard keeps agents from Linux's services and keys as it does from macOS's", async () => {
  const home = makeRepo(baseTeam());
  git(home, "status");
  const on = { env: { A6G_PLATFORM: "linux" } };
  assert.deepEqual(
    await guardAll([
      ...[
        "systemctl --user stop ca.a6g.watchdog.timer",
        "systemd-run --user a6g pause",
        "loginctl disable-linger",
        "secret-tool lookup service a6g-email account me",
        "rm -rf /home/someone",
      ].map((command) => bash(home, "builder", command, "refuse", on)),
      tool(home, "builder", "Read", { file_path: "/home/someone/.config/anything-factory/secrets.key" }, "refuse", on),
      tool(home, "planner", "Read", { file_path: "/home/someone/.a6g/secrets.enc" }, "refuse", on),
      bash(home, "builder", "rm -rf /home/someone/app/dist", "allow", on),
    ]),
    []
  );
});

test("on a Mac those are a project's own words, and none is refused that wasn't before", async () => {
  const home = makeRepo(baseTeam(), { "config/secrets.enc": "x" });
  assert.deepEqual(
    await guardAll([
      ...[
        "cat config/secrets.enc",
        "rm -rf /home/node",
        "rm -rf /home/node/app-cache/",
        "docker compose exec app rm -rf /root",
        "loginctl list-sessions",
        "systemd-run --version",
        "secret-tool lookup a b",
      ].map((command) => bash(home, "builder", command, "allow")),
      tool(home, "builder", "Read", { file_path: join(home, "config/secrets.enc") }, "allow"),
      bash(home, "builder", "rm -rf /Users/someone", "refuse"),
      bash(home, "builder", "systemctl stop x", "refuse"),
    ]),
    []
  );
});

test("nothing outside lib/platform asks which system this is", () => {
  // git grep exits 1 when nothing matches.
  const found = spawnSync(
    "git",
    ["grep", "-lE", 'process\\.platform|LaunchAgents|launchctl"|"osascript"|find-generic-password', "--", "lib", "bin", "plugin"],
    {
      cwd: ROOT,
      encoding: "utf8",
    }
  );
  assert.ok(found.status === 0 || found.status === 1, found.stderr);
  assert.deepEqual(
    found.stdout
      .split("\n")
      .filter(Boolean)
      .filter((file) => dirname(file) !== "lib/platform"),
    []
  );
});
