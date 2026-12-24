// Makes a member's container and holds it: the folders it's given, the container, the channel into it with this
// machine's end of it (broker.ts), and its end. It lives as long as this process does: the channel closing ends it
// from the inside, and the next one started for the team removes any whose process is gone.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Duplex, type Readable, type Writable } from "node:stream";
import { branchPorts } from "../branch-env.ts";
import type { Sandbox, Team } from "../config.ts";
import { sameProcess, startOf } from "../lock.ts";
import { FACTORY_ROOT } from "../paths.ts";
import type { HookInput } from "../session.ts";
import {
  BOX_LABEL,
  type BoxDirs,
  boxDirs,
  boxesDir,
  boxHooks,
  boxId,
  type Checkout,
  INSIDE,
  makeDirs,
  MEMBER_HOME,
  memberEnv,
  NODE,
  type Mount,
  mountProblem,
  mountsOf,
  OWNER_LABEL,
  portsOf,
  runArgs,
  sweepBoxes,
} from "./box.ts";
import { type Box, serve } from "./broker.ts";
import { headOf, makeGit, noteHead, own, ownedBy, quietWorktree, refsNow, repositoryProblem, seenHead, writeReceiveHook } from "./git.ts";

const START_MS = 60_000;
const docker = (...args: string[]): { ok: boolean; out: string; err: string } => {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: START_MS, maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr || result.error?.message || "").trim() };
};
const lastLine = (text: string): string => text.split("\n").pop() ?? "";

// With its /tmp, which is a volume and would stay on the engine's disk.
const removed = (container: string): void => void docker("rm", "--force", "--volumes", container);

// This process, as a container's label names it: its pid is reused, its start isn't.
const owner = (): string => `${process.pid}:${Buffer.from(startOf(process.pid) ?? "").toString("base64url")}`;
const ownerGone = (label: string): boolean => {
  const [pid = "", start = ""] = label.split(":");
  return !/^\d+$/.test(pid) || !sameProcess(Number(pid), Buffer.from(start, "base64url").toString("utf8") || null);
};
// The team's containers whose process is gone. Only the factory's own, by their label.
export function sweepContainers(team: string): void {
  const listed = docker("ps", "--all", "--filter", `label=${BOX_LABEL}=${team}`, "--format", `{{.ID}} {{.Label "${OWNER_LABEL}"}}`);
  for (const line of listed.out.split("\n").filter(Boolean)) {
    const [id = "", label = ""] = line.split(" ");
    if (ownerGone(label)) removed(id);
  }
}

const channelOf = (child: ChildProcess): Duplex =>
  Duplex.from({ readable: child.stdout as Readable, writable: child.stdin as Writable } as unknown as Readable);

export interface Opened {
  name: string;
  dirs: BoxDirs;
  // A command in the container, with its standard input held here.
  start(
    command: string[],
    stdio: ["pipe" | "ignore", "pipe" | "inherit" | "ignore" | number, "pipe" | "inherit" | "ignore" | number],
    cwd?: string
  ): ChildProcess;
  // The factory's own command there (inside.mjs), waited for.
  inside(command: string, input?: unknown): { code: number; err: string };
  close(): void;
}

export interface Order {
  team: Team;
  run: string;
  image: string;
  sandbox: Sandbox;
  checkout: Checkout | null;
  // What tells members in the team's checkout apart (their session).
  session: string;
  member: { role: string; env: NodeJS.ProcessEnv } | null;
  hosts: string[];
  // Ports of this machine it may reach, when they aren't the app's and the listed ones.
  ports?: number[];
  // What a member's own programs are told besides (a route's settings), none of it secret.
  env?: Record<string, string>;
  // Its folders made again, whatever an earlier one left.
  anew?: boolean;
  // Folders Claude Code is told of that it isn't shown: empty here.
  empty?: string[];
  onHook?: (input: HookInput) => void;
}

export async function openBox(order: Order): Promise<Opened> {
  const { team, checkout, sandbox } = order;
  sweepBoxes(team.name);
  sweepContainers(team.name);
  const id = checkout ? boxId(checkout, order.session) : `probe-${randomBytes(4).toString("hex")}`;
  const dirs = boxDirs(team.name, id);
  const user = { uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 };
  const factory = realpathSync(FACTORY_ROOT);
  let mounts: Mount[] = [{ from: join(factory, "lib", "sandbox", "inside.mjs"), to: INSIDE }];
  let fresh = false;
  if (checkout) {
    const problem = repositoryProblem(checkout);
    if (problem) throw new Error(problem);
    quietWorktree(checkout);
    if (order.anew) rmSync(dirs.dir, { recursive: true, force: true });
    makeDirs(dirs, checkout);
    writeFileSync(dirs.passwd, `root:x:0:0:root:/root:/bin/sh\nmember:x:${user.uid}:${user.gid}:member:${MEMBER_HOME}:/bin/sh\n`);
    writeFileSync(dirs.hooks, boxHooks(readFileSync(join(factory, "plugin", "hooks", "hooks.json"), "utf8")));
    fresh = makeGit(checkout, dirs, team.branch);
    if (fresh) {
      const { ref } = headOf(checkout);
      const branch = ref?.replace(/^refs\/heads\//, "");
      const kept = [team.branch, team.base, ...team.protectedBranches];
      if (!checkout.shared && branch && !kept.includes(branch)) own(dirs, [...ownedBy(dirs), branch]);
    }
    mounts = mountsOf({ team, checkout, dirs, run: order.run, version: order.member?.env["A6G_VERSION"] });
    // A worktree inside the team's checkout finds the checkout's packages, as Node looks upward for them.
    const packages = join(realpathSync(team.home), "node_modules");
    if (!order.member && checkout.path.startsWith(`${realpathSync(team.home)}/`) && existsSync(packages))
      mounts.push({ from: realpathSync(packages), to: packages });
  }
  const problem = mountProblem(mounts);
  if (problem) throw new Error(problem);
  const name = `a6g-${team.name}-${id}-${randomBytes(3).toString("hex")}`;
  const cwd = checkout?.path ?? MEMBER_HOME;
  const started = docker(
    ...runArgs({
      name,
      image: order.image,
      sandbox,
      mounts,
      empty: order.empty ?? [],
      labels: { [BOX_LABEL]: team.name, [OWNER_LABEL]: owner() },
      env: {
        ...memberEnv(order.member?.env ?? {}, Object.keys(team.vars)),
        ...order.env,
        A6G_BOX_ID: id,
        A6G_BOX_FACTORY: factory,
        ...(checkout ? { A6G_BOX_ROOT: checkout.path, A6G_BOX_SHARED: checkout.shared ? "1" : "0" } : {}),
      },
      cwd,
      user,
    })
  );
  if (!started.ok) {
    if (/image .*not|No such image/i.test(started.err))
      throw new Error(`the members' image isn't on this Docker engine: a6g register ${team.name} makes it`);
    if (/bind source path does not exist/i.test(started.err))
      throw new Error(`the Docker engine doesn't see this machine's folders (${lastLine(started.err)}): share your home folder with it in its settings`);
    throw new Error(`Docker couldn't start the member's container: ${lastLine(started.err)}`);
  }
  const start: Opened["start"] = (command, stdio, at = cwd) => {
    const child = spawn("docker", ["exec", ...(stdio[0] === "pipe" ? ["--interactive"] : []), "--workdir", at, name, ...command], { stdio });
    child.stdin?.on("error", () => {});
    return child;
  };
  const inside: Opened["inside"] = (command, input) => {
    const result = spawnSync("docker", ["exec", "--interactive", "--workdir", cwd, name, NODE, INSIDE, command], {
      encoding: "utf8",
      input: JSON.stringify(input ?? null),
      timeout: 5 * 60_000,
    });
    return { code: result.status ?? 1, err: (result.stderr || result.error?.message || "").trim() };
  };
  let closed = false;
  let relay: ChildProcess | null = null;
  const close = (): void => {
    if (closed) return;
    closed = true;
    removed(name);
    relay?.kill();
  };
  try {
    // The app's, and those of the branches' own environments (lib/branch-env.ts).
    const ports = order.ports ?? (checkout ? [...new Set([...portsOf(team, sandbox), ...branchPorts(order.run)])] : []);
    const box: Box = {
      name,
      id,
      team,
      run: order.run,
      checkout,
      dirs,
      hosts: order.hosts,
      ports,
      member: checkout ? order.member : null,
      hooks: checkout ? writeReceiveHook(join(boxesDir(team.name), "hooks"), join(factory, "lib", "sandbox", "refs.ts")) : "",
    };
    relay = start([NODE, INSIDE, "relay", ...ports.map(String)], ["pipe", "pipe", "pipe"]);
    const child = relay;
    let said = "";
    child.stderr?.on("data", (chunk: Buffer) => (said = `${said}${String(chunk)}`.slice(-2000)));
    await new Promise<void>((ready, failed) => {
      const timer = setTimeout(() => failed(new Error("its channel didn't open in a minute")), START_MS);
      child.once("exit", () => failed(new Error(`its channel closed: ${lastLine(said.trim())}`)));
      child.once("error", failed);
      serve(channelOf(child), box, {
        ready: () => {
          clearTimeout(timer);
          ready();
        },
        ...(order.onHook ? { onHook: order.onHook } : {}),
      });
    });
    if (checkout) {
      // Its git folder starts where the worktree is, and goes there again when something here moved it meanwhile.
      const now = headOf(checkout);
      const seen = seenHead(dirs);
      const moved = fresh || checkout.shared || !seen || seen.ref !== now.ref || seen.sha !== now.sha;
      const settled = inside("settle", { refs: refsNow(checkout), ...(moved ? { follow: now } : {}) });
      if (settled.code !== 0) throw new Error(`git in the container: ${settled.err}`);
      if (moved) noteHead(dirs, now);
    }
    return { name, dirs, start, inside, close };
  } catch (error) {
    close();
    throw error;
  }
}
