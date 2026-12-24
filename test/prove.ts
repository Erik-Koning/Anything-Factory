// node test/prove.ts [<an empty folder>]: whether a release does what docs/administrators.md says, in a home with nothing
// of this checkout. Makes two releases of what's committed here, this version and a made-up one after it that keeps the
// data in a later form, puts them in a kit with a stand-in for T3 Code, and runs the kit (test/prove/run.ts).
//
// The kit is a folder of its own. To prove a release on a clean Linux, with git, sqlite3 and Node there:
//   docker run --rm -v <the folder>/kit:/kit:ro <an image> node /kit/run.ts
// It says what's missing when it can't run, and exits 3.
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const work = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "a6g-prove-"));
mkdirSync(work, { recursive: true });
if (readdirSync(work).length) {
  console.error(`prove: ${work} isn't empty`);
  process.exit(2);
}
const kit = join(work, "kit");
const clone = join(work, "source");
mkdirSync(join(kit, "releases"), { recursive: true });
const git = (...args: string[]): string => execFileSync("git", args, { cwd: clone, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
execFileSync("git", ["clone", "-q", "--no-hardlinks", ROOT, clone]);
symlinkSync(join(ROOT, "node_modules"), join(clone, "node_modules"));
if (execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }))
  console.warn("prove: what isn't committed here isn't in it");

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = join(work, "release.key");
writeFileSync(key, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
writeFileSync(join(kit, "release.pub"), publicKey.export({ format: "pem", type: "spki" }));
const release = (version: string): void => {
  const made = spawnSync(process.execPath, ["deploy/release.ts", "--key", key, "--out", join(kit, "releases", version)], { cwd: clone, stdio: "inherit" });
  if (made.status !== 0) process.exit(1);
};
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(join(clone, file), "utf8"));
const put = (file: string, value: unknown): void => writeFileSync(join(clone, file), `${JSON.stringify(value, null, 2)}\n`);

const pkg = json("package.json");
const now = pkg["version"] as string;
release(now);
// The one after it: a later form of the data, whose step gives every task a mark.
const [major = "0", minor = "0"] = now.split(".");
const next = `${major}.${Number(minor) + 1}.0`;
const form = ((pkg["a6g"].data as number | undefined) ?? 1) + 1;
put("package.json", { ...pkg, version: next, a6g: { ...pkg["a6g"], data: form } });
const lock = json("package-lock.json");
put("package-lock.json", { ...lock, version: next, packages: { ...lock["packages"], "": { ...lock["packages"][""], version: next } } });
const steps = join(clone, "lib/data-steps.ts");
writeFileSync(
  steps,
  readFileSync(steps, "utf8")
    .replace('import type { DataStep } from "./data.ts";', 'import type { DataStep } from "./data.ts";\nimport { update } from "./tasks/store.ts";')
    .replace(
      /\];\s*$/,
      `{ to: ${form}, oldest: ${form - 1}, what: "every task has a mark", run: async (store) => { let n = 0; for (const task of await store.tasks.all()) { if ("proved" in task) continue; await update(store.tasks, task.id, (t) => ({ ...t, proved: true })); n++; } return n; } }];\n`
    )
);
git("-c", "user.name=Prove", "-c", "user.email=prove@example.com", "-c", "commit.gpgsign=false", "commit", "-qam", next);
release(next);

for (const name of ["t3", "schema.sql"]) cpSync(join(ROOT, "test/fake-t3", name), join(kit, "fake-t3", name));
cpSync(join(ROOT, "test/prove/run.ts"), join(kit, "run.ts"));
writeFileSync(join(kit, "kit.json"), `${JSON.stringify({ now, next })}\n`);
console.info(`prove: the kit is ${kit}`);
if (!existsSync(join(kit, "run.ts"))) process.exit(1);
// Nothing of this process's surroundings goes in but where the tools are.
const ran = spawnSync(process.execPath, [join(kit, "run.ts")], {
  cwd: kit,
  stdio: "inherit",
  env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp" },
});
process.exit(ran.status ?? 1);
