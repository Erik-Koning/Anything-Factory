// Vulnerable packages are a finding. After merges, when a lockfile isn't the one last audited (and once a week when it
// is: advisories arrive for packages that didn't change), the package manager's own audit of what ships runs beside
// it, and each package with an advisory at high or critical is one finding.
//
// The audit asks the registry the install already uses, so that registry is sent the names and versions of the
// packages. team.json's "security": {"audit": false} turns it off. A registry that can't be reached, or a report that
// can't be read, is a line in the log and nothing more: it's tried again at the next check, and never fails a merge.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type Advisory, array, FILED_FROM, rank, record, text, type Tool, type Vulnerable, vulnerable, worstFirst } from "./advisories.ts";
import { LANGUAGE_TOOLS } from "./packages-languages.ts";
import { readJson, writeJson } from "./util.ts";

// npm's report (npm audit --json, auditReportVersion 2): one entry per package, its advisories in `via` (an entry
// there that's only a name is another package's advisory reaching this one), the packages that depend on it in
// `effects`. Null when it isn't a report (offline, npm prints {"message": …, "error": {…}}).
export function readNpm(report: unknown): Vulnerable[] | null {
  const entries = record(record(report)?.["vulnerabilities"]);
  if (!entries) return null;
  const entry = (name: string): Record<string, unknown> => record(entries[name]) ?? {};
  const found: Vulnerable[] = [];
  for (const name of Object.keys(entries)) {
    const own = array(entry(name)["via"])
      .map(record)
      .filter((via) => via !== null)
      .map((via) => ({ title: text(via["title"]), severity: text(via["severity"]), url: text(via["url"]), affects: text(via["range"]), fixed: null }));
    // The app's own dependencies that bring it: up through what depends on it.
    const through = new Set<string>();
    const seen = new Set([name]);
    for (const queue = array(entry(name)["effects"]).map(text); queue.length;) {
      const next = queue.shift() ?? "";
      if (!next || seen.has(next)) continue;
      seen.add(next);
      if (entry(next)["isDirect"] === true) through.add(next);
      queue.push(...array(entry(next)["effects"]).map(text));
    }
    const fixIn = entry(name)["fixAvailable"];
    const fixTo = record(fixIn);
    const fix = fixTo
      ? `${text(fixTo["name"])} ${text(fixTo["version"])}${fixTo["isSemVerMajor"] === true ? " (a major version up)" : ""}`
      : fixIn === true
        ? "a version package.json's ranges already allow (npm audit fix moves the lockfile to it)"
        : null;
    const one = vulnerable(name, own, { direct: entry(name)["isDirect"] === true, through: [...through].sort(), fix });
    if (one) found.push(one);
  }
  return worstFirst(found);
}

// pnpm's report (pnpm audit --json): one entry per advisory, with the package it's in and the paths that reach it
// (importer>dependency>…>package). Null when it isn't a report.
export function readPnpm(report: unknown): Vulnerable[] | null {
  const entries = record(record(report)?.["advisories"]);
  if (!entries) return null;
  const byName = new Map<string, { advisories: Advisory[]; direct: boolean; through: Set<string> }>();
  for (const value of Object.values(entries)) {
    const advisory = record(value);
    const name = text(advisory?.["module_name"]);
    if (!advisory || !name) continue;
    const pkg = byName.get(name) ?? { advisories: [], direct: false, through: new Set<string>() };
    byName.set(name, pkg);
    pkg.advisories.push({
      title: text(advisory["title"]),
      severity: text(advisory["severity"]),
      url: text(advisory["url"]),
      affects: text(advisory["vulnerable_versions"]),
      fixed: text(advisory["patched_versions"]) || null,
    });
    for (const finding of array(advisory["findings"]))
      for (const path of array(record(finding)?.["paths"]).map(text)) {
        const [, ...chain] = path.split(">");
        if (chain.length === 1) pkg.direct = true;
        else if (chain[0]) pkg.through.add(chain[0]);
      }
  }
  const found: Vulnerable[] = [];
  for (const [name, pkg] of byName) {
    const one = vulnerable(name, pkg.advisories, { direct: pkg.direct, through: [...pkg.through].sort(), fix: null });
    if (one) found.push(one);
  }
  return worstFirst(found);
}

const NPM: Tool = { tool: "npm", args: ["audit", "--omit=dev", "--json"], read: readNpm };
const NODE_TOOLS: Record<string, Tool> = {
  "package-lock.json": NPM,
  "npm-shrinkwrap.json": NPM,
  "pnpm-lock.yaml": { tool: "pnpm", args: ["audit", "--prod", "--json"], read: readPnpm },
};
const TOOLS: Record<string, Tool> = { ...NODE_TOOLS, ...LANGUAGE_TOOLS };
// Lockfiles whose manager's audit isn't read: said once, not audited.
const NODE_UNREAD = ["yarn.lock", "bun.lock", "bun.lockb"];
const LANGUAGE_UNREAD = ["poetry.lock", "Pipfile.lock"];
// At most this many a round of Node's, and as many of the other languages'.
const MOST = 5;
const LIMIT_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;
const WEEK_MS = 7 * DAY_MS;

// The lockfiles the repository tracks (so none under node_modules), nearest the root first: Node's, and with `every`
// (team.json's "audit": "all") the other languages' too.
export function lockfiles(home: string, every = false): string[] {
  const names = [...Object.keys(NODE_TOOLS), ...NODE_UNREAD, ...(every ? [...Object.keys(LANGUAGE_TOOLS), ...LANGUAGE_UNREAD] : [])];
  try {
    return execFileSync("git", ["ls-files", "-z", "--", ...names.map((name) => `:(glob)**/${name}`)], {
      cwd: home,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split("\0")
      .filter((path) => path && !path.split("/").includes("node_modules") && existsSync(join(home, path)))
      .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  } catch {
    return [];
  }
}

export interface Ran {
  stdout: string;
  stderr: string;
  // Why it gave no output to read: the tool isn't there, or it ran out of time.
  failed?: "missing" | "timeout";
}
export type Runner = (tool: string, args: string[], cwd: string) => Promise<Ran>;

// Both audits exit 1 when they find something, so the exit status says nothing: what they print does.
export const exec: Runner = (tool, args, cwd) =>
  new Promise((done) => {
    execFile(
      tool,
      args,
      { cwd, encoding: "utf8", timeout: LIMIT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, NO_COLOR: "1", NO_UPDATE_NOTIFIER: "1" } },
      (error, stdout, stderr) => {
        const failure = error as (Error & { code?: unknown; killed?: boolean }) | null;
        done({
          stdout,
          stderr,
          ...(failure?.code === "ENOENT" ? { failed: "missing" as const } : failure?.killed ? { failed: "timeout" as const } : {}),
        });
      }
    );
  });

// What a tool said went wrong, in a line: its own message, without the decoration.
const saidWrong = (ran: Ran, report: unknown): string => {
  const message = text(record(report)?.["message"]);
  if (message) return message.slice(0, 200);
  const line = `${ran.stderr}\n${ran.stdout}`
    .split("\n")
    .map((each) => each.replace(/^[\s│├╰─▶×]+/u, "").trim())
    .find((each) => each && !/^npm warn/i.test(each));
  return (line ?? "it printed no report").slice(0, 200);
};

const missing = (tool: Tool): string => `${tool.tool} isn't installed here`;
// One lockfile's audit: what's vulnerable, or why nothing could be told.
export async function auditLockfile(home: string, lockfile: string, run: Runner = exec): Promise<{ command: string; vulnerable: Vulnerable[] } | string> {
  const tool = TOOLS[basename(lockfile)];
  if (!tool) return `${basename(lockfile)} isn't a lockfile a6g audits`;
  const ran = await run(tool.tool, tool.args, join(home, dirname(lockfile)));
  if (ran.failed === "missing") return missing(tool);
  if (ran.failed === "timeout") return `${tool.tool} audit didn't finish in ${LIMIT_MS / 1000} seconds`;
  let report: unknown = null;
  try {
    // A tool may say what it's doing before its report.
    report = (tool.parse ?? JSON.parse)(ran.stdout.slice(Math.max(0, ran.stdout.search(/^[{[]/m))));
  } catch {
    // Not a report: said below.
  }
  const beside = (tool.manifests ?? []).map((name) => join(home, dirname(lockfile), name)).filter((file) => existsSync(file));
  const vulnerable = tool.read(report, beside.map((file) => readFileSync(file, "utf8")).join("\n"));
  return vulnerable ? { command: `${tool.tool} ${tool.args.filter((arg) => arg !== "--json").join(" ")}`, vulnerable } : saidWrong(ran, report);
}

// state/package-audit.json: each lockfile as it was when last audited (or last said to be one a6g doesn't audit).
// `named`: each package it named at high or critical, with the advisories it did so for.
interface Named {
  name: string;
  advisories: string[];
}
interface AuditedFile {
  hash: string;
  at: string;
  named?: Named[];
  // The tool that would have audited it isn't here.
  missing?: string;
  // Its last try didn't work, and why: tried again a day later, or when the file changes.
  failed?: { at: string; why: string };
}
type Audited = Record<string, AuditedFile>;
const auditedFile = (state: string): string => join(state, "package-audit.json");
const readAudited = (state: string): Audited => {
  try {
    return (record(readJson(auditedFile(state))) ?? {}) as Audited;
  } catch {
    return {};
  }
};

export interface AuditRound {
  // One line each, for the check's log.
  said: string[];
  // The lockfiles whose audit gave a report.
  audited: { lockfile: string; command: string; vulnerable: Vulnerable[] }[];
  // What to remember once the round's findings are filed (recordAudited).
  seen: Audited;
}

// Audits the lockfiles that are due: changed since their last audit, or audited a week ago or more.
export async function auditPackages(
  home: string,
  state: string,
  { now = Date.now(), run = exec, every = false }: { now?: number; run?: Runner; every?: boolean } = {}
): Promise<AuditRound> {
  const round: AuditRound = { said: [], audited: [], seen: {} };
  const before = readAudited(state);
  const all = lockfiles(home, every);
  const audits = [NODE_TOOLS, LANGUAGE_TOOLS].flatMap((tools) => {
    const these = all.filter((lockfile) => tools[basename(lockfile)]);
    if (these.length > MOST) round.said.push(`packages: ${these.length} lockfiles, and the ${MOST} nearest the root are audited`);
    return these.slice(0, MOST);
  });
  for (const lockfile of [...audits, ...all.filter((each) => !TOOLS[basename(each)])]) {
    const hash = createHash("sha256")
      .update(readFileSync(join(home, lockfile)))
      .digest("hex");
    const last = before[lockfile];
    const same = last?.hash === hash;
    if (same && now - Date.parse(last.failed?.at ?? last.at) < (last.missing || last.failed ? DAY_MS : WEEK_MS)) continue;
    const mark: AuditedFile = { hash, at: new Date(now).toISOString() };
    if (!TOOLS[basename(lockfile)]) {
      round.said.push(
        `packages: ${lockfile} isn't audited (${NODE_UNREAD.includes(basename(lockfile)) ? "npm's and pnpm's" : "pip-audit's and uv's"} audits are the ones read)`
      );
      round.seen[lockfile] = mark;
      continue;
    }
    const result = await auditLockfile(home, lockfile, run);
    if (typeof result === "string") {
      round.said.push(`the package audit of ${lockfile} didn't run: ${result}`);
      // Every Node project has npm, so one that's gone is tried at each check. The others' tools are each someone's to
      // install, and some never work on a project as it is (a requirements.txt that pins nothing), so that's said once a
      // day. What the file's last audit named still stands.
      const tool = LANGUAGE_TOOLS[basename(lockfile)];
      if (tool && result === missing(tool)) round.seen[lockfile] = { ...mark, missing: tool.tool };
      else if (tool) round.seen[lockfile] = { ...(same && last.named ? last : mark), failed: { at: mark.at, why: result } };
      continue;
    }
    const names = result.vulnerable.map((pkg) => pkg.name);
    round.said.push(
      names.length
        ? `packages: ${lockfile} has ${names.length} with an advisory at high or critical (${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""})`
        : `packages: ${lockfile} has none with an advisory at high or critical`
    );
    round.audited.push({ lockfile, ...result });
    round.seen[lockfile] = {
      ...mark,
      named: result.vulnerable.map((pkg) => ({ name: pkg.name, advisories: auditSignature(pkg).split("\n").filter(Boolean) })),
    };
  }
  return round;
}

// Remembers what a round audited, so it's next due when a lockfile changes or a week has passed.
export function recordAudited(state: string, round: AuditRound): void {
  if (Object.keys(round.seen).length) writeJson(auditedFile(state), { ...readAudited(state), ...round.seen });
}

// The finding's key, what makes it a different failure (a new advisory at high or critical), and its text.
export const auditKey = (lockfile: string, name: string): string => `audit:${lockfile}:${name}`;
export const auditSignature = (pkg: Vulnerable): string =>
  pkg.advisories
    .filter((advisory) => rank(advisory.severity) >= FILED_FROM)
    .map((advisory) => advisory.url || advisory.title)
    .sort()
    .join("\n");
export function auditFinding(lockfile: string, command: string, pkg: Vulnerable, at: string): { title: string; body: string } {
  const whose = pkg.direct
    ? "one of the app's own dependencies"
    : `a package that comes with ${pkg.through.length ? pkg.through.join(", ") : "another"}, not one the app names itself`;
  const lines = pkg.advisories.map((advisory) =>
    `- ${advisory.severity}: ${advisory.title} (in ${advisory.affects || "every version"}${advisory.fixed ? `; fixed in ${advisory.fixed}` : ""}) ${advisory.url}`.trimEnd()
  );
  const fix = pkg.fix ? `What the audit says moves the app off it: ${pkg.fix}.` : "";
  const how = pkg.direct
    ? "Move it to a fixed version"
    : `Move ${pkg.through.length ? pkg.through.join(" or ") : "the dependency that brings it"} to a version that brings a fixed one (or pin a fixed one with an override where there's no such release)`;
  return {
    title: `Vulnerable package: ${pkg.name} (${pkg.severity})`.slice(0, 120),
    body: `The audit of what ships (${command}, beside ${lockfile}) at ${at.slice(0, 9)} names ${pkg.name}, ${whose}:\n${lines.join("\n")}\n\n${fix ? `${fix} ` : ""}${how}, run the gate, and run the audit again to see it no longer names ${pkg.name}. Nothing else changes in the same branch. If the advisory can't reach the way the app uses the package, that's the operator's call: say why, and they reject this finding, which then stays quiet until a new advisory names the package.`,
  };
}

// --- For the app checklist (lib/ready.ts) ---------------------------------------------------------------------------

// Whether every lockfile a6g audits was, as it is now, when the oldest of those audits was, and the packages they named.
// A lockfile whose manager's audit isn't read can't be shown here, and an app with none has nothing that was audited.
// The other languages' count on a team that has them audited (`every`), and nowhere are they spoken of on another.
export function auditedNow(
  home: string,
  state: string,
  every = false
): { problems: string[]; at: string | null; named: (Named & { lockfile: string })[] } {
  const before = readAudited(state);
  const problems: string[] = [];
  const times: string[] = [];
  const named: (Named & { lockfile: string })[] = [];
  const all = lockfiles(home, every);
  if (!all.length) problems.push("no lockfile says which packages the app ships: register a check for this line, or leave it out if it ships none");
  const past = [NODE_TOOLS, LANGUAGE_TOOLS].flatMap((tools) => all.filter((lockfile) => tools[basename(lockfile)]).slice(MOST));
  for (const lockfile of all) {
    if (!TOOLS[basename(lockfile)] || past.includes(lockfile)) {
      problems.push(
        `${lockfile} isn't ${past.includes(lockfile) ? `among the ${MOST} nearest the root, which are the ones audited` : "one a6g audits"}: register a check for this line`
      );
      continue;
    }
    const hash = createHash("sha256")
      .update(readFileSync(join(home, lockfile)))
      .digest("hex");
    const last = before[lockfile];
    if (last?.missing) problems.push(`${lockfile} hasn't been audited: ${last.missing} isn't installed here`);
    else if (last?.hash !== hash)
      problems.push(`${lockfile} ${last ? "changed since its audit" : "hasn't been audited"}: the check after the next merge does it`);
    else if (last.failed && !last.named) problems.push(`${lockfile} hasn't been audited: ${last.failed.why}`);
    else if (!last.named) problems.push(`${lockfile}'s audit didn't keep what it named: the next one does, within a week or when the file changes`);
    else {
      times.push(last.at);
      named.push(...last.named.map((pkg) => ({ lockfile, ...pkg })));
    }
  }
  return { problems, at: times.sort()[0] ?? null, named };
}

// Licences that ask something of an app that ships the package, and packages that name none. "MIT OR GPL-3.0" leaves
// the choice, so it's fine; "MIT AND GPL-3.0" doesn't.
const ASKS = /^\(?(?:A?GPL|SSPL|BUSL|BSL-1\.1|CC-BY-NC|EUPL|OSL|Commons-Clause|UNLICENSED|SEE LICEN[CS]E)/i;
export function licenceProblem(licence: string | null): string | null {
  if (!licence) return "names no licence";
  const free = licence.split(/\s+OR\s+/i).some((choice) => !choice.split(/\s+AND\s+/i).some((part) => ASKS.test(part.trim())));
  return free ? null : `is under ${licence}`;
}
// The licences of what ships, read from each package-lock.json (npm writes them there) or the installed package. Any
// other lockfile names none.
export function licencesNow(home: string, allow: string[], every = false): { problems: string[]; packages: number } {
  const all = lockfiles(home, every);
  const problems: string[] = all.length
    ? []
    : ["no lockfile says which packages the app ships: register a check for this line, or leave it out if it ships none"];
  let packages = 0;
  for (const lockfile of all) {
    if (TOOLS[basename(lockfile)]?.tool !== "npm") {
      problems.push(`${lockfile} names no licences: register a check for this line`);
      continue;
    }
    let listed: Record<string, unknown> | null = null;
    try {
      listed = record(record(JSON.parse(readFileSync(join(home, lockfile), "utf8")))?.["packages"]);
    } catch {
      // Not a lockfile npm would read: said below.
    }
    if (!listed) {
      problems.push(`${lockfile} lists no packages (npm 7 or later writes them)`);
      continue;
    }
    for (const [path, value] of Object.entries(listed)) {
      const entry = record(value);
      const name = path.split("node_modules/").at(-1) ?? "";
      if (!path.includes("node_modules/") || !entry || entry["link"] === true || entry["dev"] === true || entry["devOptional"] === true) continue;
      packages++;
      let licence = text(entry["license"]);
      if (!licence)
        try {
          licence = text(record(readJson(join(home, dirname(lockfile), path, "package.json")))?.["license"]);
        } catch {
          // Not installed, or unreadable: it names none.
        }
      const problem = allow.includes(name) ? null : licenceProblem(licence || null);
      if (problem) problems.push(`${name} ${problem}`);
    }
  }
  return { problems: [...new Set(problems)], packages };
}
