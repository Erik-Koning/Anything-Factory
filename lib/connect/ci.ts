// The files a host's checks are made of (team.json gate.ci): a branch that changes one says how it's checked itself, so
// it needs the operator, as one that checks less does. Known by their names; by what the CI's own files take in (GitHub's
// actions kept in the repository, GitLab's local includes, each followed); and by the team's own list (gate.ciFiles),
// which is where the scripts those jobs run belong: what a job runs isn't read here.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";

const KNOWN = [
  /^\.github\/(?:workflows|actions)\//i,
  /(?:^|\/)action\.ya?ml$/i,
  /^\.gitlab-ci\.ya?ml$/i,
  /^\.gitlab\//i,
  /^\.(?:circleci|buildkite|semaphore|teamcity|woodpecker)\//i,
  /^\.?(?:drone|travis|cirrus|woodpecker|appveyor|buildspec|cloudbuild)\.(?:ya?ml|star|jsonnet)$/i,
  /(?:^|\/)azure-pipelines/i,
  /(?:^|\/)bitbucket-pipelines\.ya?ml$/i,
  /(?:^|\/)Jenkinsfile/i,
];

const bare = (value: string): string => value.trim().replace(/\s+#.*$/, "").replace(/^(["'])(.*)\1$/, "$2").trim(); // prettier-ignore

// What a GitLab configuration takes in from its own repository: `include: a.yml`, a list, `local:`, and a child
// pipeline's (trigger: include:). The project's, a template's and an address's aren't files a branch here can change.
export function includesOf(text: string): string[] {
  const out: string[] = [];
  const take = (value: string): void => {
    const path = bare(value);
    // One it names somewhere else in the file could be any.
    if (/^[*!&]/.test(path) && !path.includes("/")) out.push("**.yml", "**.yaml");
    else if (path && !/^[a-z]+:\/\//i.test(path)) out.push(path.replace(/^\.?\//, ""));
  };
  const lines = text.split(/\r?\n/).filter((line) => line.trim() && !/^\s*#/.test(line));
  for (let i = 0; i < lines.length; i++) {
    const found = /^(\s*(?:-\s+)?)["']?include["']?\s*:(?:\s+(.*))?$/.exec(lines[i] ?? "");
    if (!found) continue;
    let inline = (found[2] ?? "").replace(/^#.*$/, "").trim();
    if (/^[[{]/.test(inline)) {
      const open = (value: string): number => (value.match(/[[{]/g)?.length ?? 0) - (value.match(/[\]}]/g)?.length ?? 0);
      while (open(inline) > 0 && i + 1 < lines.length) inline += ` ${(lines[++i] ?? "").trim()}`;
      for (const part of inline.split(/[,[\]{}]/)) {
        const [, key, value = ""] = /^\s*["']?(\w+)["']?\s*:\s+(.*)$/.exec(part) ?? [];
        if (key === "local") take(value);
        else if (!key && part.trim()) take(part);
      }
      continue;
    }
    if (inline) {
      take(inline);
      continue;
    }
    const at = found[1]?.length ?? 0;
    let item: number | null = null;
    for (; i + 1 < lines.length; i++) {
      const line = lines[i + 1] ?? "";
      const indent = /^\s*/.exec(line)?.[0].length ?? 0;
      const dash = /^\s*-(?:\s|$)/.test(line);
      if (indent < at || (indent === at && !dash)) break;
      const [, local] = /^\s*(?:-\s+)?["']?local["']?\s*:\s+(.*)$/.exec(line) ?? [];
      if (local !== undefined) {
        take(local);
        continue;
      }
      if (!dash) continue;
      item ??= indent;
      const [, alone = ""] = /^\s*-\s+(.*)$/.exec(line) ?? [];
      if (indent === item && alone && !/^["']?\w+["']?\s*:(?:\s|$)/.test(alone)) take(alone);
    }
  }
  return out;
}

// GitLab's wildcards: * within a folder, ** through them. A variable could be anything.
function matching(path: string): RegExp {
  const body = path
    .split(/(\*\*|\*|\$\{?\w+\}?)/)
    .map((part) => (part === "*" ? "[^/]*" : part === "**" || part.startsWith("$") ? ".*" : part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`);
}

const read = (home: string, ...args: string[]): string =>
  spawnSync("git", args, { cwd: home, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout ?? "";

// Those of `changed` that the checks are made of, as any of these commits has them: where the branch began, what it
// merges into, and the branch. `config`: where a GitLab project keeps its configuration, if not .gitlab-ci.yml.
export function ciFilesIn(home: string, refs: string[], changed: string[], { own, config }: { own: string[]; config: string | null }): string[] {
  const rules = [...KNOWN, ...own.map((rule) => new RegExp(rule))];
  for (const ref of new Set(refs)) {
    const files = read(home, "ls-tree", "-r", "--name-only", "-z", ref).split("\0").filter(Boolean); // prettier-ignore
    // An action kept in the repository is its whole folder: action.yml names the script or the image beside it.
    const uses = read(home, "grep", "-h", "-I", "-E", "uses:", ref, "--", ".github", ":(glob)**/action.yml", ":(glob)**/action.yaml");
    for (const [, path = ""] of uses.matchAll(/uses["']?\s*:\s*["']?\.\/([^\s"'#@]+)/g)) {
      const folder = posix.normalize(path).replace(/\/$/, "");
      if (folder !== "." && !folder.startsWith("..")) rules.push(new RegExp(`^${folder.replace(/[.+?^${}()|[\]\\*]/g, "\\$&")}(?:/|$)`));
    }
    const seen = new Set<string>();
    const queue = [config ?? ".gitlab-ci.yml"];
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      if (seen.has(path)) continue;
      seen.add(path);
      const rule = matching(path);
      rules.push(rule);
      for (const file of files) if (rule.test(file)) queue.push(...includesOf(read(home, "cat-file", "blob", `${ref}:${file}`)));
    }
  }
  return changed.filter((path) => rules.some((rule) => rule.test(path)));
}
