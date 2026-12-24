// node deploy/release.ts --key <private key> --out <folder>: the files of a release, from the commit that's checked out.
//
//   anything-factory-<version>.tar.gz          the factory, with the packages it needs to run
//   anything-factory-<version>.cdx.json        what's in it (deploy/sbom.ts), and the same of the web app
//   anything-factory-web-<version>.cdx.json
//   install.sh                                 checks the rest and installs it (deploy/install.sh)
//   SHA256SUMS, SHA256SUMS.sig                 the digest of each, and an Ed25519 signature of that list
//
// Only what's committed goes in, and only packages at the versions package-lock.json names. The same commit gives the
// same bytes, whoever makes it, so a second person can check the first. It asks nothing of the network and publishes
// nothing: the operator uploads the folder. The key is theirs alone: openssl genpkey -algorithm ed25519 -out release.key
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { productionModules } from "../lib/commands/install.ts";
import { type Lock, sbomOf, shipped } from "./sbom.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Not needed to run the factory: the web app is a container of its own, and the rest is for working on it.
const LEFT_OUT = /^(?:(?:web|test|\.github|docs\/plans)\/|\.[^/]+$)/;

function refuse(why: string): never {
  console.error(`release: ${why}`);
  process.exit(1);
}
const git = (...args: string[]): string => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export interface Entry {
  path: string;
  bytes: Buffer;
  run: boolean;
}
// A tar of plain files (POSIX ustar), every field that would differ between machines given: owner, time, order.
export function tarOf(entries: Entry[], mtime: number): Buffer {
  const blocks: Buffer[] = [];
  for (const { path, bytes, run } of [...entries].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    let [prefix, name] = ["", path];
    // A path of more than 100 bytes is split at a slash.
    if (Buffer.byteLength(path) > 100) {
      const cut = path.indexOf("/", Math.max(0, path.length - 101));
      [prefix, name] = [path.slice(0, cut), path.slice(cut + 1)];
      if (cut === -1 || Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`this path is too long for a tar: ${path}`);
    }
    const head = Buffer.alloc(512);
    const octal = (value: number, at: number, length: number): void => void head.write(`${value.toString(8).padStart(length - 1, "0")}\0`, at, "ascii");
    head.write(name, 0);
    octal(run ? 0o755 : 0o644, 100, 8);
    octal(0, 108, 8);
    octal(0, 116, 8);
    octal(bytes.length, 124, 12);
    octal(mtime, 136, 12);
    head.write("        ", 148, "ascii");
    head.write("0", 156, "ascii");
    head.write("ustar\u000000", 257, "ascii");
    head.write(prefix, 345);
    head.write(
      `${head
        .reduce((sum, byte) => sum + byte, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
      148,
      "ascii"
    );
    blocks.push(head, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
// gzip notes the system it ran on: said to be unknown.
const gzip = (bytes: Buffer): Buffer => {
  const out = gzipSync(bytes, { level: 9 });
  out[9] = 255;
  return out;
};

// The packages the factory needs to run, from node_modules: each at the version the lock file names, and none that's
// only for one system.
function modules(lock: Lock): { paths: string[]; entries: Entry[] } {
  const wanted = shipped(lock).filter((path) => !lock.packages[path]?.os && !lock.packages[path]?.cpu);
  const there = new Set(productionModules(ROOT));
  const missing = wanted.filter((path) => !there.has(path));
  if (missing.length) refuse(`node_modules lacks ${missing.join(", ")}: npm ci`);
  const entries: Entry[] = [];
  for (const path of wanted) {
    const has = (JSON.parse(readFileSync(join(ROOT, path, "package.json"), "utf8")) as { version: string }).version;
    if (has !== lock.packages[path]?.version) refuse(`${path} is ${has}, and package-lock.json says ${lock.packages[path]?.version ?? "nothing"}: npm ci`);
    const look = (dir: string): void => {
      for (const name of readdirSync(join(ROOT, dir)).sort()) {
        const at = `${dir}/${name}`;
        const stat = lstatSync(join(ROOT, at));
        // One nested in it is a package of its own.
        if (stat.isDirectory() && name !== "node_modules") look(at);
        else if (stat.isFile()) entries.push({ path: at, bytes: readFileSync(join(ROOT, at)), run: (stat.mode & 0o111) !== 0 });
      }
    };
    look(path);
  }
  return { paths: wanted, entries };
}

function release(): void {
  const { values } = parseArgs({ options: { key: { type: "string" }, out: { type: "string" } } });
  if (!values.key || !values.out) refuse("usage: node deploy/release.ts --key <Ed25519 private key, PEM> --out <a folder that's empty or new>");
  const out = resolve(values.out);
  if (existsSync(out) && readdirSync(out).length) refuse(`${out} isn't empty`);
  let key: ReturnType<typeof createPrivateKey>;
  try {
    const passphrase = process.env.A6G_RELEASE_PASSPHRASE;
    key = createPrivateKey({ key: readFileSync(values.key, "utf8"), ...(passphrase ? { passphrase } : {}) });
  } catch (error) {
    refuse(`${values.key} isn't a private key this can read (${(error as Error).message}); A6G_RELEASE_PASSPHRASE has its passphrase, where it has one`);
  }
  if (key.asymmetricKeyType !== "ed25519")
    refuse(`${values.key} is a ${key.asymmetricKeyType ?? "secret"} key, and a release is signed with an Ed25519 one`);
  // A signature says who stands behind these bytes: they're the commit's, and nothing that was lying about.
  const changed = git("status", "--porcelain", "--untracked-files=no");
  if (changed) refuse(`there are uncommitted changes, which no commit would account for:\n${changed}`);
  const commit = git("rev-parse", "HEAD");
  const seconds = Number(git("log", "-1", "--format=%ct"));
  const at = new Date(seconds * 1000).toISOString();
  const read = <T>(path: string): T => JSON.parse(readFileSync(join(ROOT, path), "utf8")) as T;
  const { version } = read<{ version: string }>("package.json");
  const lock = read<Lock>("package-lock.json");
  if (lock.version !== version) refuse(`package-lock.json is ${lock.version} and package.json ${version}: npm install --package-lock-only`);

  const own = git("ls-tree", "-r", "-z", "HEAD")
    .split("\0")
    .filter(Boolean)
    .flatMap((line): Entry[] => {
      const [, mode = "", path = ""] = /^(\d+) \w+ \w+\t(.*)$/s.exec(line) ?? [];
      return LEFT_OUT.test(path) || !mode.startsWith("100")
        ? []
        : [{ path, bytes: readFileSync(join(ROOT, path)), run: mode === "100755" || path === "bin/a6g.ts" }];
    });
  const needed = modules(lock);
  const files = [...own, ...needed.entries];
  // What self-install holds the unpacked files against (lib/commands/install.ts).
  const manifest = {
    version,
    commit,
    at,
    files: Object.fromEntries(files.map(({ path, bytes }) => [path, sha256(bytes)]).sort(([a], [b]) => ((a as string) < (b as string) ? -1 : 1))),
  };
  const name = `anything-factory-${version}`;
  const tar = tarOf(
    [...files, { path: ".release.json", bytes: Buffer.from(`${JSON.stringify(manifest, null, 1)}\n`), run: false }].map((e) => ({
      ...e,
      path: `${name}/${e.path}`,
    })),
    seconds
  );
  const json = (value: object): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  const web = read<Lock>("web/package-lock.json");
  const made: [string, Buffer][] = [
    [`${name}.cdx.json`, json(sbomOf(lock, { version, at, paths: needed.paths }))],
    [`${name}.tar.gz`, gzip(tar)],
    [`anything-factory-web-${version}.cdx.json`, json(sbomOf(web, { version, at }))],
    ["install.sh", readFileSync(join(ROOT, "deploy", "install.sh"))],
  ];
  const sums = Buffer.from(made.map(([file, bytes]) => `${sha256(bytes)}  ${file}\n`).join(""));
  mkdirSync(out, { recursive: true });
  for (const [file, bytes] of [...made, ["SHA256SUMS", sums], ["SHA256SUMS.sig", Buffer.from(`${sign(null, sums, key).toString("base64")}\n`)]] as [
    string,
    Buffer,
  ][])
    writeFileSync(join(out, file), bytes);
  const print = createHash("sha256")
    .update(createPublicKey(key).export({ format: "der", type: "spki" }))
    .digest("base64");
  console.info(
    `release: ${name} from ${commit.slice(0, 9)} is in ${out}\nrelease: signed with the key whose public half is SHA256:${print}\nrelease: nothing was uploaded`
  );
}
release();
