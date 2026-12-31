// Linux: systemd's user units, the desktop's keyring (secret-tool) or an encrypted file, notify-send and xdg-open.
// Everything here runs as the user, never as root.
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { alone } from "../lock.ts";
import { A6G_HOME } from "../paths.ts";
import { which } from "../util.ts";
import type { Command, DockerApp, Job, Platform, T3Service } from "./types.ts";

const configHome = (): string => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");

// Where a process works (cwd), or the file it runs (exe): "" for one that has ended, or is somebody else's.
function linkOf(pid: number, what: "cwd" | "exe"): string {
  try {
    return readlinkSync(`/proc/${pid}/${what}`).replace(/ \(deleted\)$/, "");
  } catch {
    return "";
  }
}

// --- Schedules: a timer and the service it starts.

const unitFile = (name: string): string => join(configHome(), "systemd", "user", name);
const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { encoding: "utf8" });

// A word of a unit file: % starts a specifier there, and \ and " are escaped inside quotes.
const quoted = (value: string): string => `"${value.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

export const serviceText = (job: Job): string => `[Unit]
Description=Anything Factory: ${job.label}

[Service]
Type=oneshot
WorkingDirectory=${job.cwd.replaceAll("%", "%%")}
${Object.entries(job.env)
  .map(([name, value]) => `Environment=${quoted(`${name}=${value}`)}`)
  .join("\n")}
ExecStart=${job.command.map((word) => quoted(word).replaceAll("$", "$$$$")).join(" ")}
StandardOutput=append:${job.log.replaceAll("%", "%%")}
StandardError=append:${job.log.replaceAll("%", "%%")}
# What a run starts and leaves (a check in the background, a Docker engine) outlives it.
KillMode=process
`;
// Every so many seconds from the last start. One still going isn't started twice: the next follows it.
export const timerText = (job: Job): string => `[Unit]
Description=Anything Factory: ${job.label}, every ${job.everySeconds} seconds

[Timer]
OnActiveSec=1
OnUnitActiveSec=${job.everySeconds}
AccuracySec=1

[Install]
WantedBy=timers.target
`;

function installJob(job: Job): string | null {
  const timer = `${job.label}.timer`;
  mkdirSync(dirname(unitFile(timer)), { recursive: true });
  writeFileSync(unitFile(`${job.label}.service`), serviceText(job));
  writeFileSync(unitFile(timer), timerText(job));
  // restart: a timer already running takes its new text only then.
  for (const args of [["daemon-reload"], ["enable", timer], ["restart", timer]]) {
    const result = systemctl(...args);
    if (result.status !== 0)
      return `systemctl --user ${args.join(" ")} failed: ${(result.error?.message ?? result.stderr ?? "").trim().split("\n")[0] ?? ""}`;
  }
  return null;
}

// --- Secrets. The desktop's keyring where there is one that answers, else a file of the factory's own.

// A keyring that's locked with nobody at the desktop can wait on a prompt for ever.
const KEYRING_MS = 10_000;
const keyring = (args: string[], input?: string): string | null => {
  const result = spawnSync("secret-tool", args, { encoding: "utf8", timeout: KEYRING_MS, ...(input === undefined ? {} : { input }) });
  return result.status === 0 ? (result.stdout ?? "") : null;
};

// The file, and the key it's encrypted with, kept apart: a copy of ~/.a6g (a backup, a run folder sent to someone)
// doesn't open without the other. It isn't more than that: a program running as the operator reads both.
export const SECRETS_FILE = join(A6G_HOME, "secrets.enc");
export const secretsKeyFile = (): string => join(configHome(), "anything-factory", "secrets.key");
type Kept = Record<string, string>;

function writePrivate(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, file);
}
const keyIn = (file: string): Buffer => Buffer.from(readFileSync(file, "utf8").trim(), "base64");
// The key, made the first time something is kept. Only ever called with nothing in the file that another one closed.
function fileKey(): Buffer {
  const file = secretsKeyFile();
  if (existsSync(file)) return keyIn(file);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${randomBytes(32).toString("base64")}\n`, { mode: 0o600, flag: "wx" });
  return keyIn(file);
}
// What's in the file; null when there is one and it doesn't open, which is never the same as an empty one: its key may
// only be unreadable for now, and what's written over is gone.
function readFile(): Kept | null {
  if (!existsSync(SECRETS_FILE)) return {};
  try {
    const key = keyIn(secretsKeyFile());
    const [iv, tag, sealed] = readFileSync(SECRETS_FILE, "utf8")
      .trim()
      .split(".")
      .map((part) => Buffer.from(part, "base64"));
    if (!iv || !tag || !sealed) return null;
    const open = createDecipheriv("aes-256-gcm", key, iv).setAuthTag(tag);
    return JSON.parse(Buffer.concat([open.update(sealed), open.final()]).toString("utf8")) as Kept;
  } catch {
    return null;
  }
}
function saveFile(kept: Kept): void {
  if (!Object.keys(kept).length) return rmSync(SECRETS_FILE, { force: true });
  const key = fileKey();
  const iv = randomBytes(12);
  const seal = createCipheriv("aes-256-gcm", key, iv);
  const sealed = Buffer.concat([seal.update(JSON.stringify(kept), "utf8"), seal.final()]);
  writePrivate(SECRETS_FILE, `${[iv, seal.getAuthTag(), sealed].map((part) => part.toString("base64")).join(".")}\n`);
}

const itemOf = (service: string, account: string): string => `${service}/${account}`;
const attributes = (service: string, account: string): string[] => ["service", service, "account", account];
// Changes the file, one process at a time; false when it can't be changed without losing what's in it.
const changeFile = (change: (kept: Kept) => Kept): boolean =>
  alone(`${SECRETS_FILE}.lock`, () => {
    const kept = readFile();
    if (!kept) return false;
    saveFile(change(kept));
    return true;
  });
const dropFromFile = (service: string, account: string): void => {
  const item = itemOf(service, account);
  if (readFile()?.[item] !== undefined) changeFile(({ [item]: _, ...rest }) => rest);
};
const CLOSED = (): string =>
  `${SECRETS_FILE} doesn't open with ${secretsKeyFile()}, so nothing is kept in it: put that key back, or remove both files and give the factory its keys again`;
const read = (service: string, account: string): string | null =>
  readFile()?.[itemOf(service, account)] ?? (keyring(["lookup", ...attributes(service, account)])?.trim() || null);

// --- What T3 Code's agents get. Its unit sets no PATH: its server takes the user manager's, with the login shell's
// first (T3 Code's os-jank.ts).

function t3Service(): T3Service {
  const file = unitFile("t3code.service");
  const installed = existsSync(file);
  let path = "";
  if (installed) {
    const shell = spawnSync(process.env.SHELL || userInfo().shell || "/bin/sh", ["-ilc", 'printf "\\n%s" "$PATH"'], {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const manager = /^PATH=(.*)$/m.exec(systemctl("show-environment").stdout ?? "")?.[1] ?? "";
    path = [(shell.stdout ?? "").split("\n").pop() ?? "", manager].filter(Boolean).join(":");
  }
  return { kind: "systemd user unit", file, installed, path, without: "systemd's default one" };
}

// --- Docker. An engine that's a service of the system's is root's to start, so the operator has it start at boot.

const uid = (): number => process.getuid?.() ?? 0;
const dockerApps: DockerApp[] = [
  { app: "Docker Desktop", bin: "/opt/docker-desktop/bin", sockets: [".docker/desktop/docker.sock"] },
  { app: "Rancher Desktop", bin: join(homedir(), ".rd", "bin"), sockets: [".rd/docker.sock"] },
].filter(({ bin }) => existsSync(bin));
const APP_COMMAND: Record<string, Command> = {
  "Docker Desktop": { command: "systemctl", args: ["--user", "start", "docker-desktop"] },
  "Rancher Desktop": { command: join(homedir(), ".rd", "bin", "rdctl"), args: ["start"] },
};

const ownFolder = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
const kept = (file: string): string[] => {
  try {
    const real = realpathSync(file);
    return real.startsWith("/run/") ? ["--ro-bind", real, real] : [];
  } catch {
    return [];
  }
};

export const linux: Platform = {
  here: "this machine",
  vault: "secret store",
  get vaultFailed() {
    return readFile() ? "neither secret-tool nor a file in ~/.a6g took it" : CLOSED();
  },
  schedules: {
    name: "systemd",
    installed: (label) => existsSync(unitFile(`${label}.timer`)),
    loaded: (label) => systemctl("is-active", "--quiet", `${label}.timer`).status === 0,
    install: installJob,
    remove: (label) => {
      systemctl("disable", "--now", `${label}.timer`);
      for (const kind of ["timer", "service"]) rmSync(unitFile(`${label}.${kind}`), { force: true });
      systemctl("daemon-reload");
    },
    // Without lingering, a user's units stop at their last sign-out and don't start at boot.
    caution: () => {
      if (systemctl("show-environment").status !== 0)
        return "systemd's user manager doesn't answer here, so nothing runs the watchdog by itself: sign in as this user in a session of its own (ssh, not su), or run a6g watchdog run every minute some other way";
      const said = spawnSync("loginctl", ["show-user", String(uid()), "--property=Linger", "--value"], { encoding: "utf8" }).stdout?.trim();
      return said === "yes"
        ? null
        : "the watchdog and T3 Code stop when you sign out of this machine, and don't start at boot: loginctl enable-linger (with sudo where it's refused)";
    },
  },
  secrets: {
    read,
    trouble: () => (readFile() ? null : CLOSED()),
    has: (service, account) => read(service, account) !== null,
    store: (service, account, label, secret) => {
      if (!/^[\w.-]+$/.test(secret)) return false;
      if (which("secret-tool") && keyring(["store", `--label=${label}`, ...attributes(service, account)], secret) !== null) {
        dropFromFile(service, account);
        if (read(service, account) === secret) return true;
      }
      return changeFile((kept) => ({ ...kept, [itemOf(service, account)]: secret })) && read(service, account) === secret;
    },
    forget: (service, account) => {
      dropFromFile(service, account);
      keyring(["clear", ...attributes(service, account)]);
    },
    caution: () => {
      const kept = readFile();
      if (!kept) return CLOSED();
      const count = Object.keys(kept).length;
      return count
        ? `${count} of the factory's keys ${count === 1 ? "is" : "are"} in ${SECRETS_FILE}, encrypted with ${secretsKeyFile()}, since no keyring took ${count === 1 ? "it" : "them"} (secret-tool): that keeps them out of a copy of ${A6G_HOME}, not from a program that runs as you`
        : null;
    },
  },
  notify: (title, text) => {
    spawnSync("notify-send", ["--app-name=Anything Factory", "--", title, text], { stdio: "ignore", timeout: 5000 });
  },
  openUrl: (url) => {
    spawnSync("xdg-open", [url], { stdio: "ignore" });
  },
  dockerApps,
  startApp: (app) => {
    const how = APP_COMMAND[app];
    if (how) spawnSync(how.command, how.args, { stdio: "ignore", timeout: 30_000 });
  },
  engineCommand: (socket) => {
    if (socket === `/run/user/${uid()}/docker.sock`) return { command: "systemctl", args: ["--user", "start", "docker"] };
    if (socket === `/run/user/${uid()}/podman/podman.sock`) return { command: "systemctl", args: ["--user", "start", "podman.socket"] };
    return null;
  },
  cannotStart: (socket) =>
    /^(\/var)?\/run\/docker\.sock$/.test(socket) ? "it's a service of the system's: have it start at boot (sudo systemctl enable --now docker)" : null,
  nodePaths: ["/usr/local/bin/node", "/usr/bin/node"],
  binFolders: ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"],
  t3Service,
  hold(command, { copy, home, reads, open = false, proxyPort }) {
    // Held on Linux, a command has a network of its own with nothing on it, this machine's proxy included.
    if (proxyPort) return { why: 'a step that lists hosts runs only on a Mac so far: take its "network" out, or give the check to a role' };
    if (spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status !== 0)
      return { why: "steps on Linux run under bubblewrap (bwrap), which isn't installed" };
    return {
      argv: [
        "bwrap",
        ...["--ro-bind", "/", "/"],
        // Where programs of this machine listen: Docker's socket and the person's own services' in /run, a terminal's
        // or an editor's in /tmp. No network of its own keeps nobody from one, and through it they'd do as asked.
        ...["/run", "/var/run", "/tmp", "/var/tmp"].filter(ownFolder).flatMap((dir) => ["--tmpfs", dir]),
        // Names are looked up as this machine does, by a file that's often kept there.
        ...(open ? kept("/etc/resolv.conf") : []),
        // NixOS has the system's own programs there.
        ...["--ro-bind-try", "/run/current-system", "/run/current-system"],
        ...["--tmpfs", home],
        ...reads.flatMap((path) => ["--ro-bind", path, path]),
        ...[
          "--bind",
          copy,
          copy,
          "--dev",
          "/dev",
          "--proc",
          "/proc",
          "--unshare-all",
          ...(open ? ["--share-net"] : []),
          "--die-with-parent",
          "--chdir",
          copy,
        ],
        ...["/bin/sh", "-c", command],
      ],
    };
  },
  workingIn(folder) {
    return readdirSync("/proc").flatMap((name) => {
      const at = /^\d+$/.test(name) ? linkOf(Number(name), "cwd") : "";
      return at === folder || at.startsWith(`${folder}/`) ? [Number(name)] : [];
    });
  },
  listeningOn(port) {
    const listed = spawnSync("ss", ["-H", "-ltnp", `sport = :${port}`], { encoding: "utf8", timeout: 10_000 }).stdout ?? "";
    const pids = new Map([...listed.matchAll(/\("([^"]*)",pid=(\d+)/g)].map(([, name = "", pid]) => [Number(pid), name]));
    // By the file it runs: what it calls itself may be its thread's name, as Node's "MainThread" is.
    return [...pids].map(([pid, name]) => ({ pid, name: basename(linkOf(pid, "exe")) || name, folder: linkOf(pid, "cwd") }));
  },
  // The first process takes them in, or whichever asked to (a session's own systemd does), so it may be any.
  mayBeLeft: () => true,
  startedWith(pid) {
    try {
      return [readFileSync(`/proc/${pid}/cmdline`, "utf8"), readFileSync(`/proc/${pid}/environ`, "utf8")].join("\0").replaceAll("\0", " ");
    } catch {
      return "";
    }
  },
};
