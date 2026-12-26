// The two Macs of test/pair.ts, linked to one web app, for what it asks of one of them (docs/plans/several-macs.md B):
// studio, which leads the team, and mini, which has nothing of it yet, builds for it, or stands by. GitHub is a stand-in
// for gh over the pair's own remote; git, the factory's commands and the asks' signatures are real.
import { a6g, fakeKeychain, git, tmp, write } from "./helpers.ts";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { PACKAGE } from "../lib/paths.ts";
import { type Control, macControl } from "../lib/tasks/controls.ts";
import { type MacAsk, macEnded, macOf, type MacState } from "../lib/tasks/mac.ts";
import { proven, publicKeyText, signingKeyFrom } from "../lib/tasks/signed.ts";
import { type Machine, pair, type Pair, raw } from "./pair.ts";

const ROOT = join(import.meta.dirname, "..");
export const APP = signingKeyFrom("the web app's auth secret in these tests, 0123456789abcdef");
export const MINI = "m0123456789abcdef01234567";
export const STUDIO = "m76543210fedcba9876543210";
export const joins: MacAsk = { do: "join", machine: MINI, name: "mini", repo: "octocat/fixture", branch: "a6g/next", use: [] };

const keychain = fakeKeychain();
write(keychain, { "a6g-mongo": Buffer.from("mongodb://db.example.net/").toString("base64url") });
// gh, over the pair's own remote.
const gh = (p: Pair): string => {
  const bin = tmp("a6g-gh-");
  write(bin, {
    gh: `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const git = (...args) => spawnSync("git", args, { encoding: "utf8" });
const [a, b, c, d] = process.argv.slice(2);
const file = /^repos\\/octocat\\/fixture\\/contents\\/(.+)\\?ref=(.+)$/.exec(b ?? "");
if (a === "api" && b === "user") console.log("octocat");
else if (a === "api" && b === "repos/octocat/fixture") console.log(JSON.stringify({ full_name: "octocat/fixture", permissions: { push: true } }));
else if (a === "api" && file) {
const shown = git("-C", ${JSON.stringify(p.bare)}, "show", decodeURIComponent(file[2]) + ":" + file[1]);
if (shown.status !== 0) process.exit(1);
console.log(JSON.stringify({ content: Buffer.from(shown.stdout).toString("base64") }));
} else if (a === "repo" && b === "clone") {
const done = git("clone", "-q", "--branch", process.argv[process.argv.indexOf("--branch") + 1], "https://github.com/" + c + ".git", d);
process.stderr.write(done.stderr);
process.exit(done.status);
} else process.exit(1);
`,
  });
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
};
const setUp = (p: Pair, projects: string, on: "nothing" | "worker" | "standby"): void => {
  const bin = gh(p);
  for (const m of [p.studio, p.mini]) {
    const { worker: _worker, standsBy: _standsBy, ...entry } = m.entry();
    if (on === "nothing") write(m.a6gHome, { "teams/fixture.json": { ...entry, tasks: { store: "mongo", database: "a6g", lead: null } } });
    if (on === "worker")
      write(m.a6gHome, {
        "teams/fixture.json": {
          ...entry,
          tasks: { store: "mongo", database: "a6g", lead: "studio" },
          limits: { builder: 2 },
          ...(m === p.mini ? { worker: true } : {}),
        },
      });
    mkdirSync(join(m.a6gHome, "versions"), { recursive: true });
    symlinkSync(ROOT, join(m.a6gHome, "versions", PACKAGE.version));
    write(m.a6gHome, {
      "app.json": {
        url: "http://127.0.0.1:1",
        machine: { id: m === p.mini ? MINI : STUDIO, name: m.name },
        linkedAt: new Date().toISOString(),
        controlKey: publicKeyText(APP),
        ...(m === p.mini ? { projects: { dir: projects } } : {}),
      },
    });
    Object.assign(m.env, {
      PATH: `${bin}:${m.env.PATH}`,
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_0: `url.${p.bare}.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/octocat/fixture.git",
      GIT_CONFIG_KEY_1: "user.name",
      GIT_CONFIG_VALUE_1: "Test",
      GIT_CONFIG_KEY_2: "user.email",
      GIT_CONFIG_VALUE_2: "test@example.com",
    });
  }
  write(join(p.mini.root, "home"), { ".claude.json": { oauthAccount: { accountUuid: "acct-one", planDisplayName: "Max 20x" } } });
  if (on !== "nothing") return;
  // Mini has nothing of the team yet.
  rmSync(join(p.mini.a6gHome, "teams", "fixture.json"));
  rmSync(p.mini.home, { recursive: true });
};
export const withPair =
  (body: (p: Pair & { projects: string }) => Promise<void>, on: "nothing" | "worker" | "standby" = "nothing", more = {}) =>
  async (): Promise<void> => {
    const p = await pair(raw({ ...(on === "standby" ? {} : { tasks: { store: "mongo", ...(on === "worker" ? { lead: "studio" } : {}) } }), ...more }));
    const projects = tmp("a6g-projects-");
    try {
      setUp(p, projects, on);
      await body({ ...p, projects });
    } finally {
      await p.close();
    }
  };
export const watch = async (m: Machine, more: NodeJS.ProcessEnv = {}): Promise<void> => {
  // Mini has no checkout to run it in until it has joined.
  const said = await a6g(["watchdog"], { cwd: m.root, env: { ...m.env, ...more } });
  assert.equal(said.code, 0, said.out);
};
export const ask = (p: Pair, what: MacAsk): Promise<Control> => p.store.controls.create(proven(macControl("fixture", "web:s1", what), APP));
export const at = async (p: Pair): Promise<MacState> => macOf(await p.store.controls.all(), MINI) as MacState;
export const log = (m: Machine): string => {
  const file = join(m.a6gHome, "orders", "fixture.mac.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
// Its own patience: each step is a process or several, on a computer that may be busy.
export const reach = async (p: Pair, m: Machine, ...steps: MacState["step"][]): Promise<void> => {
  for (const until = Date.now() + 120_000; Date.now() < until; await new Promise((done) => setTimeout(done, 100)))
    if (steps.includes((await at(p)).step)) return;
    else if (macEnded(await at(p))) break;
  const actions = join(p.studio.run, "actions.log");
  throw new Error(
    `not ${steps.join(" or ")}: ${JSON.stringify(await at(p), null, 2)}\n${log(m)}\n${existsSync(actions) ? readFileSync(actions, "utf8") : ""}`
  );
};
