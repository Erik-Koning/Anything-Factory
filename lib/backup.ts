// A team in one file: what a6g backup writes and a6g restore reads back (lib/commands/backup.ts).
//
// What's in it is a list, not whatever happens to be there: the task graph, the team's own files in .a6g/, the records
// a merge and a release depend on, and what the run folder knows that nothing else does (a pause, the budget, which of
// the operator's words were acted on). The code isn't: it's in the repository. Nor is anything that belongs to one
// machine (threads, prompts, locks, the lease), nor any key: secrets are in the machine's secret store, which this
// never reads, and a value that looks like a live one is left out of whatever holds it, and said. The audit trail is
// there entry for entry, or not at all: with a line changed it would no longer check out. The backup says itself what it
// doesn't have (NOT_IN_IT, Contents.leftOut), and so do both commands.
//
// The file: gzip over a line of JSON that says what it is, with the digest of the rest, and then the rest. It isn't
// encrypted, and it holds stakeholders' names and addresses, so it's written for its owner alone, and the guard keeps
// every agent from it by its name.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { FACTORY_DATA, readable } from "./data.ts";
import { isSecretFile } from "./policies.ts";
import { shapesIn, withoutSecrets } from "./secrets.ts";
import { COLLECTIONS, type Counts, countsOf } from "./tasks/migrate.ts";
import { type Doc, Refused } from "./tasks/model.ts";
import type { DataMark } from "./tasks/data.ts";
import type { UsageDay } from "./tasks/spend.ts";
import type { Collection, Store } from "./tasks/store.ts";
import { everyEntry, type TrailEntry, type TrailHead } from "./tasks/trail.ts";
import { TEAM_NAME } from "./config.ts";

export const EXTENSION = ".a6g-backup";
const FORMAT = "a6g-backup";
const FORMAT_VERSION = 1;
// What no backup has, in the words the file, the commands and the guide say it in.
export const NOT_IN_IT = [
  "the code (git has it)",
  "keys (connect them again)",
  "the organisation's own rules (they belong to the installation)",
  "what one machine has for itself (threads, what was running, the lead's lease)",
  "the pictures and whole output that checks and walks left",
] as const;

// The team's records in .a6g/run/state: folders of them, and single files.
const STATE = [
  ...["reviews", "security", "ux", "checks", "merges", "evidence", "sweeps", "walks", "bench", "releases", "previews", "faults", "migrations"],
  ...[
    "harness-allow",
    "e2e",
    "drain",
    "log.md",
    "merges.log",
    "verify.log",
    "pages.json",
    "package-audit.json",
    "rehearsals.json",
    "verify-filed.json",
    "verify-last.json",
    "production-names.json",
  ],
];
// What the run folder (~/.a6g/runs/<team>) knows that nothing else does.
const RUN = [
  ...["paused", "complete", "idle", "hold.json", "budget.json", "agreement.json", "spend.json", "planner-notes.json"],
  ...["controls-applied", "signatures-used.json", "sealed-opened.json", "replies", "dispatch.jsonl", "handoffs-history.json"],
  ...["release-agreed.json", "release-yes.json", "contact.json", "last-push"],
  // Which asks were refused, and which are known to be the operator's: without them a forged one would be looked at anew.
  ...["controls-refused.json", "controls-trusted.jsonl", "controls-made.jsonl", "controls-looked.json", "release-elsewhere.json"],
  // The same of the approvals: without them, one nobody gave would be taken as it stands.
  ...["approvals-trusted.jsonl", "approvals-made.jsonl"],
];
// Records are text. A gate's whole output and a walk's pictures are neither small nor needed to go on.
const TEXT = /\.(?:json|jsonl|md|log|txt)$|^drain$/;
const GATE_OUTPUT = /^merges\/.*\.log$/;
// What a walk under way has beside its record: the sign-in it began with, its browser's port and token, what that printed.
const WALK_UNDER_WAY = /^walks\/[^/]+\/(?!walk\.json$)/;
const LARGEST = 5 * 1024 * 1024;

export interface BackupHeader {
  format: typeof FORMAT;
  version: number;
  team: string;
  at: string;
  factory: string;
  machine: string;
  store: "files" | "mongo";
  counts: Counts;
  files: number;
  // What isn't in it, for whoever opens it.
  without: readonly string[];
  sha256: string;
}
// A file's text, or its bytes where they aren't text.
export type FileContent = string | { base64: string };
type Files = Record<string, FileContent>;
export interface Contents {
  graph: Record<(typeof COLLECTIONS)[number], Doc[]>;
  usage: UsageDay[];
  // The form the data is in (lib/data.ts), where the team's store says one.
  data?: DataMark;
  // The audit trail, for a team that keeps one: every entry as it is, and where it ends.
  trail?: { entries: TrailEntry[]; head: TrailHead & { from: number } };
  // By where they go back to: the checkout's .a6g/, its .a6g/run/state/, and the run folder.
  files: { team: Files; state: Files; run: Files };
  // What was left out of this one, and why, in words.
  leftOut: string[];
}
export interface Backup {
  header: BackupHeader;
  contents: Contents;
}

// --- Reading a team ----------------------------------------------------------------------------------------------------

// The files of some folders and names under `dir`, by their path from it. Links aren't followed, and what holds a secret
// or is too large is left out and said.
const asKept = (bytes: Buffer): FileContent => {
  const text = bytes.toString("utf8");
  return Buffer.from(text).equals(bytes) ? text : { base64: bytes.toString("base64") };
};
const bytesOf = (content: FileContent): Buffer => (typeof content === "string" ? Buffer.from(content) : Buffer.from(content.base64, "base64"));

function filesIn(dir: string, tops: readonly string[], skipped: string[], wanted: (path: string) => boolean = () => true): Files {
  const found: Files = {};
  const look = (path: string): void => {
    const from = relative(dir, path);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory()) for (const name of readdirSync(path).sort()) look(join(path, name));
    if (!stat?.isFile() || !wanted(from)) return;
    if (isSecretFile(path)) return void skipped.push(`${from}: a file that holds secrets`);
    if (stat.size > LARGEST) return void skipped.push(`${from}: ${Math.round(stat.size / 1024 / 1024)} MB`);
    const bytes = readFileSync(path);
    const live = shapesIn(bytes.toString("latin1"));
    if (live.length) skipped.push(`${from}: ${live.join(", ")} in it`);
    else found[from] = asKept(bytes);
  };
  for (const top of tops) look(join(dir, top));
  return found;
}

// Every text in a value, with a line that holds a live credential left out.
function clean<T>(value: T, where: string, left: string[]): T {
  if (typeof value === "string") {
    if (!shapesIn(value).length) return value;
    left.push(`${where}: ${shapesIn(value).join(", ")}`);
    return withoutSecrets(value) as T;
  }
  if (Array.isArray(value)) return value.map((one) => clean(one, where, left)) as T;
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, where, left)])) as T;
  return value;
}

// Every document of one collection: the asks a machine refused too (lib/control-trust.ts), whose numbers are taken.
async function every(store: Store, name: (typeof COLLECTIONS)[number]): Promise<Doc[]> {
  if (name !== "controls" || !store.sifted) return (store[name] as Collection<Doc>).all();
  const { kept, refused } = await store.sifted();
  return [...kept, ...refused.map(({ control }) => control)].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

// The trail as it is, or null and why not. An entry holds none of anyone's text, but one that looked as if it held a key
// couldn't be mended: its hash stands for every word of it.
async function trailIn(store: Store, skipped: string[]): Promise<Contents["trail"] | null> {
  const head = await store.trail.head();
  if (!head) return null;
  const entries: TrailEntry[] = [];
  const live = new Set<string>();
  for await (const entry of everyEntry(store.trail)) {
    entries.push(entry);
    for (const shape of shapesIn(JSON.stringify(entry))) live.add(shape);
  }
  if (!live.size) return { entries, head: { seq: head.seq, hash: head.hash, from: head.from } };
  skipped.push(`the whole audit trail (${entries.length} entries): ${[...live].join(", ")} in it, and it can't be put right without breaking it`);
  return null;
}

// The team as it stands. The run folder is read before the store: an ask made meanwhile is then one that's yet to be
// acted on, never a number that's done with and belongs to no ask, which would swallow the next one.
export async function contentsOf(home: string, run: string, store: Store): Promise<Contents> {
  const skipped: string[] = [];
  const own = join(home, ".a6g");
  const files: Contents["files"] = {
    team: filesIn(
      own,
      readdirSync(own).filter((name) => name !== "run"),
      skipped
    ),
    state: filesIn(join(own, "run", "state"), STATE, skipped, (path) => TEXT.test(path) && !GATE_OUTPUT.test(path) && !WALK_UNDER_WAY.test(path)),
    run: filesIn(run, RUN, skipped),
  };
  const graph = {} as Contents["graph"];
  for (const name of COLLECTIONS) graph[name] = (await every(store, name)).map((doc) => clean(doc, `${name} ${doc.id}`, skipped));
  const [usage, data, trail] = [await store.usage.since("0000-00-00"), await store.data.read(), await trailIn(store, skipped)];
  return { graph, usage, ...(data ? { data } : {}), ...(trail ? { trail } : {}), files, leftOut: skipped };
}

// --- The file ------------------------------------------------------------------------------------------------------------

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
// The same team at rest gives the same digest, whenever it's asked.
export const digestOf = (contents: Contents): string => digest(JSON.stringify(contents));
const countAll = (graph: Contents["graph"]): Counts => Object.fromEntries(COLLECTIONS.map((name) => [name, graph[name].length])) as Counts;
const filesOf = (contents: Contents): number => Object.values(contents.files).reduce((n, group) => n + Object.keys(group).length, 0);

export function pack(contents: Contents, about: Pick<BackupHeader, "team" | "at" | "factory" | "machine" | "store">): Buffer {
  const body = JSON.stringify(contents);
  const header: BackupHeader = {
    format: FORMAT,
    version: FORMAT_VERSION,
    ...about,
    counts: countAll(contents.graph),
    files: filesOf(contents),
    without: NOT_IN_IT,
    sha256: digest(body),
  };
  return gzipSync(`${JSON.stringify(header)}\n${body}`);
}

// A backup read back, or a Refused that says what's wrong with it: nothing is restored from one that doesn't check out.
export function unpack(bytes: Buffer): Backup {
  let text: string;
  try {
    text = gunzipSync(bytes).toString("utf8");
  } catch (error) {
    throw new Refused(`it can't be opened (${(error as Error).message}): it isn't an a6g backup, or it was cut short`);
  }
  const cut = text.indexOf("\n");
  let header: BackupHeader | null = null;
  try {
    header = JSON.parse(text.slice(0, cut)) as BackupHeader;
  } catch {}
  if (header?.format !== FORMAT) throw new Refused("it isn't an a6g backup");
  if (header.version > FORMAT_VERSION) throw new Refused(`a later factory (${header.factory}) wrote it, in a form this one doesn't read: a6g versions`);
  const body = text.slice(cut + 1);
  if (digest(body) !== header.sha256) throw new Refused("its checksum doesn't match what's in it: it was changed or damaged since it was written");
  const contents = JSON.parse(body) as Contents;
  const counts = countAll(contents.graph);
  if (!TEAM_NAME.test(header.team) || COLLECTIONS.some((name) => counts[name] !== header.counts[name]) || filesOf(contents) !== header.files)
    throw new Refused("what it says it holds isn't what it holds");
  return { header, contents };
}

export const backupName = (team: string, at: string): string => `${team}-${at.replace(/\.\d+Z$/, "Z").replaceAll(":", "")}${EXTENSION}`;
// A team's backups in a folder, oldest first. Another team's whose name starts with this one's isn't among them.
export const backupsIn = (dir: string, team: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => name.startsWith(`${team}-`) && /^\d{4}-\d\d-\d\dT\d{6}Z(?:-\d+)?\.a6g-backup$/.test(name.slice(team.length + 1)))
        .sort()
    : [];

// --- Putting one back ----------------------------------------------------------------------------------------------------

// A document as it's compared: its version counts the writes in one store, and starts again in another.
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, inOrder(v)])
        )
      : value;
const asCompared = ({ version: _version, team: _team, ...doc }: Doc & { team?: unknown }): string => JSON.stringify(inOrder(doc));

// The graph and usage into a store that has none of the team's. `resume`: an earlier try stopped part way, so what's
// there already is taken when it's the same.
export async function putGraph(contents: Contents, store: Store, { resume = false }: { resume?: boolean } = {}): Promise<void> {
  if (contents.data) readable(contents.data, FACTORY_DATA, "this one");
  if (!resume) {
    const there = await countsOf(store);
    const taken = COLLECTIONS.filter((name) => there[name] > 0);
    if (taken.length) throw new Refused(`the ${store.kind} store already has this team's ${taken.map((name) => `${name} (${there[name]})`).join(", ")}`);
  }
  for (const name of COLLECTIONS) {
    const target = store[name] as Collection<Doc>;
    const put = async ({ id, version: _version, ...fields }: Doc): Promise<void> => {
      if (await target.createAs(id, fields)) return;
      const there = await target.get(id);
      if (!there || asCompared(there) !== asCompared({ id, version: 0, ...fields }))
        throw new Refused(`${name} ${id} is there already, and isn't what the backup has`);
    };
    const docs = contents.graph[name];
    for (let from = 0; from < docs.length; from += 10) await Promise.all(docs.slice(from, from + 10).map(put));
  }
  await store.usage.publish(contents.usage);
  if (contents.data) await store.data.write(contents.data, await store.data.read());
}

// The trail, where the team has none: "put", or "there" where one is and stays, or "none" where the backup has none.
// `resume`: what an earlier try put there is no other trail.
export async function putTrail(contents: Contents, store: Store, { resume = false }: { resume?: boolean } = {}): Promise<"put" | "there" | "none"> {
  const { trail } = contents;
  const there = await store.trail.read(1, Number.MAX_SAFE_INTEGER);
  const own = new Map(trail?.entries.map((entry) => [entry.seq, entry.hash]));
  if (there.length && !(resume && there.every((entry) => own.get(entry.seq) === entry.hash))) return "there";
  if (!trail) return "none";
  await store.trail.putBack(trail.entries, trail.head);
  return "put";
}

// Refuses files that wouldn't all land where they belong: one named out of its folder, one that holds secrets, or one a
// link in the checkout would carry elsewhere. `root`: from where on nothing may be a link.
export function belong(files: Files, dir: string, root = dir): void {
  for (const path of Object.keys(files)) {
    const to = join(dir, path);
    if (relative(dir, to).startsWith("..") || isSecretFile(to)) throw new Refused(`it holds a file that doesn't belong in ${dir}: ${path}`);
    let at = root;
    for (const part of relative(root, to).split(sep)) {
      at = join(at, part);
      if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Refused(`${at} is a link, so ${path} would be written wherever it leads: take the link out first`);
    }
  }
}

// A backup's files into a checkout and a run folder. Each goes under its own folder, whatever its name says, and none
// that's there is written over.
export function putFiles(files: Files, dir: string): string[] {
  belong(files, dir);
  const kept: string[] = [];
  for (const [path, content] of Object.entries(files)) {
    const to = join(dir, path);
    if (existsSync(to)) {
      if (!readFileSync(to).equals(bytesOf(content))) kept.push(path);
      continue;
    }
    mkdirSync(dirname(to), { recursive: true });
    // The adapters are scripts the team runs.
    writeFileSync(to, bytesOf(content), { mode: typeof content === "string" && content.startsWith("#!") ? 0o755 : 0o644 });
  }
  return kept;
}

// Everything the backup has, held against what's in the store and the folders now: each thing that isn't the same.
export async function differences(contents: Contents, store: Store, dirs: Partial<Record<keyof Contents["files"], string>>): Promise<string[]> {
  const wrong: string[] = [];
  for (const name of COLLECTIONS) {
    const now = new Map((await every(store, name)).map((doc) => [doc.id, asCompared(doc)]));
    for (const doc of contents.graph[name]) if (now.get(doc.id) !== asCompared(doc)) wrong.push(`${name} ${doc.id}`);
    if (now.size !== contents.graph[name].length) wrong.push(`${name}: ${now.size} of ${contents.graph[name].length}`);
  }
  const days = (list: UsageDay[]): string[] => list.map((day) => JSON.stringify(inOrder(day))).sort();
  if (JSON.stringify(days(await store.usage.since("0000-00-00"))) !== JSON.stringify(days(contents.usage))) wrong.push("usage");
  if (JSON.stringify(inOrder(await store.data.read())) !== JSON.stringify(inOrder(contents.data ?? null))) wrong.push("the form of its data");
  for (const [group, dir] of Object.entries(dirs) as [keyof Contents["files"], string][])
    for (const [path, content] of Object.entries(contents.files[group]))
      if (!existsSync(join(dir, path)) || !readFileSync(join(dir, path)).equals(bytesOf(content))) wrong.push(path);
  if (contents.trail) {
    const kept = new Map((await store.trail.read(1, contents.trail.head.seq)).map((entry) => [entry.seq, entry.hash]));
    const lost = contents.trail.entries.filter((entry) => Number.isInteger(entry.seq) && !kept.has(entry.seq)).length;
    if (lost || (await store.trail.head())?.hash !== contents.trail.head.hash) wrong.push("the audit trail");
  }
  return wrong;
}
