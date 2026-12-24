// Code nothing uses, as routine work: the JavaScript, TypeScript and Python files no other file imports, filed as one chore
// for someone to look at. It deletes nothing, and says what it can't see.
//
// A file nobody imports is often used all the same: a page by its place, a script by its name, a job by its folder. So this
// would rather miss one than name one that's used. A file is left out when a framework or a person starts it by what it's
// called or where it is, when nothing in its folder is imported or something reads the folder by a pattern, when a package
// publishes it, when any other tracked file names it, and while it's new, since what uses it may be on its way.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";
import { importedBy, isSource, isTest } from "./blast.ts";
import { addTask } from "./tasks/add.ts";
import type { Store } from "./tasks/store.ts";

const MARK = "(a6g: dead code)";
const MOST = 20;
// How many are looked up in the rest of the repository, each a search of it.
const LOOKED = 300;
const NEW_DAYS = 30;

// Started by its name: an entry, a config, a type declaration, what a framework finds.
const ENTRY =
  /^(?:index|main|server|app|cli|worker|middleware|proxy|instrumentation(?:-client)?|sw|service-worker|root|entry[.-].*|_.*|\+.*|\..*|page|layout|route|loading|error|global-error|not-found|template|default|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image|setup.*|globals?|data-?source|test-?utils?|\[.*)$/i;
const PYTHON_ENTRY =
  /^(?:__.*__|conftest|setup|manage|wsgi|asgi|env|main|app|cli|fabfile|noxfile|tasks|settings.*|config|admin|apps|models|urls|views|signals|celery|gunicorn.*|receivers|hooks|routers?|routing|consumers|serializers|forms|filters|permissions|translation|dashboard|menus?|search_indexes|indexes|pipelines|middlewares?|context_processors|dag_?.*|streamlit_.*)$/i;
// By what comes before its extension: React Native's and a framework's own endings, and those a decorator or a pattern
// ("dist/**/*.entity.js") finds.
const SPECIAL =
  /\.(?:config|setup|d|stories|story|workspace|worker|page|route|routes|client|server|ios|android|native|web|windows|macos|entity|migration|seeds?|seeder|subscriber|processor|resolver|command|job|handler|listener|consumer|plugin)\.[cm]?[jt]sx?$|\.pyi$/;
// A Python file that hands what's in it to a framework as it's read.
const HANDS_OVER =
  /^@(?:[\w.]+\.)?(?:task|shared_task|receiver|register\w*|dag|asset|command|route|hookimpl|component)\b|\bDAG\(|^\s*(?:import|from)\s+streamlit\b/m;
// Started by its place.
const PLACE =
  /(?:^|\/)(?:\.[^/]+|pages|routes|api|functions|migrations|versions|seeds?|scripts?|bin|tools?|examples?|docs?|demo|public|static|assets|dist|build|out|coverage|vendor|third_party|generated|__generated__|__mocks__|mocks|fixtures|plugins|middleware|layouts|composables|commands|jobs|cron|convex|e2e|templatetags|settings|dags|spiders|alembic|entities|subscribers|cypress|playwright|support|server\/(?:utils|tasks))\//;

function git(home: string, ...args: string[]): { status: number | null; out: string } {
  const ran = spawnSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: ran.status, out: ran.stdout ?? "" };
}
// Whether any other tracked file says its name: with its folder (util/format), as an alias or a glob's neighbour would, or
// with its extension (format.ts), as a manifest or a workflow would.
function named(home: string, file: string): boolean {
  const bare = file.replace(/(?:\.d)?\.[^./]+$/, "");
  const base = posix.basename(bare);
  const names = [bare.split("/").slice(-2).join("/"), posix.basename(file), ...(file.endsWith(".py") ? [bare.split("/").slice(-2).join(".")] : [])];
  // As it's called once it's built, and at the end of a path nothing here resolves. A test's are its imports, which are known.
  const ends = file.endsWith(".py") ? [] : [`/${base}.js`, `/${base}.mjs`, `/${base}"`, `/${base}'`];
  const search = (looked: string[]) =>
    git(home, "grep", "-l", "-z", "-F", ...looked.flatMap((name) => ["-e", name]), "--", ".", `:(exclude,literal)${file}`);
  // A search that didn't work found nothing out: then it's used, as far as this can say.
  if (search(names).status !== 1) return true;
  if (!ends.length) return false;
  const found = search(ends);
  return found.status !== 1 && (found.status !== 0 || found.out.split("\0").some((each) => each && !isTest(each)));
}

// What reads files by a pattern or a name put together as it runs: Vite's globs, webpack's contexts, import() of a
// template, and a build's own list of entries. Each is the folder before the first part that isn't known.
const BY_PATTERN = [
  "import.meta.glob",
  "require.context",
  "import(`",
  "require(`",
  "globSync(",
  "glob(",
  "readdir",
  "importlib.import_module(",
  "iter_modules(",
];
const BUILDS = /(?:^|\/)(?:(?:tsup|tsdown|unbuild|build|rollup|rolldown|vite|webpack|esbuild|rspack)[\w.-]*\.[cm]?[jt]s)$/;
function readFolders(home: string, tracked: string[]): string[] {
  const found = git(
    home,
    "grep",
    "-l",
    "-z",
    "-F",
    "-I",
    ...BY_PATTERN.flatMap((each) => ["-e", each]),
    "--",
    "*.[jt]s",
    "*.[jt]sx",
    "*.[cm][jt]s",
    "*.vue",
    "*.svelte",
    "*.astro",
    "*.py"
  );
  return [...new Set([...found.out.split("\0").filter(Boolean), ...tracked.filter((file) => BUILDS.test(file))])].flatMap((file) => {
    const text = git(home, "show", `HEAD:${file}`).out;
    const from = posix.dirname(file);
    // A Python file that loads modules by name loads its own folder's, as far as anyone can tell.
    if (file.endsWith(".py")) return [from];
    return [...text.matchAll(/["'`]([^"'`\n]*?)(?:\*|\$\{|["'`]\s*,\s*(?:true|false)\s*,\s*\/)/g)].flatMap(([, start = ""]) => {
      const folder = start.slice(0, start.lastIndexOf("/") + 1).replace(/^!/, "");
      if (!folder) return [];
      if (/^\.{1,2}\//.test(folder)) return [posix.join(from, folder)];
      // From the top, or through an alias (@/widgets/): the end of it is what's known.
      return [`*${folder.replace(/^(?:[@~#]?\/|[@~#][\w-]*\/)/, "")}`];
    });
  });
}
const inFolder = (file: string, folder: string): boolean => {
  if (folder.startsWith("*")) return folder.length > 1 && `/${file}`.includes(`/${folder.slice(1).replace(/\/$/, "")}/`);
  const at = folder.replace(/\/$/, "");
  return at === "." ? !file.includes("/") : file.startsWith(`${at}/`);
};
// What each package.json publishes: "./dist/math.js" is src/math.ts once it's built, as far as its name says.
function published(home: string, tracked: string[]): (file: string) => boolean {
  const packages = tracked
    .filter((file) => posix.basename(file) === "package.json")
    .flatMap((file) => {
      const paths: string[] = [];
      const walk = (value: unknown): void => {
        if (typeof value === "string") paths.push(value);
        else if (typeof value === "object" && value !== null) Object.values(value).forEach(walk);
      };
      try {
        const manifest = JSON.parse(git(home, "show", `HEAD:${file}`).out) as Record<string, unknown>;
        for (const key of ["main", "module", "browser", "types", "typings", "bin", "exports", "react-native"]) walk(manifest[key]);
      } catch {}
      const names = paths.map((path) => posix.basename(path).replace(/(?:\.d)?\.[^.]+$/, ""));
      return names.length ? [{ folder: posix.dirname(file), names: new Set(names), all: paths.some((path) => path.includes("*")) }] : [];
    });
  return (file) =>
    packages.some(
      ({ folder, names, all }) => (folder === "." || file.startsWith(`${folder}/`)) && (all || names.has(posix.basename(file, posix.extname(file))))
    );
}

export interface Unused {
  file: string;
  // Only its tests import it.
  tested: boolean;
}
export function unused(
  home: string,
  { now = Date.now(), listed = () => false }: { now?: number; listed?: (file: string) => boolean } = {}
): Unused[] | string {
  const tracked = git(home, "ls-files", "-z").out.split("\0").filter(Boolean);
  const sources = tracked.filter((file) => (isSource(file) || file.endsWith(".py")) && !/(?:^|\/)node_modules\//.test(file));
  const own = sources.filter((file) => !isTest(file));
  const [used, byTests] = [importedBy(home, tracked, own), importedBy(home, tracked, sources.filter(isTest))];
  if (!used || !byTests) return "more files than are read";
  // A folder of several files, none of them imported, is read by something as a folder.
  const folders = Map.groupBy(own, (file) => posix.dirname(file));
  const read = (file: string): boolean => {
    const beside = folders.get(posix.dirname(file)) ?? [];
    return beside.length > 1 && !beside.some((each) => used.has(each));
  };
  // Expo's router makes a page of every file beside a _layout.
  const routed = own.flatMap((file) => /^((?:.*\/)?app)\/(?:.*\/)?_layout\.[jt]sx?$/.exec(file)?.[1] ?? []);
  const [patterns, isPublished] = [readFolders(home, tracked), published(home, tracked)];
  const candidates = own.filter((file) => {
    if (used.has(file) || listed(file) || PLACE.test(file) || SPECIAL.test(file)) return false;
    if ([...routed, ...patterns].some((folder) => inFolder(file, folder)) || isPublished(file)) return false;
    const name = posix.basename(file, posix.extname(file));
    return !(file.endsWith(".py") ? PYTHON_ENTRY : ENTRY).test(name) && !read(file);
  });
  const found: Unused[] = [];
  for (const file of candidates.slice(0, LOOKED)) {
    if (found.length >= MOST) break;
    const changed = Number(git(home, "log", "-1", "--format=%ct", "--", file).out) * 1000;
    if (!changed || now - changed < NEW_DAYS * 86_400_000) continue;
    const start = git(home, "show", `HEAD:${file}`).out;
    // A script of its own, whatever it's called.
    if (start.startsWith("#!") || /^if\s+__name__\s*==/m.test(start) || (file.endsWith(".py") && HANDS_OVER.test(start)) || named(home, file)) continue;
    found.push({ file, tested: byTests.has(file) });
  }
  return found;
}

export async function fileDeadCode(home: string, team: { name: string }, store: Store, now = Date.now()): Promise<string> {
  const mine = (await store.tasks.all()).filter((t) => t.body.includes(MARK));
  const open = mine.find((t) => t.status !== "done" && t.status !== "rejected");
  if (open) return `nothing filed: #${open.id} is still open`;
  // Each file is named once: one that was kept is kept.
  const found = unused(home, { now, listed: (file) => mine.some((t) => t.body.includes(`\`${file}\``)) });
  if (typeof found === "string") return `failed: ${found}`;
  if (!found.length) return "nothing new that nobody uses";
  const body = [
    `No other file imports ${found.length === 1 ? "this one" : "these"}, or says ${found.length === 1 ? "its name" : "their names"}, and ${found.length === 1 ? "it hasn't" : "none has"} changed in ${NEW_DAYS} days:\n${found.map((one) => `- \`${one.file}\`${one.tested ? " (only its tests import it)" : ""}`).join("\n")}`,
    "Each may still be used in a way this can't see: loaded by a name put together as the app runs, found by a framework, or published for others. Check each one, delete those nothing uses with their tests, and run the gate. Say here which you kept and why; none is named again.",
    MARK,
  ].join("\n\n");
  const title = found.length === 1 ? `Unused: ${found[0]?.file}` : `${found.length} files nothing uses`;
  return `filed #${(await addTask(store, team.name, { title: title.slice(0, 120), kind: "chore", body }, "upkeep")).id}`;
}
