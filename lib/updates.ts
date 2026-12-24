// Package and framework updates as routine work: once a week, what npm or pnpm says is behind, one chore for each group
// of packages that move together, with what their release notes say breaks. It files work and changes nothing: the
// planner judges it like any other finding, and a builder does it on a branch with the gate behind it.
//
// Packages belong together when they come from one repository (react and react-dom) or one scope. A step within what a
// package promises not to break is small, and all of those are one chore, once a month at most.
//
// The registry is asked by the package manager, as an install would. The release notes come from GitHub, which is told the
// repository's name and nothing of the app's. They're other people's words, so they're fenced (lib/untrusted.ts).
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { array, record, text } from "./advisories.ts";
import { exec, lockfiles, type Runner } from "./packages.ts";
import { addTask } from "./tasks/add.ts";
import type { Store } from "./tasks/store.ts";
import { asData } from "./untrusted.ts";
import { escapeRegex, git as gitOut } from "./util.ts";

export interface Behind {
  name: string;
  from: string;
  to: string;
  // Whether the step may break something: another major, or before 1.0 another minor.
  big: boolean;
  dev: boolean;
  // owner/name on GitHub, by the installed package's own manifest.
  repo: string | null;
}
const parts = (version: string): [number, number, number] | null => {
  const found = /^(\d+)\.(\d+)\.(\d+)(?:[-+][\w.+-]+)?$/.exec(version);
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
};
const compare = (a: string, b: string): number => {
  const [major, minor, patch] = parts(a) ?? [0, 0, 0];
  const [x, y, z] = parts(b) ?? [0, 0, 0];
  return major - x || minor - y || patch - z;
};
// What a version promises to keep: its major, or before 1.0 its minor.
export const promise = (version: string): string => {
  const [major = 0, minor = 0] = parts(version) ?? [];
  return major > 0 ? String(major) : `0.${minor}`;
};
const githubOf = (value: unknown): string | null => {
  const url = typeof value === "string" ? value : text(record(value)?.["url"]);
  const found = /(?:github\.com[/:]|^github:|^)([\w.-]+\/[\w.-]+?)(?:\.git)?(?:[#/].*)?$/.exec(url);
  return found?.[1] ?? null;
};

// npm outdated --json and pnpm outdated -r --format json: {"<package>": {"current", "wanted", "latest"}}. A package in several
// places is a list of those (npm), or an entry for each version ("<package>@<version>", pnpm). One that isn't installed has
// no "current" and can't be compared. `repoOf` is given the folders it may be installed in.
export function readOutdated(report: unknown, repoOf: (name: string, folders: string[]) => string | null = () => null): Behind[] | null {
  const entries = record(report);
  if (!entries || text(record(entries["error"])?.["summary"])) return null;
  const places = Object.entries(entries).flatMap(([key, value]) =>
    (Array.isArray(value) ? array(value) : [value]).flatMap((each) => {
      const place = record(each);
      const [from, to] = [text(place?.["current"]), text(place?.["latest"])];
      return place && parts(from) && parts(to) && compare(from, to) < 0
        ? [{ name: key.endsWith(`@${from}`) ? key.slice(0, -from.length - 1) : key, from, to, place }]
        : [];
    })
  );
  return [...Map.groupBy(places, (each) => each.name)].flatMap(([name, all]): Behind[] => {
    const [oldest] = all.toSorted((a, b) => compare(a.from, b.from));
    if (!oldest) return [];
    const folders = all.flatMap(({ place }) => [
      text(place["location"]),
      ...array(place["dependentPackages"]).map((each) => join(text(record(each)?.["location"]), "node_modules", name)),
    ]);
    const dev = all.every(({ place }) => (text(place["type"]) || text(place["dependencyType"])) === "devDependencies");
    return [
      { name, from: oldest.from, to: oldest.to, big: promise(oldest.from) !== promise(oldest.to), dev, repo: repoOf(name, folders.filter(Boolean)) },
    ];
  });
}

export interface Group {
  // What names it in a task's mark, so it's filed once: the repository or scope, and the versions it goes to.
  key: string;
  title: string;
  packages: Behind[];
}
// The big steps by what moves together, the app's own before what only builds it, and the small ones as one.
export function grouped(behind: Behind[], month: string): Group[] {
  const big = behind.filter((one) => one.big);
  const home = (one: Behind): string => {
    // A package's types move with it.
    const typed = one.name.startsWith("@types/")
      ? big.find(
          (each) =>
            each.name ===
            one.name
              .slice(7)
              .replace("__", "/")
              .replace(/^(?=[^/]+\/)/, "@")
        )
      : undefined;
    if (typed) return home(typed);
    return one.repo && !one.name.startsWith("@types/")
      ? one.repo.toLowerCase()
      : one.name.startsWith("@")
        ? (one.name.split("/")[0] ?? one.name)
        : one.name;
  };
  const groups = [...Map.groupBy(big, home)].map(([where, packages]): Group => {
    const [lead] = packages.toSorted((a, b) => Number(a.dev) - Number(b.dev) || a.name.length - b.name.length || a.name.localeCompare(b.name));
    const others = packages.length - 1;
    return {
      key: `${where}:${[...new Set(packages.map((one) => promise(one.to)))].sort().join("+")}`,
      title: `Update ${lead?.name} to ${promise(lead?.to ?? "")}${others ? ` and ${others} package${others === 1 ? "" : "s"} with it` : ""}`,
      packages: [...(lead ? [lead] : []), ...packages.filter((one) => one !== lead)],
    };
  });
  groups.sort((a, b) => Number(a.packages.every((one) => one.dev)) - Number(b.packages.every((one) => one.dev)) || a.key.localeCompare(b.key));
  const small = behind.filter((one) => !one.big);
  return [...groups, ...(small.length ? [{ key: `small:${month}`, title: "Small package updates", packages: small }] : [])];
}

export interface Release {
  tag: string;
  url: string;
  body: string;
}
// A repository's releases: its latest hundred, or one by its tag. Null when GitHub didn't answer or has none.
export type Ask = (path: string) => Promise<unknown>;
const ask: Ask = async (path) => {
  try {
    const response = await fetch(`https://api.github.com/repos/${path}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "release-notes" },
      signal: AbortSignal.timeout(20_000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};
const releaseIn = (value: unknown): Release | null => {
  const one = record(value);
  return one && text(one["tag_name"]) ? { tag: text(one["tag_name"]), url: text(one["html_url"]), body: text(one["body"]) } : null;
};
// The releases of `one` that start a version it goes through: 19.0.0 and 20.0.0, from 18 to 20. The three nearest where
// it's going, since a package far behind has a book of them.
export async function crossed(one: Behind, get: Ask = ask): Promise<Release[]> {
  if (!one.repo) return [];
  const listed = array(await get(`${one.repo}/releases?per_page=100`)).flatMap((value) => releaseIn(value) ?? []);
  const own = new RegExp(`^(?:v|${escapeRegex(one.name)}@v?|${escapeRegex(one.name.split("/").at(-1) ?? "")}[@-]v?)?(\\d+\\.\\d+\\.\\d+)$`);
  const versionOf = (release: Release): string | null => own.exec(release.tag)?.[1] ?? null;
  const [from, to] = [parts(one.from), parts(one.to)];
  if (!from || !to) return [];
  const starts =
    from[0] === to[0]
      ? Array.from({ length: to[1] - from[1] }, (_, i) => `${to[0]}.${from[1] + 1 + i}.0`)
      : Array.from({ length: to[0] - from[0] }, (_, i) => `${from[0] + 1 + i}.0.0`);
  const found: Release[] = [];
  for (const version of starts.slice(-3).reverse()) {
    let release = listed.find((each) => versionOf(each) === version) ?? null;
    // Older than the hundred listed: asked for by the ways a tag is written.
    if (!release && listed.length >= 100)
      for (const tag of [`v${version}`, `${one.name}@${version}`])
        release ??= releaseIn(await get(`${one.repo}/releases/tags/${encodeURIComponent(tag)}`));
    if (release) found.push(release);
  }
  return found;
}

// A team's tasks may be issues on GitHub, where a name written with its @ is told of it, and a link to someone's issue shows
// on that issue: neither is ours to do.
const quiet = (notes: string): string =>
  notes
    .replace(/\[([^\]]*)\]\(https:\/\/github\.com\/[^)]*\/(?:issues|pull|commit)\/[^)]*\)/g, "$1")
    .replace(/(?:\bin )?https:\/\/github\.com\/\S*\/(?:issues|pull|commit)\/\S*/g, "")
    .replace(/(?<![\w/`])@(?=[\w-]+(?![\w-]*\/))/g, "");
// What a release's notes say breaks: the parts under a heading that says so, and any line that does. Where nothing's marked,
// the start of the notes.
const BREAKS = /breaking|migrat|upgrad|removed|removal|dropped/i;
const LINES = 40;
export function breaking(body: string): string {
  const lines = quiet(body.replace(/<!--[\s\S]*?-->/g, "")).split(/\r?\n/);
  const kept: string[] = [];
  let under = 0;
  for (const line of lines) {
    const level = /^(#{1,6})\s/.exec(line)?.[1]?.length ?? 0;
    if (level && (!under || level <= under)) under = BREAKS.test(line) ? level : 0;
    if (under || /BREAKING|\bbreaking change/i.test(line)) kept.push(line);
  }
  const chosen = (kept.some((line) => line.trim() && !line.startsWith("#")) ? kept : lines).map((line) => line.trimEnd().slice(0, 300)).filter(Boolean);
  return [...chosen.slice(0, LINES), ...(chosen.length > LINES ? [`(${chosen.length - LINES} more lines there)`] : [])].join("\n");
}

const MARK = "(a6g: update:";
const MOST = 5;
const REPORTS: Record<string, { tool: string; args: string[]; add: string }> = {
  "package-lock.json": { tool: "npm", args: ["outdated", "--json", "--long"], add: "npm install" },
  "npm-shrinkwrap.json": { tool: "npm", args: ["outdated", "--json", "--long"], add: "npm install" },
  "pnpm-lock.yaml": { tool: "pnpm", args: ["outdated", "-r", "--format", "json"], add: "pnpm add" },
};
// The installed package's own word on where it comes from.
const repoIn =
  (folder: string) =>
  (name: string, folders: string[]): string | null => {
    const file = [join(folder, "node_modules", name), ...folders].map((at) => join(at, "package.json")).find((at) => existsSync(at));
    try {
      return file ? githubOf(record(JSON.parse(readFileSync(file, "utf8")))?.["repository"]) : null;
    } catch {
      return null;
    }
  };

// What another part of the project decides the version of, and that part's name; null for a package that's free to move.
// Node's types go with the Node the app runs on, and Expo's SDK pins React Native and what's built for it: the newest of
// one of those is a mistake, however far behind it looks.
const EXPO = /^(?:react|react-dom|react-native|react-native-.*|@react-native\/.*|@react-native-.*|expo-.*|@expo\/.*|jest-expo|@types\/react|metro.*)$/;
export function pinnedBy(home: string, folder: string): (one: Behind) => string | null {
  const read = (path: string): string => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  const json = (path: string): Record<string, unknown> => {
    try {
      return record(JSON.parse(read(path))) ?? {};
    } catch {
      return {};
    }
  };
  const said = [
    ...[".nvmrc", ".node-version"].map((name) => read(join(folder, name)) || read(join(home, name))),
    /^nodejs\s+(\S+)/m.exec(read(join(home, ".tool-versions")))?.[1] ?? "",
    text(record(json(join(folder, "package.json"))["engines"])?.["node"]),
  ].flatMap((words) => /\d+/.exec(words)?.[0] ?? []);
  const node = said.length ? Number(said[0]) : null;
  const manifests = gitOut(home, "ls-files", "-z", "--", ":(glob)**/package.json").split("\0").filter(Boolean);
  const expo = manifests.find((file) => record(json(join(home, file))["dependencies"])?.["expo"]);
  const bundled = expo
    ? [dirname(join(home, expo)), folder].flatMap((at) => Object.keys(json(join(at, "node_modules/expo/bundledNativeModules.json"))))
    : [];
  return (one) => {
    if (one.name === "@types/node" && one.big)
      return node !== null && (parts(one.to)?.[0] ?? 0) <= node ? null : node === null ? "the Node it runs on" : `Node ${node}`;
    return expo && (EXPO.test(one.name) || bundled.includes(one.name)) ? "Expo's SDK" : null;
  };
}

export async function fileUpdates(
  home: string,
  team: { name: string },
  store: Store,
  { run = exec, get = ask, now = Date.now() }: { run?: Runner; get?: Ask; now?: number } = {}
): Promise<string> {
  const lockfile = lockfiles(home).find((file) => REPORTS[basename(file)]);
  const how = lockfile ? REPORTS[basename(lockfile)] : undefined;
  if (!lockfile || !how) return "nothing to do: only npm's and pnpm's packages are looked at, and there's no package-lock.json or pnpm-lock.yaml";
  const folder = join(home, dirname(lockfile));
  const ran = await run(how.tool, how.args, folder);
  if (ran.failed) return `failed: ${how.tool} outdated ${ran.failed === "missing" ? "isn't installed here" : "didn't finish in a minute"}`;
  let report: unknown = null;
  try {
    // Nothing behind is nothing printed.
    report = ran.stdout.trim() ? JSON.parse(ran.stdout) : ran.stderr.trim() ? null : {};
  } catch {
    // Not a report: said below.
  }
  const all = readOutdated(report, repoIn(folder));
  if (!all)
    return `failed: ${how.tool} outdated: ${(text(record(record(report)?.["error"])?.["summary"]) || ran.stderr || ran.stdout).trim().split("\n")[0]?.slice(0, 200) || "it printed no report"}`;

  const pinned = pinnedBy(home, folder);
  const behind = all.filter((one) => !pinned(one));
  const left = all.flatMap((one) => (pinned(one) ? [`${one.name} (${pinned(one)})`] : []));

  const tasks = await store.tasks.all();
  const mine = tasks.filter((t) => t.body.includes(MARK));
  let open = mine.filter((t) => t.status !== "done" && t.status !== "rejected").length;
  const filed: string[] = [];
  let waiting = 0;
  for (const group of grouped(behind, new Date(now).toLocaleDateString("sv-SE").slice(0, 7))) {
    const mark = `${MARK}${group.key})`;
    const small = group.key.startsWith("small:");
    // Each step is filed once: rejected, it stays quiet until there's a further one. While one is open, so is what follows it.
    const same = `${MARK}${group.key.slice(0, group.key.lastIndexOf(":") + 1)}`;
    if (mine.some((t) => t.body.includes(mark) || (t.body.includes(same) && t.status !== "done" && t.status !== "rejected"))) continue;
    if (open >= MOST) {
      waiting++;
      continue;
    }
    const notes = small ? [] : await crossed(group.packages[0] as Behind, get);
    const { repo } = group.packages[0] as Behind;
    const words = notes.length
      ? asData(
          repo ?? "the release notes'",
          `What ${repo}'s release notes say breaks`,
          notes.map((note) => `${note.tag} (${note.url})\n${breaking(note.body)}`).join("\n\n")
        ).join("\n")
      : `The release notes weren't found from here${repo ? ` (https://github.com/${repo}/releases)` : ""}: read what they say breaks before you start.`;
    const body = [
      `${how.tool} says ${group.packages.length === 1 ? "this is" : "these are"} behind, beside ${lockfile}:\n${group.packages.map((one) => `- ${one.name} ${one.from} to ${one.to}${one.dev ? " (only builds or tests the app)" : ""}`).join("\n")}`,
      small
        ? "Each is a step its maker says breaks nothing. Take them together."
        : `${group.packages.some((one) => one.name === "expo") ? "Expo's SDK pins React Native and what's built for it: once expo is moved, `npx expo install --fix` moves those with it.\n\n" : ""}${group.packages.length > 1 ? "They come from one place, so they move together.\n\n" : ""}${words}`,
      `Move them with ${how.tool} (\`${how.add} ${group.packages
        .slice(0, 3)
        .map((one) => `${one.name}@${one.to}`)
        .join(
          " "
        )}${group.packages.length > 3 ? " …" : ""}\`), change what they break, and run the gate. Nothing else changes in the same branch. If one has to stay behind, say why here.`,
      mark,
    ].join("\n\n");
    filed.push((await addTask(store, team.name, { title: group.title.slice(0, 120), kind: "chore", body }, "upkeep")).id);
    open++;
  }
  const more = [
    waiting ? `; ${waiting} more wait${waiting === 1 ? "s" : ""} for the ones filed to close` : "",
    left.length ? `; left where something else pins them: ${left.slice(0, 8).join(", ")}${left.length > 8 ? ` and ${left.length - 8} more` : ""}` : "",
  ].join("");
  return filed.length ? `filed ${filed.map((id) => `#${id}`).join(" ")}${more}` : `nothing new is behind${more}`;
}
