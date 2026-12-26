// No test may reach the factory of whoever runs it. test/helpers.ts points A6G_HOME, T3CODE_HOME and HOME at empty
// temporary folders, and lib/paths.ts reads A6G_HOME once, as it's loaded: a test that loads anything of the factory's
// before helpers.ts reads and writes the real ~/.a6g from then on, and passes all the same. So each one loads helpers.ts
// first, itself or by a module here that does.
import { ROOT } from "./helpers.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";

const TESTS = join(ROOT, "test");
const HELPERS = join(TESTS, "helpers.ts");

// The files `file` loads with its import statements, in order. A type's import is gone by the time it runs.
const loads = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?"(\.[^"]+)"/gm)].map(([, path = ""]) =>
    resolve(dirname(file), path)
  );

// What of the factory `file` loads before helpers.ts, or null: a module's own imports are loaded, in order, before it is.
function tooSoon(file: string): string | null {
  const seen = new Set<string>();
  const walk = (from: string): string | null | "helpers" => {
    for (const path of loads(from)) {
      if (path === HELPERS) return "helpers";
      if (relative(TESTS, path).startsWith("..")) return relative(ROOT, path);
      if (seen.has(path)) continue;
      seen.add(path);
      const found = walk(path);
      if (found) return found;
    }
    return null;
  };
  const found = walk(file);
  return found === "helpers" ? null : found;
}

test("every test loads helpers.ts before anything of the factory's, so none reaches the ~/.a6g of whoever runs it", () => {
  assert.deepEqual(
    loads(HELPERS).map((path) => relative(ROOT, path)),
    [],
    "and helpers.ts itself loads none of it"
  );
  const files = readdirSync(TESTS).filter((name) => name.endsWith(".test.ts"));
  assert.ok(files.length > 100, `only ${files.length} tests were read`);
  assert.deepEqual(
    files.flatMap((name) => {
      const found = tooSoon(join(TESTS, name));
      return found ? [`test/${name} loads ${found} before ./helpers.ts: import ./helpers.ts first`] : [];
    }),
    []
  );
});
