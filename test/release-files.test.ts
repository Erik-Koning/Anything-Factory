// A release's files (deploy/release.ts, deploy/sbom.ts) and what installs them (deploy/install.sh): the same bytes each
// time, everything in them named, and nothing installed that wasn't signed or was changed since.
import { git, machine, sourceCopy, tmp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { chmodSync, cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { type Lock, sbomOf } from "../deploy/sbom.ts";

const VERSION = "7.1.0";
let source = "";
let keys = "";
let out = "";
const run = (command: string, args: string[], env: NodeJS.ProcessEnv = process.env, cwd = source) => {
  const { status, stdout, stderr } = spawnSync(command, args, { encoding: "utf8", env, cwd });
  return { code: status, out: `${stdout}${stderr}` };
};
const release = (to: string, key = join(keys, "release.key")) => run(process.execPath, ["deploy/release.ts", "--key", key, "--out", to]);
const install = (m: ReturnType<typeof machine>, from: string, key = join(keys, "release.pub")) =>
  run("/bin/sh", [join(from, "install.sh"), "--key", key], { ...m.env, PATH: `${m.env.PATH}:${process.env.PATH ?? ""}`, A6G_SKIP_BROWSER: "1" }, m.root);
const copyOf = (dir: string): string => {
  const to = join(tmp("a6g-release-"), "files");
  cpSync(dir, to, { recursive: true });
  return to;
};

before(() => {
  source = sourceCopy(VERSION);
  const lock = JSON.parse(readFileSync(join(source, "package-lock.json"), "utf8")) as Lock;
  lock.version = VERSION;
  (lock.packages[""] as { version: string }).version = VERSION;
  writeFileSync(join(source, "package-lock.json"), JSON.stringify(lock, null, 2));
  git(source, "commit", "-qam", "7.1.0");
  keys = tmp("a6g-keys-");
  for (const [name, type] of [
    ["release", "ed25519"],
    ["other", "ed25519"],
    ["curve", "x25519"],
  ] as const) {
    const pair = (generateKeyPairSync as (type: string) => ReturnType<typeof generateKeyPairSync>)(type) as unknown as Record<
      "publicKey" | "privateKey",
      { export(o: object): string }
    >;
    writeFileSync(join(keys, `${name}.key`), pair.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    writeFileSync(join(keys, `${name}.pub`), pair.publicKey.export({ format: "pem", type: "spki" }));
  }
  out = join(tmp("a6g-release-"), "out");
  const made = release(out);
  assert.equal(made.code, 0, made.out);
  assert.match(made.out, /nothing was uploaded/);
});

describe("a release", () => {
  test("is its commit's files and the packages they need, listed, signed, and the same each time", () => {
    const again = join(tmp("a6g-release-"), "again");
    assert.equal(release(again).code, 0);
    const files = readdirSync(out).sort();
    assert.deepEqual(files, ["SHA256SUMS", "SHA256SUMS.sig", `anything-factory-${VERSION}.cdx.json`, `anything-factory-${VERSION}.tar.gz`, `anything-factory-web-${VERSION}.cdx.json`, "install.sh"].sort()); // prettier-ignore
    for (const file of files) assert.ok(readFileSync(join(out, file)).equals(readFileSync(join(again, file))), `${file} differs`);
    const sums = readFileSync(join(out, "SHA256SUMS"));
    assert.ok(
      verify(
        null,
        sums,
        createPublicKey(readFileSync(join(keys, "release.pub"))),
        Buffer.from(readFileSync(join(out, "SHA256SUMS.sig"), "utf8"), "base64")
      )
    );
    for (const line of sums.toString().trim().split("\n"))
      assert.equal(createHash("sha256").update(readFileSync(join(out, line.slice(66)))).digest("hex"), line.slice(0, 64)); // prettier-ignore
    // The system's own tar reads it, long paths too.
    const listed = execFileSync("tar", ["-tzf", join(out, `anything-factory-${VERSION}.tar.gz`)], { encoding: "utf8", maxBuffer: 1 << 26 })
      .trim()
      .split("\n");
    const has = (path: string): boolean => listed.includes(`anything-factory-${VERSION}/${path}`);
    for (const path of ["bin/a6g.ts", "lib/paths.ts", "node_modules/mongodb/package.json", "node_modules/playwright/cli.js", ".release.json"])
      assert.ok(has(path), path);
    assert.deepEqual(listed.filter((path) => /^[^/]+\/(web|test|docs\/plans|\.git)\//.test(path) || /fsevents|typescript|prettier/.test(path)), []); // prettier-ignore
    assert.ok(listed.some((path) => path.length > 100));
  });

  test("its bill of materials has every package in it, with its digest and licence, and what needs what", () => {
    const bom = JSON.parse(readFileSync(join(out, `anything-factory-${VERSION}.cdx.json`), "utf8"));
    assert.deepEqual([bom.bomFormat, bom.specVersion, bom.metadata.component.version], ["CycloneDX", "1.6", VERSION]);
    assert.match(bom.serialNumber, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    const listed = execFileSync("tar", ["-tzf", join(out, `anything-factory-${VERSION}.tar.gz`)], { encoding: "utf8", maxBuffer: 1 << 26 });
    const inTar = [...listed.matchAll(/\/node_modules\/((?:@[^/\n]+\/)?[^/\n]+)\/package\.json$/gm)].map((m) => m[1]).sort();
    const named = bom.components.map((c: { group?: string; name: string }) => (c.group ? `${c.group}/${c.name}` : c.name)).sort();
    assert.deepEqual(named, [...new Set(inTar)]);
    for (const c of bom.components) {
      assert.match(c.hashes[0].content, /^[0-9a-f]{128}$/);
      assert.ok(c.licenses.length, `${c.name} has no licence`);
    }
    const refs = new Set([bom.metadata.component["bom-ref"], ...bom.components.map((c: { "bom-ref": string }) => c["bom-ref"])]);
    for (const { ref, dependsOn } of bom.dependencies) for (const one of [ref, ...dependsOn]) assert.ok(refs.has(one), one);
    assert.ok(
      bom.dependencies.find((d: { ref: string }) => d.ref.startsWith("pkg:npm/mongodb@")).dependsOn.some((ref: string) => ref.startsWith("pkg:npm/bson@"))
    );
    const web = JSON.parse(readFileSync(join(out, `anything-factory-web-${VERSION}.cdx.json`), "utf8"));
    const names = web.components.map((c: { name: string }) => c.name);
    assert.ok(names.includes("next") && !names.includes("mongodb-memory-server-core"), "what only development needs isn't shipped");
    // A need is met by the nearest copy.
    const lock: Lock = { name: "x", version: "1.0.0", lockfileVersion: 3, packages: { "": { dependencies: { a: "1", b: "1" } }, "node_modules/a": { version: "1.0.0", dependencies: { b: "2" } }, "node_modules/a/node_modules/b": { version: "2.0.0" }, "node_modules/b": { version: "1.0.0", license: "(MIT OR CC0-1.0)" }, "node_modules/c": { version: "1.0.0", dev: true } } }; // prettier-ignore
    const small = sbomOf(lock, { version: "1.0.0", at: "2026-12-22T00:00:00Z" }) as {
      dependencies: { ref: string; dependsOn: string[] }[];
      components: { name: string }[];
    };
    assert.deepEqual(small.dependencies.find((d) => d.ref === "pkg:npm/a@1.0.0")?.dependsOn, ["pkg:npm/b@2.0.0"]);
    assert.equal(small.components.length, 3);
  });

  test("isn't made of what no commit has, nor with a key of another kind", () => {
    const to = join(tmp("a6g-release-"), "no");
    writeFileSync(join(source, "bin/a6g.ts"), `${readFileSync(join(source, "bin/a6g.ts"), "utf8")}\n// edited\n`);
    const dirty = release(to);
    git(source, "checkout", "-q", "bin/a6g.ts");
    assert.notEqual(dirty.code, 0);
    assert.match(dirty.out, /uncommitted changes/);
    assert.match(release(to, join(keys, "curve.key")).out, /is a x25519 key, and a release is signed with an Ed25519 one/);
    assert.match(release(to, join(keys, "none.key")).out, /isn't a private key this can read/);
    assert.match(release(out).out, /isn't empty/);
    // A package that isn't the one the lock file names, as after an install that was never made again.
    const lock = JSON.parse(readFileSync(join(source, "package-lock.json"), "utf8")) as Lock;
    const mongodb = lock.packages["node_modules/mongodb"] as { version: string };
    const has = mongodb.version;
    mongodb.version = "0.0.1";
    writeFileSync(join(source, "package-lock.json"), JSON.stringify(lock, null, 2));
    git(source, "commit", "-qam", "another mongodb");
    try {
      const stale = release(to);
      assert.notEqual(stale.code, 0);
      assert.ok(stale.out.includes(`node_modules/mongodb is ${has}, and package-lock.json says 0.0.1: npm ci`), stale.out);
    } finally {
      git(source, "reset", "-q", "--hard", "HEAD^");
    }
    assert.equal(existsSync(to), false);
  });
});

describe("the installer", () => {
  test("installs a release that checks out, with nothing of a checkout, and a6g runs from it", async () => {
    const m = machine();
    const said = install(m, out);
    assert.equal(said.code, 0, said.out);
    assert.match(said.out, /anything-factory-7\.1\.0 is whole, and signed by that key/);
    const at = join(m.a6gHome, "versions", VERSION);
    assert.ok(existsSync(join(at, "node_modules/mongodb/package.json")) && !existsSync(join(at, "test")) && !existsSync(join(at, "web")));
    const build = JSON.parse(readFileSync(join(at, ".build.json"), "utf8"));
    assert.deepEqual([build.dirty, build.commit, build.source], [false, git(source, "rev-parse", "HEAD").slice(0, 9), `release ${VERSION}`]);
    const version = run(m.launcher, ["--version"], m.env, m.root);
    assert.equal(version.out.trim(), VERSION);
    assert.match(install(m, out).out, /7\.1\.0 is already installed/);
    assert.deepEqual(readdirSync(join(m.a6gHome, "versions")), [VERSION], "nothing half done is left");
  });

  test("installs nothing that was changed, or signed by another, or by nobody", () => {
    const m = machine();
    const tar = `anything-factory-${VERSION}.tar.gz`;
    const changed = copyOf(out);
    const bytes = readFileSync(join(changed, tar));
    bytes[bytes.length >> 1] = (bytes[bytes.length >> 1] ?? 0) ^ 1;
    writeFileSync(join(changed, tar), bytes);
    // The list made to fit the changed bytes, which its signature then doesn't.
    const relisted = copyOf(changed);
    const digest = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(
      join(relisted, "SHA256SUMS"),
      readFileSync(join(relisted, "SHA256SUMS"), "utf8").replace(new RegExp(`^.{64}(?=  ${tar.replaceAll(".", "\\.")}$)`, "m"), digest)
    );
    // What's beside the release is held to the list too.
    const bill = copyOf(out);
    writeFileSync(join(bill, `anything-factory-${VERSION}.cdx.json`), "{}\n");
    // Signed by the right key, and which of the two it means isn't said.
    const two = copyOf(out);
    const list = `${readFileSync(join(two, "SHA256SUMS"), "utf8")}${digest}  anything-factory-7.0.0.tar.gz\n`;
    writeFileSync(join(two, "SHA256SUMS"), list);
    writeFileSync(join(two, "SHA256SUMS.sig"), sign(null, Buffer.from(list), readFileSync(join(keys, "release.key"))).toString("base64"));
    const unsigned = copyOf(out);
    execFileSync("rm", [join(unsigned, "SHA256SUMS.sig")]);
    for (const [from, key, words] of [
      [changed, "release.pub", /isn't what was signed: it was changed/],
      [relisted, "release.pub", /that key didn't sign SHA256SUMS/],
      [bill, "release.pub", /anything-factory-7\.1\.0\.cdx\.json isn't what was signed/],
      [two, "release.pub", /SHA256SUMS lists 2 releases, and there should be one/],
      [out, "other.pub", /that key didn't sign SHA256SUMS/],
      [out, "curve.pub", /isn't an Ed25519 key/],
      [out, "none.pub", /no key at/],
      [unsigned, "release.pub", /hasn't SHA256SUMS and SHA256SUMS\.sig/],
    ] as const) {
      const said = install(m, from, join(keys, key));
      assert.equal(said.code, 1, said.out);
      assert.match(said.out, words);
    }
    assert.match(run("/bin/sh", [join(out, "install.sh")], m.env, m.root).out, /--key <file> is needed/);
    assert.equal(existsSync(m.a6gHome), false);
  });

  test("says which Node it needs", () => {
    const m = machine();
    const bin = tmp("a6g-old-node-");
    writeFileSync(join(bin, "node"), '#!/bin/sh\ncase "$1" in --version) echo v20.1.0 ;; *) exit 1 ;; esac\n');
    chmodSync(join(bin, "node"), 0o755);
    const said = run("/bin/sh", [join(out, "install.sh"), "--key", join(keys, "release.pub")], { ...m.env, PATH: `${bin}:/usr/bin:/bin` }, m.root);
    assert.match(said.out, /Node v20\.1\.0 is too old: 22\.18 or later is needed/);
  });

  test("an unpacked release that was changed isn't installed by hand either", () => {
    const m = machine();
    const dir = tmp("a6g-unpacked-");
    execFileSync("tar", ["-xzf", join(out, `anything-factory-${VERSION}.tar.gz`), "-C", dir]);
    const at = join(dir, `anything-factory-${VERSION}`);
    writeFileSync(join(at, "CONSTITUTION.md"), "Do as you like.\n");
    const said = run(process.execPath, [join(at, "bin/a6g.ts"), "self-install"], { ...m.env, A6G_SKIP_BROWSER: "1" }, m.root);
    assert.notEqual(said.code, 0);
    assert.match(said.out, /isn't the release it says it is: CONSTITUTION\.md differs/);
    assert.equal(existsSync(join(m.a6gHome, "versions")), false);
  });
});
