// A team whose app is put live on a made-up host (test/fake-host.ts), its operator at a terminal of their own, and work
// that's merged and made a release of. For the tests of releases.
import { a6g, atTerminal, baseTeam, commit, write } from "./helpers.ts";
import { fakeWorld, type World } from "./fake-t3.ts";
import { fakeHost, hostScript } from "./fake-host.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRelease } from "../lib/release/record.ts";
import type { Task } from "../lib/tasks/model.ts";

export const TOKEN = "a-deploy-token-nobody-sees";
export const NAME = "app.example.com";

export async function world(
  production: Record<string, unknown> = {},
  { trail = false, rules = {} }: { trail?: boolean; rules?: Record<string, unknown> } = {}
) {
  const host = await fakeHost();
  const w = await fakeWorld({
    ...baseTeam({ board: "tasks", tasks: { store: "files", ...(trail ? { trail } : {}) } }),
    roles: { planner: {}, builder: { limit: 2 }, reviewer: { limit: 1 }, releaser: {} },
  });
  const live = `${host.url}/apps/production`;
  commit(w.home, {
    "scripts/host.sh": hostScript(host),
    ".a6g/release.json": {
      production: {
        name: NAME,
        deploy: "sh scripts/host.sh up",
        rollback: "sh scripts/host.sh back",
        health: `${live}/health`,
        shows: `${live}/version`,
        watch: { forMin: 0.03, everySec: 1, failures: 2 },
        secrets: ["DEPLOY_TOKEN"],
        ...production,
      },
      ...rules,
    },
  });
  const file = join(w.a6gHome, "teams", "fixture.json");
  write(w.a6gHome, {
    "teams/fixture.json": {
      ...JSON.parse(readFileSync(file, "utf8")),
      tasks: { store: "files", lead: null, ...(trail ? { trail } : {}) },
      branch: "a6g/next",
    },
  });
  Object.assign(w.env, { FAKE_T3_DB: w.db, A6G_MACHINE_LOAD: "0", A6G_NO_DISPATCH: "1" });
  write(w.run, { "planner-thread": "the-planner\n" });
  const as = (role: string, ...args: string[]) =>
    a6g(args, { cwd: w.home, env: { ...w.env, A6G_TEAM: "fixture", A6G_ROLE: role, A6G_HOME_DIR: w.home, A6G_RUN: w.run } });
  // The operator, at their terminal, with the token in it.
  const you = (typed: string | (() => Promise<string>), ...args: string[]) =>
    atTerminal(args, { cwd: w.home, env: { ...w.env, DEPLOY_TOKEN: TOKEN }, typed });
  const tasks = async () => JSON.parse((await a6g(["task", "list", "--all", "--json"], { cwd: w.home, env: w.env })).out) as Task[];
  // Work that's merged, and the release of it, made ready.
  const prepared = async (files: Record<string, unknown>, more: string[] = []): Promise<string> => {
    const sha = commit(w.home, files, "merged work");
    const made = await as("releaser", "release", "prepare");
    assert.equal(made.code, 0, made.out);
    const id = /Release (r\d+)/.exec(made.out)?.[1] ?? "";
    mkdirSync(join(w.home, ".a6g/run/scratch"), { recursive: true });
    writeFileSync(join(w.home, ".a6g/run/scratch/notes.md"), "You can now say hello, and the page greets you back.\n");
    const ready = await as("releaser", "release", "ready", id, "--notes-file", join(w.home, ".a6g/run/scratch/notes.md"), ...more);
    assert.equal(ready.code, 0, ready.out);
    assert.equal(readRelease(w.home, id)?.commit, sha);
    return id;
  };
  return { w, host, as, you, tasks, prepared, close: () => Promise.all([w.close(), host.close()]) };
}
export const outbox = (w: World): string =>
  existsSync(join(w.run, "outbox"))
    ? readdirSync(join(w.run, "outbox"))
        .map((name) => readFileSync(join(w.run, "outbox", name), "utf8"))
        .join("\n")
    : "";
export async function until<T>(what: string, look: () => T | undefined | false | null, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const found = look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
