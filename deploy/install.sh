#!/bin/sh
# Installs Anything Factory from the files of a release, for the user who runs it, on Linux or macOS. No root, and nothing
# from the network but the factory's browser, which page checks need (A6G_SKIP_BROWSER=1 leaves it out).
#
#   sh install.sh --key release.pub [--from <the folder with the release's files>]
#
# The key is the public half of the one releases are signed with. Get it from somewhere other than these files: whoever
# could change them could change a key that came with them. Nothing is unpacked until the signature and the digest hold.
set -eu

die() {
  printf 'install: %s\n' "$*" >&2
  exit 1
}
key=''
from=$(cd "$(dirname "$0")" && pwd)
while [ $# -gt 0 ]; do
  case "$1" in
    --key) key=${2:-} ;;
    --from) from=${2:-} ;;
    *) die "usage: sh install.sh --key <the release's public key> [--from <folder>]" ;;
  esac
  [ $# -ge 2 ] || die "$1 needs a value"
  shift 2
done
[ -n "$key" ] || die "--key <file> is needed: the public key releases are signed with, from somewhere other than these files"
[ -r "$key" ] || die "no key at $key"
[ -r "$from/SHA256SUMS" ] && [ -r "$from/SHA256SUMS.sig" ] || die "$from hasn't SHA256SUMS and SHA256SUMS.sig, so there's nothing to check these files by"
for tool in node tar git; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool isn't on PATH: install it first (Node 22.18 or later)"
done
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' ||
  die "Node $(node --version) is too old: 22.18 or later is needed"

work=$(mktemp -d "${TMPDIR:-/tmp}/a6g-install.XXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM

# Checks the list's signature, then the release against the list, and leaves a copy of the bytes that were checked.
name=$(
  node - "$key" "$from" "$work/release.tar.gz" <<'EOS'
const { createHash, createPublicKey, verify } = require("node:crypto");
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const [, , keyFile, from, to] = process.argv;
const die = (why) => {
  console.error(`install: ${why}`);
  process.exit(1);
};
let key;
try {
  key = createPublicKey(readFileSync(keyFile));
} catch (error) {
  die(`${keyFile} isn't a public key (${error.message})`);
}
if (key.asymmetricKeyType !== "ed25519") die(`${keyFile} isn't an Ed25519 key, which releases are signed with`);
const sums = readFileSync(join(from, "SHA256SUMS"));
if (!verify(null, sums, key, Buffer.from(readFileSync(join(from, "SHA256SUMS.sig"), "utf8").trim(), "base64")))
  die("that key didn't sign SHA256SUMS: these files aren't the release they say they are, or the key is another's");
const listed = new Map(
  sums
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => [line.slice(66), line.slice(0, 64)])
);
const releases = [...listed.keys()].filter((file) => /^anything-factory-\d+\.\d+\.\d+[\w.-]*\.tar\.gz$/.test(file));
if (releases.length !== 1) die(`SHA256SUMS lists ${releases.length} releases, and there should be one`);
let bytes;
for (const [file, digest] of listed) {
  if (!existsSync(join(from, file))) {
    if (file === releases[0]) die(`${file} isn't in ${from}`);
    continue;
  }
  const read = readFileSync(join(from, file));
  if (createHash("sha256").update(read).digest("hex") !== digest) die(`${file} isn't what was signed: it was changed, or its download was cut short`);
  if (file === releases[0]) bytes = read;
}
writeFileSync(to, bytes);
console.log(releases[0].slice(0, -".tar.gz".length));
EOS
) || exit 1
printf 'install: %s is whole, and signed by that key\n' "$name"
tar -xzf "$work/release.tar.gz" -C "$work"
node "$work/$name/bin/a6g.ts" self-install
printf 'install: a6g doctor says what else this machine needs\n'
