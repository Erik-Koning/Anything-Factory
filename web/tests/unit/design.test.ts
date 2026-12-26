// The stylesheet keeps to the scales docs/design.md gives: seven sizes of type, and four widths where a layout changes.
// Something that needs another is either one of these after all, or a change to the guide, made there first.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const WEB = join(import.meta.dirname, "../..");
const css = readFileSync(join(WEB, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
const lineOf = (at: number): number => css.slice(0, at).split("\n").length;
const SIZES = ["label", "fine", "small", "text", "lead", "title", "page"];
const WIDTHS = [560, 720, 960, 1200];

test("a size of type is one of the seven", () => {
  // Sizes that go with the text around them, a field on a touch screen (a phone zooms in under 16), and the sign-in
  // page's two that follow the window.
  const allowed = [/^inherit$/, /^0\.\d+em$/, /^max\(16px, var\(--t-text\)\)$/, /^clamp\(30px, 4\.4vw, 46px\)$/, /^clamp\(11px, 3\.4vw, 13\.5px\)$/];
  const token = new RegExp(`^var\\(--t-(${SIZES.join("|")})\\)$`);
  const others: string[] = [];
  for (const m of css.matchAll(/[;{\s]font-size:\s*([^;}]+)/g)) {
    const value = (m[1] ?? "").trim();
    if (!token.test(value) && !allowed.some((one) => one.test(value))) others.push(`globals.css:${lineOf(m.index)} font-size: ${value}`);
  }
  for (const m of css.matchAll(/[;{\s]font:\s*([^;}]+)/g)) {
    const size = /(?:^|\s)([^\s/]+)(?:\/\S+)?\s+var\(--font-/.exec(m[1] ?? "")?.[1];
    if (size !== undefined && !token.test(size) && !allowed.some((one) => one.test(size)))
      others.push(`globals.css:${lineOf(m.index)} font: ${(m[1] ?? "").trim()}`);
  }
  assert.deepEqual(others, []);
  for (const size of SIZES) assert.match(css, new RegExp(`--t-${size}: [\\d.]+px;`));
});

test("a layout changes at one of four widths, but where the header's words stop fitting", () => {
  // The header's row is as wide as its words: these three are where they were seen to run out of room.
  const measured = ["max-width: 1080px", "max-width: 1240px", "max-width: 380px"];
  const others = [...css.matchAll(/@media[^{]*?\(((?:max|min)-width: (\d+)px)\)/g)]
    .filter((m) => !measured.includes(m[1] ?? "") && !WIDTHS.includes(Number(m[2]) - (m[1]?.startsWith("min") ? 1 : 0)))
    .map((m) => `globals.css:${lineOf(m.index)} ${m[1]}`);
  assert.deepEqual(others, []);
});

test("no component sets a size of its own", () => {
  const files = ["app", "components"].flatMap((dir) =>
    readdirSync(join(WEB, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => join(dir, file))
  );
  assert.deepEqual(
    files.filter((file) => /fontSize/.test(readFileSync(join(WEB, file), "utf8"))),
    []
  );
});
