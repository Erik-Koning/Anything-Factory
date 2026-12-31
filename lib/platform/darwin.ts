// macOS: launchd, the Keychain, osascript and open.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Held, Job, Platform } from "./types.ts";

const plistOf = (label: string): string => join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
const domain = (): string => `gui/${process.getuid?.()}`;

const plistText = (job: Job): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${job.label}</string>
  <key>ProgramArguments</key>
  <array>${job.command.map((word) => `<string>${word}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${job.cwd}</string>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(job.env)
    .map(([name, value]) => `<key>${name}</key><string>${value}</string>`)
    .join("")}</dict>
  <key>StartInterval</key><integer>${job.everySeconds}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${job.log}</string>
  <key>StandardErrorPath</key><string>${job.log}</string>
</dict>
</plist>
`;

function installJob(job: Job): string | null {
  const plist = plistOf(job.label);
  mkdirSync(dirname(plist), { recursive: true });
  writeFileSync(plist, plistText(job));
  spawnSync("launchctl", ["bootout", `${domain()}/${job.label}`], { stdio: "ignore" });
  // Right after a bootout, launchd can still be tearing the job down and refuse it ("5: Input/output error").
  let loaded = spawnSync("launchctl", ["bootstrap", domain(), plist], { encoding: "utf8" });
  for (let tries = 0; loaded.status !== 0 && tries < 5; tries++) {
    spawnSync("sleep", ["1"]);
    loaded = spawnSync("launchctl", ["bootstrap", domain(), plist], { encoding: "utf8" });
  }
  return loaded.status === 0 ? null : `launchctl couldn't load ${plist}: ${loaded.stderr.trim()}`;
}

function readSecret(service: string, account: string): string | null {
  const result = spawnSync("security", ["find-generic-password", "-s", service, "-a", account, "-w"], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

// Why the Keychain can't be read by this process. 44 is security's word for an item that isn't there, and it's also what
// it ends with once the login session the process began in is over: there it says first that it couldn't search at all.
// A process of an ended session never reads the Keychain again, whoever signs in after. What security prints goes nowhere:
// only its status and its own errors are read.
const NO_SUCH_ITEM = 44;
function secretTrouble(service: string, account: string): string | null {
  const result = spawnSync("security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (result.status === 0) return null;
  const said = (result.stderr ?? "").trim().split("\n").filter(Boolean);
  if (result.status === NO_SUCH_ITEM && !said.some((line) => line.includes("SearchCreate"))) return null;
  return result.error?.message ?? said[0] ?? `security ended with ${result.status ?? result.signal}`;
}

// The ports programs of this Mac listen on now, whoever's they are; null when it doesn't say.
function listening(): number[] | null {
  const listed = spawnSync("/usr/sbin/netstat", ["-anp", "tcp"], { encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  if (listed.status !== 0) return null;
  const ports = listed.stdout.split("\n").flatMap((line) => /^tcp\S*\s+\d+\s+\d+\s+\S+\.(\d+)\s.*\bLISTEN\b/.exec(line)?.[1] ?? []);
  return [...new Set(ports.map(Number))];
}
// Any host, and nothing of this Mac's: no socket but its own and the one names are looked up through, and no port that
// another program had when it started ("localhost" is each of this Mac's own addresses). Ports that are free then are
// left to it: a build's own parts talk to each other on them, and nobody can say beforehand on which.
function openTo(copy: string, ports: number[]): string[] {
  const taken = listening();
  const local = (list: number[]): string => list.map((port) => `(remote tcp "localhost:${port}")`).join(" ");
  const theirs = taken?.filter((port) => !ports.includes(port)) ?? [];
  return [
    "(deny network-outbound (remote unix-socket))",
    `(allow network-outbound (literal "/private/var/run/mDNSResponder") (subpath ${JSON.stringify(copy)}))`,
    '(deny network-outbound (remote udp "localhost:*"))',
    '(allow network-outbound (remote udp "localhost:53"))',
    ...(taken === null ? ['(deny network-outbound (remote tcp "localhost:*"))'] : theirs.length ? [`(deny network-outbound ${local(theirs)})`] : []),
    ...(ports.length ? [`(allow network-outbound ${local(ports)})`] : []),
  ];
}
// Where programs keep what's nobody else's to read: every job's temporary files, a Homebrew database's own, other disks.
const APART = ["/private/tmp", "/private/var/tmp", "/private/var/folders", "/opt/homebrew/var", "/usr/local/var", "/Volumes", "/Library/Keychains"];

// What a command may do to this machine, as macOS's sandbox puts it: read the system and its tools, and nothing else of
// the person's home, nor another job's temporary files; write in its copy; and no network. The last rule that matches
// wins, but a rule for one act (file-read-data) goes before one for all of its kind (file-read*), so what's given back
// is named as it was taken. One thing no rule here stops: any program may read what another was started with, its
// environment too (lib/release/keys.ts).
export function sandboxProfile({ copy, home, reads, open = false, ports = [], proxyPort }: Held): string {
  const q = (path: string): string => JSON.stringify(path);
  const under = (paths: string[]): string => paths.map((path) => `(subpath ${q(path)})`).join(" ");
  // The folders the copy is in, themselves and not what's in them: without them a program can't say where it is.
  const above = copy.split("/").flatMap((_, i, parts) => (i > 0 && i < parts.length - 1 ? [parts.slice(0, i + 1).join("/")] : []));
  return [
    "(version 1)",
    "(allow default)",
    ...(open ? openTo(copy, ports) : ["(deny network*)"]),
    ...(proxyPort ? [`(allow network-outbound (remote ip "localhost:${proxyPort}"))`] : []),
    // It stops what it started and nothing else of the person's.
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny file-write*)",
    `(allow file-write* (subpath ${q(copy)}) (literal "/dev/null") (literal "/dev/tty") (literal "/dev/stdout") (literal "/dev/stderr"))`,
    `(deny file-read-data ${under([home, ...APART])})`,
    `(allow file-read* file-read-data ${under([...reads, copy])} ${above.map((path) => `(literal ${q(path)})`).join(" ")})`,
    '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.SecurityServer"))',
    // What the person copied last.
    '(deny mach-lookup (global-name "com.apple.pasteboard.1"))',
    // Nor ask an app to do it instead, nor launchd.
    "(deny appleevent-send)",
    "(deny job-creation)",
    '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))',
  ].join("\n");
}

export const darwin: Platform = {
  here: "this Mac",
  vault: "Keychain",
  vaultFailed: "security add-generic-password failed",
  schedules: {
    name: "launchd",
    installed: (label) => existsSync(plistOf(label)),
    loaded: (label) => spawnSync("launchctl", ["print", `${domain()}/${label}`], { stdio: "ignore" }).status === 0,
    install: installJob,
    remove: (label) => {
      spawnSync("launchctl", ["bootout", `${domain()}/${label}`], { stdio: "ignore" });
      rmSync(plistOf(label), { force: true });
    },
    caution: () => null,
  },
  secrets: {
    read: readSecret,
    trouble: secretTrouble,
    has: (service, account) => spawnSync("security", ["find-generic-password", "-s", service, "-a", account], { stdio: "ignore" }).status === 0,
    // Through security's interactive mode, so the secret never appears in a process's arguments.
    store: (service, account, label, secret) => {
      if (!/^[\w.-]+$/.test(secret)) return false;
      spawnSync("security", ["-i"], {
        input: `add-generic-password -U -s ${service} -a ${account} -l "${label}" -w ${secret}\n`,
        stdio: ["pipe", "ignore", "ignore"],
      });
      return readSecret(service, account) === secret;
    },
    forget: (service, account) => {
      spawnSync("security", ["delete-generic-password", "-s", service, "-a", account], { stdio: "ignore" });
    },
    caution: () => null,
  },
  notify: (title, text) => {
    const clean = (s: string) => String(s).replaceAll('"', "'");
    spawnSync("osascript", ["-e", `display notification "${clean(text)}" with title "${clean(title)}"`], { stdio: "ignore" });
  },
  openUrl: (url) => {
    spawnSync("open", [url], { stdio: "ignore" });
  },
  dockerApps: [
    { app: "Docker", bin: "/Applications/Docker.app/Contents/Resources/bin", sockets: [".docker/run/docker.sock", "/var/run/docker.sock"] },
    { app: "Rancher Desktop", bin: join(homedir(), ".rd", "bin"), sockets: [".rd/docker.sock"] },
    { app: "OrbStack", bin: join(homedir(), ".orbstack", "bin"), sockets: [".orbstack/run/docker.sock"] },
  ].filter(({ app }) => existsSync(join("/Applications", `${app}.app`))),
  startApp: (app) => {
    spawnSync("open", ["-a", app], { stdio: "ignore" });
  },
  engineCommand: () => null,
  cannotStart: () => null,
  nodePaths: ["/opt/homebrew/bin/node", "/usr/local/bin/node"],
  binFolders: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"],
  t3Service: () => {
    const file = plistOf("com.t3tools.t3code.service");
    const installed = existsSync(file);
    return {
      kind: "launchd job",
      file,
      installed,
      path: installed ? (spawnSync("plutil", ["-extract", "EnvironmentVariables.PATH", "raw", file], { encoding: "utf8" }).stdout ?? "").trim() : "",
      without: "launchd's default one",
    };
  },
  hold: (command, to) => ({ argv: ["/usr/bin/sandbox-exec", "-p", sandboxProfile(to), "/bin/sh", "-c", command] }),
  // launchd takes in every process whose parent has ended.
  mayBeLeft: (parent) => parent === 1,
  startedWith: (pid) =>
    spawnSync("/bin/ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 5000, maxBuffer: 16 * 1024 * 1024 }).stdout ?? "",
  listeningOn(port) {
    const lsof = (...args: string[]): string[] =>
      (spawnSync("/usr/sbin/lsof", ["-w", "-nP", ...args], { encoding: "utf8", timeout: 10_000 }).stdout ?? "").split("\n");
    const found: { pid: number; name: string; folder: string }[] = [];
    for (const line of lsof(`-iTCP:${port}`, "-sTCP:LISTEN", "-Fpc"))
      if (line.startsWith("p")) found.push({ pid: Number(line.slice(1)), name: "", folder: "" });
      else if (line.startsWith("c")) Object.assign(found.at(-1) ?? {}, { name: line.slice(1) });
    return found.map((one) => ({
      ...one,
      folder:
        lsof("-a", "-d", "cwd", "-p", String(one.pid), "-Fn")
          .find((line) => line.startsWith("n"))
          ?.slice(1) ?? "",
    }));
  },
  workingIn(folder) {
    const user = String(process.getuid?.() ?? "");
    const listed = spawnSync("/usr/sbin/lsof", ["-w", "-a", "-d", "cwd", "-u", user, "-Fpn"], { encoding: "utf8", timeout: 10_000 });
    let pid = 0;
    return (listed.stdout ?? "").split("\n").flatMap((line) => {
      if (line.startsWith("p")) pid = Number(line.slice(1));
      return line === `n${folder}` || line.startsWith(`n${folder}/`) ? [pid] : [];
    });
  },
};
