// Two machines of one team, each in processes of its own, over one store (shared-mongo.ts) and one remote: studio, which
// team.json names as the lead, and mini, which stands by.
import { a6g, baseTeam, commit, fakeKeychain, git, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeWorld, type World } from "./fake-t3.ts";
import { sharedMongo, type SharedMongo } from "./shared-mongo.ts";
import type { RawTeam } from "../lib/config.ts";
import type { LeaseCopy } from "../lib/lead.ts";
import type { RegistryEntry } from "../lib/paths.ts";
import type { Lease } from "../lib/tasks/lead.ts";
import { newTask, type Task } from "../lib/tasks/model.ts";
import { storeOver } from "../lib/tasks/mongo.ts";
import type { Store } from "../lib/tasks/store.ts";

export const keychain = fakeKeychain();
write(keychain, { "a6g-mongo": Buffer.from("mongodb://db.example.net/").toString("base64url") });

export const TASKS = { store: "mongo" as const, database: "a6g", lead: "studio", standby: ["mini"], takeOverAfterMin: 20 };
export const raw = (overrides: RawTeam = {}): RawTeam =>
  baseTeam({
    board: "tasks",
    tasks: { store: "mongo", lead: "studio", standby: ["mini"], takeOverAfter: "20m" },
    push: { remote: "origin" },
    roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 } },
    gate: { full: 'sh -c "$FIXTURE_GATE"', quick: "true" },
    ...overrides,
  });

export interface Machine extends World {
  name: string;
  entry(): RegistryEntry;
  copy(): LeaseCopy;
  log(): string;
  start(...args: string[]): { done: Promise<{ code: number | null; out: string }>; pid: number };
}
export interface Pair {
  studio: Machine;
  mini: Machine;
  bare: string;
  db: SharedMongo;
  store: Store;
  gateRuns: string;
  goOn: string;
  // A branch with one task, reviewed and approved on the lead.
  ready(title: string): Promise<{ id: string; branch: string; tip: string }>;
  close(): Promise<void>;
}

// Patient, since what's waited for may be several processes one after the other, on a computer that's busy.
export const until = async (what: string, there: () => boolean | Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 120_000; Date.now() < end; await new Promise((done) => setTimeout(done, 25))) if (await there()) return;
  throw new Error(`waited two minutes for ${what}`);
};

export async function pair(team: RawTeam = raw()): Promise<Pair> {
  const db = await sharedMongo();
  const bare = tmp("a6g-bare-");
  git(bare, "init", "-q", "--bare", "-b", "main");
  const flags = tmp("a6g-flags-");
  const [gateRuns, goOn] = [join(flags, "gate-runs"), join(flags, "go-on")];
  writeFileSync(goOn, "");
  // What a test that fails leaves running, stopped or not, goes with the pair: the file would wait for it for ever.
  const running = new Set<ChildProcess>();
  const machine = async (name: string): Promise<Machine> => {
    const w = await fakeWorld(team);
    write(w.a6gHome, { "machine.json": { name } });
    // Its watchdog is installed already, as a start finds it.
    write(join(w.root, "home"), { "Library/LaunchAgents/ca.a6g.watchdog.plist": "" });
    if (name === "studio") {
      git(w.home, "remote", "add", "origin", bare);
      git(w.home, "push", "-q", "origin", "main", "a6g/next");
    } else {
      rmSync(w.home, { recursive: true, force: true });
      git(flags, "clone", "-q", "-b", "a6g/next", bare, w.home);
      git(w.home, "config", "user.email", "test@example.com");
      git(w.home, "config", "user.name", "Test");
      git(w.home, "config", "commit.gpgsign", "false");
    }
    const file = join(w.a6gHome, "teams", "fixture.json");
    const entry = JSON.parse(readFileSync(file, "utf8")) as RegistryEntry;
    writeFileSync(file, JSON.stringify({ ...entry, tasks: TASKS, ...(name === "mini" ? { worker: true, standsBy: "waits" } : {}) }));
    Object.assign(w.env, db.env(name), {
      PATH: `${keychain}:${w.env.PATH}`,
      A6G_NO_DISPATCH: "1",
      FIXTURE_GATE: `echo run >> ${gateRuns}; while [ ! -e ${goOn} ]; do sleep 0.05; done`,
    });
    return {
      ...w,
      name,
      entry: () => JSON.parse(readFileSync(file, "utf8")),
      copy: () => JSON.parse(readFileSync(join(w.run, "lease.json"), "utf8")),
      log: () => (existsSync(join(w.run, "watchdog.log")) ? readFileSync(join(w.run, "watchdog.log"), "utf8") : ""),
      a6g: (...args) => a6g(args, { cwd: w.home, env: w.env }),
      start: (...args) => {
        const child = spawn(process.execPath, [join(import.meta.dirname, "..", "bin", "a6g.ts"), ...args], {
          cwd: w.home,
          env: { ...process.env, ...w.env },
        });
        running.add(child);
        child.on("close", () => running.delete(child));
        let out = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (out += chunk));
        return { pid: child.pid ?? 0, done: new Promise((done) => child.on("close", (code) => done({ code, out }))) };
      },
    };
  };
  const [studio, mini] = [await machine("studio"), await machine("mini")];
  const store = storeOver(db.client, { name: "fixture", tasks: TASKS });
  const p: Pair = {
    studio,
    mini,
    bare,
    db,
    store,
    gateRuns,
    goOn,
    ready: async (title) => {
      const task = await store.tasks.create(newTask({ team: "fixture", title, kind: "feature", status: "approved", by: "planner" }));
      const branch = `a6g/b${task.id}-work`;
      const tree = tmp("a6g-builder-");
      git(tree, "clone", "-q", "-b", "a6g/next", bare, "clone");
      const clone = join(tree, "clone");
      git(clone, "config", "user.email", "test@example.com");
      git(clone, "config", "user.name", "Test");
      git(clone, "checkout", "-q", "-b", branch);
      const tip = commit(clone, { [`src/work-${task.id}.ts`]: "export const w = 1;\n" }, `work for #${task.id}`);
      git(clone, "push", "-q", "origin", branch);
      await store.tasks.replace({ ...((await store.tasks.get(task.id)) as Task), status: "review", branch, sha: tip });
      const said = await a6g(["verdict", "review", branch, "approve", "--sha", tip, "--risk", "low", "--note", "ok"], {
        cwd: studio.home,
        env: { ...studio.env, A6G_HOME_DIR: studio.home, A6G_RUN: studio.run, A6G_TEAM: "fixture", A6G_ROLE: "reviewer" },
      });
      assert.equal(said.code, 0, said.out);
      return { id: task.id, branch, tip };
    },
    close: async () => {
      p.db.gate = () => {};
      for (const child of running) child.kill("SIGKILL");
      await studio.close();
      await mini.close();
      await db.close();
    },
  };
  return p;
}
export const lease = async (p: Pair): Promise<Lease> => (await p.store.lead?.read()) as Lease;
export const status = async (p: Pair, id: string) => (await p.store.tasks.get(id))?.status;
export const there = (p: Pair): string => git(p.bare, "rev-parse", "a6g/next");
export const holdsTip = (p: Pair, tip: string): boolean => git(p.bare, "log", "--format=%H", "a6g/next").includes(tip);
