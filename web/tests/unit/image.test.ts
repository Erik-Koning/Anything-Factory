// The site's image has lib/ and web/ and nothing else of the repository (web/Dockerfile), so nothing the site loads may
// read the factory's own folder. lib/paths.ts does as it loads, for package.json: reached from here, the build of the
// image stops, or the site does as it starts, and no other test would notice.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LEFT_OUT = new Set(["node_modules", ".next", ".sst", "tests", "scripts", "test-results"]);
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (LEFT_OUT.has(name)) return [];
    return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
// What a file loads as it runs: its imports and re-exports, but for types.
const LOADS = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)"|import\("([^"]+)"\)|(?:^|\n)import\s+"([^"]+)"/g;
function found(from: string, name: string): string | null {
  const base = name.startsWith("@/") ? join(WEB, name.slice(2)) : name.startsWith(".") ? resolve(dirname(from), name) : null;
  if (!base) return null;
  return (
    [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((path) => existsSync(path) && statSync(path).isFile()) ??
    null
  );
}

test("nothing the site loads reads the factory's own folder, which its image doesn't have", () => {
  const by = new Map<string, string | null>();
  const queue: [string, string | null][] = sources(WEB).map((path) => [path, null]);
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [path, from] = next;
    if (by.has(path)) continue;
    by.set(path, from);
    if (!/\.tsx?$/.test(path)) continue;
    for (const [, a, b, c] of readFileSync(path, "utf8").matchAll(LOADS)) {
      const to = found(path, (a ?? b ?? c) as string);
      if (to) queue.push([to, path]);
    }
  }
  const factory = [...by.keys()].filter((path) => relative(WEB, path).startsWith("../lib/"));
  assert.ok(factory.length > 20, "it follows the site into the factory's code");
  const reads = factory.filter((path) => /\bFACTORY_ROOT\b|import\.meta\.url/.test(readFileSync(path, "utf8")));
  const chain = (path: string): string => {
    const out: string[] = [];
    for (let at: string | null | undefined = path; at; at = by.get(at)) out.push(relative(WEB, at));
    return out.join(" from ");
  };
  assert.deepEqual(reads.map(chain), []);
});
