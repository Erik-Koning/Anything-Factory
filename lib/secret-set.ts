// Secrets the operator sets from the web app, stored by the team's lead (lib/tasks/sealed.ts says how they're sealed).
// The watchdog's minute sees each new ask (a control of kind "secret") and starts a job for it (a6g act <team>
// <control>, lib/commands/act.ts), as it does the operator's other actions (lib/actions.ts), so the minute never waits
// on a store's network. The job opens the sealed value with this Mac's key from the Keychain (lib/seal-key.ts), reads
// the destination again with the store forms (lib/policies.ts), against what the task asks for now, and runs exactly
// its words in the team's checkout, with no shell between and the value on standard input only: never in a command
// line, the environment, a log or what it reports. What the store printed is said only when it fails, a line or two
// with anything of the value taken out. Either way the sealed value is deleted from the web app's database; once it's
// stored the planner hears so as the operator's answer on the task, within a minute. One this Mac first sees more than
// SEALED_MINUTES after it was set is dropped unread, and says so.
import { spawnSync } from "node:child_process";
import { accessSync, appendFileSync, constants, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { startJob } from "./actions.ts";
import { applied, firstUse, markApplied, whoAsked } from "./holds.ts";
import { machineName } from "./machine.ts";
import type { RegistryEntry } from "./paths.ts";
import { platform } from "./platform/index.ts";
import { secretDestination } from "./policies.ts";
import { controlKey } from "./app.ts";
import { keychainVault, sealPrivateKey, type Vault } from "./seal-key.ts";
import { answer } from "./tasks/answer.ts";
import { actedControl, type ActedOutcome, type Control } from "./tasks/controls.ts";
import { OPERATOR, Refused } from "./tasks/model.ts";
import { CLOCK_SKEW_MINUTES, keyId, SEALED_MINUTES, type SealBinding, SealError, unseal } from "./tasks/sealed.ts";
import { sealedDigest, signatureMark, signedBy } from "./tasks/signed.ts";
import { openStore, type Store } from "./tasks/store.ts";
import { runner } from "./runner.ts";
import { plain } from "./untrusted.ts";
import { readJson, writeJson } from "./util.ts";

// How long a store may take.
const STORE_TIMEOUT_MS = 2 * 60_000;

// Runs a store's words with `input` on standard input: no shell. What it printed comes back to be scrubbed, never
// shown as it is.
export type StoreRunner = (
  words: string[],
  options: { cwd: string; input: string; timeout: number; path?: string[] }
) => { status: number | null; out: string; error: string | null };
export const runStore: StoreRunner = (words, { cwd, input, timeout, path }) => {
  const result = spawnSync(words[0] ?? "", words.slice(1), {
    cwd,
    input,
    // What it starts in turn (node, python) is found on the Mac's own PATH, never in the team's checkout.
    env: path ? { ...process.env, PATH: path.join(":") } : process.env,
    encoding: "utf8",
    timeout,
    maxBuffer: 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  });
  const error = result.error as NodeJS.ErrnoException | undefined;
  return {
    status: result.status,
    out: `${result.stdout ?? ""}\n${result.stderr ?? ""}`,
    error: error
      ? error.code === "ENOENT"
        ? `${words[0]} isn't installed where the watchdog looks`
        : error.code === "ETIMEDOUT"
          ? "it took too long"
          : "it didn't run"
      : null,
  };
};

// Where each store is installed from, for a lead that has none of its own.
const INSTALL: Record<string, string> = {
  sst: "brew install sst/tap/sst, or npm install --global sst",
  vercel: "npm install --global vercel",
  vc: "npm install --global vercel",
  gh: "brew install gh",
  doppler: "brew install dopplerhq/cli/doppler",
  gcloud: "the Google Cloud CLI",
};

// The PATH entries that are this Mac's own: absolute, and not in the team's checkout or its worktrees (compared without
// case, as macOS's disks are), so nothing the team wrote (a package.json script, its node_modules/.bin) is found on
// them. A global install (npm's, Homebrew's) is the Mac's, as the operator's own shell would run it.
export function trustedPath(home: string, path = process.env.PATH ?? ""): string[] {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const theirs = [real(home), real(runner.worktrees(home))].map((dir) => `${dir}${sep}`.toLowerCase());
  const inside = (p: string): boolean => {
    const at = `${real(p)}${sep}`.toLowerCase();
    return theirs.some((prefix) => at.startsWith(prefix));
  };
  return path.split(":").filter((dir) => dir && isAbsolute(dir) && !inside(dir));
}

// The store's own install on this Mac: the first `tool` on its trusted PATH, itself outside the team's checkout once
// its links are followed. Null when there's none.
export function storeTool(tool: string, home: string, path = process.env.PATH ?? ""): string | null {
  const dirs = trustedPath(home, path);
  for (const dir of dirs) {
    const candidate = join(dir, tool);
    try {
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    const found = realpathSync(candidate);
    if (trustedPath(home, dirname(found)).length) return found;
  }
  return null;
}

// The sealed values this Mac has opened, each by its one-off key: one put back in the database under a new ask (an old
// value, to roll back one rotated since) is refused.
const openedFile = (run: string): string => join(run, "sealed-opened.json");
const OPENED_KEPT = 500;

const HIDDEN = "[the secret]";
// The shortest stretch of the value that's taken out of anything said, wherever it turns up (a store that echoes part
// of it, or prints it in a message of its own).
const STRETCH = 8;

// `text` with the value taken out: every stretch of STRETCH characters of it, so a store that prints part of it shows
// none of it, or for a shorter value, the value itself.
export function withoutValue(text: string, value: string): string {
  const own = value.trim();
  if (!own) return text;
  if (own.length < STRETCH) return text.split(value).join(HIDDEN).split(own).join(HIDDEN);
  const stretches = new Set<string>();
  for (let i = 0; i + STRETCH <= own.length; i++) stretches.add(own.slice(i, i + STRETCH));
  const hide = new Array<boolean>(text.length).fill(false);
  for (let i = 0; i + STRETCH <= text.length; i++) if (stretches.has(text.slice(i, i + STRETCH))) hide.fill(true, i, i + STRETCH);
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (!hide[i]) out += text[i];
    else if (!hide[i - 1]) out += HIDDEN;
  }
  return out;
}

// What a store printed, as a failure may say it: its last two lines, without the value, plain and short.
export function scrubbed(out: string, value: string): string {
  const said = withoutValue(out, value)
    .split("\n")
    .map((line) => plain(line).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(-2)
    .join(" · ");
  return said.length > 300 ? `${said.slice(0, 299)}…` : said;
}

type Settled = { outcome: Extract<ActedOutcome, "done" | "failed">; said: string };

// Stores the secret `control` asks for, from this Mac: its sealed value from the store, opened, checked and run. Resolves
// to what came of it, in words the web app shows; the sealed value is deleted either way. `vault`, `run`, `now` and
// `machine` are for the tests.
export async function setSecret(
  entry: Pick<RegistryEntry, "name" | "home"> & { run?: string },
  store: Store,
  control: Control,
  {
    vault = keychainVault,
    run = runStore,
    now = Date.now(),
    machine = machineName(),
    appKey = controlKey(),
  }: { vault?: Vault; run?: StoreRunner; now?: number; machine?: string; appKey?: string | null } = {}
): Promise<Settled> {
  const ask = control.secret;
  if (control.kind !== "secret" || !ask) return { outcome: "failed", said: "That isn't an ask to set a secret." };
  // Only the operator sets one: an ask the web app didn't sign isn't theirs (lib/tasks/signed.ts), and nothing is opened.
  if (!signedBy(control, appKey) || !ask.sealed) {
    await store.sealed?.remove(control.id);
    return {
      outcome: "failed",
      said: appKey
        ? `It isn't signed by the web app ${platform.here} is linked to, so nothing was opened or stored. Set it again from the web app.`
        : `${machine} hasn't the web app's key for the operator's asks yet (its next report fetches it), so nothing was opened or stored. Set it again in a few minutes.`,
    };
  }
  try {
    return await settle(entry, store, control, ask, { vault, run, now, machine });
  } finally {
    await store.sealed?.remove(control.id);
  }
}

async function settle(
  entry: Pick<RegistryEntry, "name" | "home"> & { run?: string },
  store: Store,
  control: Control,
  ask: NonNullable<Control["secret"]>,
  { vault, run, now, machine }: { vault: Vault; run: StoreRunner; now: number; machine: string }
): Promise<Settled> {
  const failed = (said: string): Settled => ({ outcome: "failed", said });
  const again = "Set it again from the inbox.";
  const sealed = await store.sealed?.get(control.id);
  if (!sealed) return failed(`Nothing sealed came with it: it was stored or dropped already. ${again}`);
  const age = now - Date.parse(ask.at);
  if (Date.parse(sealed.expires) <= now || age > (SEALED_MINUTES + CLOCK_SKEW_MINUTES) * 60_000 || -age > CLOCK_SKEW_MINUTES * 60_000)
    return failed(`It was sealed too long ago to store now. ${again}`);
  // What came with it is what was asked: the same task, destination, time and key, which the cipher checks again.
  if (
    sealed.team !== entry.name ||
    sealed.task !== ask.task ||
    sealed.destination !== ask.destination ||
    sealed.at !== ask.at ||
    sealed.sealed.kid !== ask.kid
  )
    return failed(`What came with it isn't what was asked for. ${again}`);
  const task = await store.tasks.get(ask.task);
  if (!task) return failed(`There's no task #${ask.task} on the team any more.`);
  if (task.status !== "blocked" || task.ask?.secret !== ask.destination)
    return failed(
      task.status === "blocked" && task.ask?.secret
        ? `The team changed where #${task.id}'s secret goes since it was set (now ${task.ask.secret}). ${again}`
        : `#${task.id} doesn't wait on a secret any more (it's ${task.status}), so nothing was stored.`
    );
  const destination = secretDestination(ask.destination);
  if ("problem" in destination) return failed(`${ask.destination} isn't a destination the factory stores to: ${destination.problem}.`);
  const key = sealPrivateKey(vault);
  if (!key)
    return failed(
      `${machine} has no key for secrets in its ${platform.vault} any more, so it can't open this one. Its next report makes one; then ${again.toLowerCase()}`
    );
  const binding: SealBinding = { team: entry.name, task: ask.task, destination: ask.destination, at: ask.at, kid: ask.kid };
  const own = await keyId(key);
  if (own !== ask.kid) return failed(`It was sealed to ${ask.machine}'s key, not ${machine}'s, so it doesn't open here. ${again}`);
  // The value that came is the one the operator sealed: the signature covers its digest.
  if (sealedDigest(sealed.sealed) !== ask.sealed) return failed(`What came with it isn't what was asked for. ${again}`);
  if (entry.run && control.sig && !firstUse(entry.run, signatureMark(control.sig)))
    return failed(`That ask was acted on once already: a copy of it isn't. ${again}`);
  const opened = entry.run ? readJson<string[]>(openedFile(entry.run), []) : [];
  if (opened.includes(sealed.sealed.epk)) return failed(`That sealed value was stored once already: a copy of it isn't stored again. ${again}`);
  let value: string;
  try {
    value = await unseal(key, sealed.sealed, binding);
  } catch (error) {
    if (!(error instanceof SealError)) throw error;
    return failed(`It doesn't open with ${machine}'s key: it was changed on the way, or sealed for something else. ${again}`);
  }
  if (entry.run) writeJson(openedFile(entry.run), [...opened, sealed.sealed.epk].slice(-OPENED_KEPT));
  const binary = storeTool(destination.tool, entry.home);
  if (!binary)
    return failed(
      `${machine} has no ${destination.tool} of its own (outside the team's checkout and node_modules), so it wasn't stored: install it there (${INSTALL[destination.tool] ?? destination.tool}), then ${again.toLowerCase()}`
    );
  const result = run([binary, ...destination.words.slice(1)], {
    cwd: entry.home,
    input: value,
    timeout: STORE_TIMEOUT_MS,
    path: trustedPath(entry.home),
  });
  if (result.error || result.status !== 0) {
    const why = scrubbed(result.out, value);
    return failed(
      `${destination.tool} didn't store it (${result.error ?? `exit ${result.status}`})${why ? `: ${why}` : "."} Put that right at ${machine}, then ${again.toLowerCase()}`
    );
  }
  // The planner hears it's set as the operator's answer, within a minute (lib/answers.ts), unless it moved the task on
  // in the seconds it took: then it's stored, and only the web app says so.
  let told = true;
  try {
    await answer(store, ask.task, {
      who: OPERATOR,
      text: `Set from the web app: ${machine} stored it with ${ask.destination}. Carry on with the work it was blocking.`,
      approvals: control.approvals,
      under: { right: "secret", at: control.at },
    });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    told = false;
  }
  return {
    outcome: "done",
    said: `Stored on ${machine} with ${ask.destination}.${told ? " The planner hears it's set within a minute." : " The team had moved the task on meanwhile, so the planner wasn't told."}`,
  };
}

// The watchdog's part: starts a job for each ask not started yet, oldest first, and drops one that waited too long, and
// any sealed value past its time. Resolves to lines for the team's log. `start` and `now` are for the tests.
export async function applySecrets(
  entry: RegistryEntry,
  store: Store,
  controls: Control[],
  machine: string,
  { start = startJob, now = Date.now() }: { start?: (entry: RegistryEntry, control: Control) => void; now?: number } = {}
): Promise<string[]> {
  const done = applied(entry.run);
  const words = controls.flatMap((c) => (c.kind === "acted" && c.acted ? [c.acted] : []));
  const said = new Set(words.map((word) => word.of));
  // The app calls one off itself when it couldn't keep its sealed value (web/server/secrets.ts).
  const calledOff = new Set(words.filter((word) => word.outcome === "failed").map((word) => word.of));
  const say = (control: Control, outcome: ActedOutcome, text: string) =>
    store.controls.create(actedControl(entry.name, machine, { of: control.id, outcome, said: text }));
  const log: string[] = [];
  for (const control of controls) {
    if (control.kind !== "secret" || !control.secret || done(control.id) || calledOff.has(control.id)) continue;
    const what = `${whoAsked(control.by)} set a secret for #${control.secret.task} (${control.id})`;
    const minutes = Math.round((now - Date.parse(control.at)) / 60_000);
    // The web app writes the ask, then its sealed value: one read in between waits for the next minute.
    if (minutes < 2 && store.sealed && !(await store.sealed.get(control.id))) continue;
    if (minutes > SEALED_MINUTES) {
      markApplied(entry.run, [control.id]);
      await store.sealed?.remove(control.id);
      if (!said.has(control.id))
        await say(
          control,
          "failed",
          `It was set ${minutes} minutes before ${machine} picked it up, longer than a secret waits, so it was dropped unread. Set it again.`
        );
      log.push(`${what}, ${minutes} minutes ago: too old to store now, dropped unread`);
      continue;
    }
    // Said before the job starts, so its own word (done, failed) is always the newer.
    await say(control, "started", `${machine} is storing it.`);
    markApplied(entry.run, [control.id]);
    try {
      start(entry, control);
      log.push(`${what}: storing it`);
    } catch (error) {
      const why = (error as Error).message.split("\n")[0] ?? "";
      await store.sealed?.remove(control.id);
      await say(control, "failed", `The job that stores it didn't start: ${why}. Set it again.`);
      log.push(`${what}: the job didn't start: ${why}`);
    }
  }
  // Past their time, in a database whose user couldn't make the index that drops them.
  for (const secret of (await store.sealed?.all()) ?? []) if (Date.parse(secret.expires) <= now) await store.sealed?.remove(secret.control);
  return log;
}

// The job (a6g act <team> <control>): stores it, and writes what came of it to the team's store and its watchdog log,
// never the value.
export async function actSecret(entry: RegistryEntry, control: Control): Promise<number> {
  const tasks = entry.tasks;
  if (!tasks) return 1;
  const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const task = control.secret?.task ?? "?";
  console.info(`${stamp()} ${entry.name}: a secret for #${task} (${control.id})`);
  const store = await openStore({ name: entry.name, tasks }, entry.run);
  try {
    // Once only: run again by hand after it's settled, it would only say there's nothing sealed left.
    const settled = (await store.controls.all()).find(
      (c) => c.kind === "acted" && c.acted?.of === control.id && (c.acted.outcome === "done" || c.acted.outcome === "failed")
    );
    if (settled?.acted) {
      console.info(
        `${stamp()} ${entry.name}: the secret for #${task} (${control.id}) was settled already: ${settled.acted.outcome}: ${settled.acted.said}`
      );
      return settled.acted.outcome === "done" ? 0 : 1;
    }
    let result: Settled;
    try {
      result = await setSecret({ name: entry.name, home: entry.home, run: entry.run }, store, control);
    } catch (error) {
      result = {
        outcome: "failed",
        said: `It stopped before it was stored: ${plain((error as Error).message.split("\n")[0] ?? "").slice(0, 200)}. Set it again.`,
      };
    }
    console.info(`${stamp()} ${entry.name}: a secret for #${task} (${control.id}) ${result.outcome}: ${result.said}`);
    appendFileSync(join(entry.run, "watchdog.log"), `${stamp()} the operator's secret for #${task} (${control.id}): ${result.outcome}: ${result.said}\n`);
    await store.controls.create(actedControl(entry.name, machineName(), { of: control.id, ...result }));
    return result.outcome === "done" ? 0 : 1;
  } finally {
    await store.close();
  }
}
