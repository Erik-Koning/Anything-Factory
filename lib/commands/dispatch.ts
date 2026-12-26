// a6g dispatch: what code does of a team's hand-offs (lib/dispatcher.ts).
//
//   a6g dispatch [<team>]                 what code is doing, what it's waiting to do and why, and what's the planner's
//   a6g dispatch run <team> [--dry]       a look now, as the watchdog and every hand-in ask for one; --dry only says
//   a6g dispatch report [<team>] [--days N] [--json]   what code did; in shadow mode, what it would have done beside
//                                         what was done
//   a6g dispatch step <team> <job>        the factory's own: runs one of the team's steps and records what it gave
import { recordCheck } from "../checks.ts";
import { loadTeam } from "../config.ts";
import { dispatchOnce, dispatchTeam, DISPATCHER, kick, readDispatchState, readLedger, tell, worldOf, yourWord } from "../dispatcher.ts";
import { loadHandoffs, modeWords } from "../handoffs.ts";
import { membersNow } from "../members.ts";
import { findHome, readRegistry } from "../paths.ts";
import { runJob } from "../release/jobs.ts";
import { asOperator, inTeam, operatorOnly } from "../session.ts";
import { endJob, findingsIn, NOT_RUN, readJob, runStep, stepLog, tailOf } from "../steps.ts";
import { nextStep } from "./handoffs.ts";
import { addTask } from "../tasks/add.ts";
import { withoutSecrets } from "../secrets.ts";
import { nowIso, type Task, withEvent } from "../tasks/model.ts";
import { openTeamStore } from "../tasks/ops.ts";
import { type Store, update } from "../tasks/store.ts";
import { didOf, median, reportOf, wentOf, wentWords } from "../shadow.ts";
import { parseArgs, text } from "../util.ts";

const USAGE = "usage: a6g dispatch [<team>] | run <team> [--dry] | report [<team>] [--days N] [--json]";

const nameOf = (named: string | undefined): string => {
  if (named) return named;
  const home = findHome();
  if (!home) throw new Error(`no team here; name one\n${USAGE}`);
  return loadTeam(home, { strict: false }).name;
};

export async function dispatch(argv: string[]): Promise<number> {
  const { positional, options } = parseArgs(argv, { booleans: ["dry", "json"] });
  const verb = ["run", "report", "step"].includes(positional[0] ?? "") ? (positional.shift() as string) : "show";
  if (verb !== "show" && process.env.A6G_ROLE !== DISPATCHER) operatorOnly(`dispatch ${verb}`);
  if (verb === "step") return step(positional[0] ?? "", positional[1] ?? "");
  const name = nameOf(positional[0]);
  const entry = readRegistry(name);
  if (!entry) {
    console.error(`dispatch: no team ${name}`);
    return 2;
  }
  if (verb === "run") {
    if (options["dry"]) {
      const world = worldOf(entry);
      if (typeof world === "string") {
        console.info(`dispatch: nothing to do: ${world}`);
        return 0;
      }
      const { said, state } = await dispatchOnce(world, { dry: true });
      console.info(said.length ? said.join("\n") : "dispatch: code has nothing to do now");
      if (state.planner.length) console.info(`The planner's: ${state.planner.join("; ")}`);
      return 0;
    }
    for (const line of await dispatchTeam(name)) console.info(line);
    return 0;
  }
  if (verb === "report") {
    const days = Number(text(options["days"]) ?? 14);
    const team = loadTeam(entry.home, { strict: false });
    const store = await openTeamStore(team, entry.run, entry.home);
    try {
      const [ledger, all] = [readLedger(entry.run), await store.tasks.all()];
      const from = Date.now() - days * 86_400_000;
      const report = reportOf(ledger, all, { since: from });
      const did = didOf(ledger, { since: from });
      // The two halves count from when code took the odd ones.
      const half = ledger.find((e) => e.mode === "half" && Date.parse(e.at) >= from);
      const since = half ? Date.parse(half.at) : from;
      const odd = (t: Task): boolean => Number(t.id) % 2 === 1;
      const halves = half
        ? {
            code: wentOf(all.filter(odd), { since }),
            planner: wentOf(
              all.filter((t) => !odd(t)),
              { since }
            ),
          }
        : null;
      const went = wentOf(all, { since: from });
      const rows = (await store.usage.since(new Date(from).toISOString().slice(0, 10))).flatMap((day) => day.rows);
      const spent = rows.reduce((sum, row) => sum + row.cost, 0);
      const planner = rows.filter((row) => row.role === "planner").reduce((sum, row) => sum + row.cost, 0);
      if (options["json"]) console.info(JSON.stringify({ did, hands: report, went, halves, spent, planner }, null, 2));
      else {
        console.info(`${entry.title}, the last ${days} days`);
        if (spent > 0) console.info(`The planner's share of what the team spent: ${Math.round((100 * planner) / spent)}%`);
        console.info(`Every task: ${wentWords(went)}.`);
        if (halves) {
          console.info(`Since code took the odd-numbered ones (${half?.at.slice(0, 10)}):`);
          console.info(`  code's half: ${wentWords(halves.code)}.`);
          console.info(`  the planner's half: ${wentWords(halves.planner)}.`);
        }
      }
      if (options["json"]) return 0;
      if (did.length) {
        console.info(`What code did (last ${days} days)`);
        for (const row of did)
          console.info(
            `  ${row.handoff.padEnd(14)} ${String(row.done).padStart(4)} time${row.done === 1 ? "" : "s"}${row.done ? `, after a median wait of ${Math.round(median(row.waits))} min` : ""}${row.told ? `; ${row.told} given to the planner` : ""}`
          );
      }
      if (!report.length) {
        const { mode } = loadHandoffs(entry.home, team);
        if (mode === "shadow") console.info("In shadow, nothing recorded yet: code writes down what it would do as it comes due.");
        else if (did.length) return 0;
        else if (mode === "off")
          console.info(`The planner does every hand-off, so nothing is recorded: a6g handoffs mode ${name} shadow has code write down what it would do.`);
        else console.info(`Code has done nothing in the last ${days} days: a6g dispatch ${name} says what it waits on.`);
      } else {
        console.info(`What code would have done, and whether it was done anyway (last ${days} days)`);
        for (const row of report)
          console.info(
            `  ${row.handoff.padEnd(14)} ${String(row.would).padStart(4)} times, ${String(row.followed).padStart(4)} done by the team${row.delays.length ? `, a median of ${Math.round(median(row.delays))} min later` : ""}${row.missed.length ? `; not done: ${row.missed.slice(0, 6).join(", ")}` : ""}`
          );
      }
      return 0;
    } finally {
      await store.close();
    }
  }
  const map = loadHandoffs(entry.home, loadTeam(entry.home, { strict: false }));
  const state = readDispatchState(entry.run);
  console.info(`${entry.title}: the ${map.pack.name} pack. ${modeWords(map.mode)}${inTeam() ? "" : `\n${nextStep(map, name)}`}`);
  const world = worldOf(entry);
  if (typeof world === "string") console.info(`Code isn't dispatching: ${world}.`);
  if (state?.error) console.info(`The last run failed: ${state.error}`);
  const members = membersNow(entry.run)?.filter((m) => m.atWork) ?? [];
  if (members.length) console.info(`Started by code and at work: ${members.map((m) => `${m.title} (${m.role})`).join("; ")}`);
  for (const line of await yourWord(entry)) console.info(`Waiting on you: ${line}`);
  for (const w of state?.waiting ?? []) console.info(`Waiting to: ${w.title}${w.task ? ` #${w.task}` : ""}, since ${w.since.slice(0, 16)}: ${w.why}`);
  for (const h of state?.held ?? []) console.info(`#${h.task} is ${h.words}${h.due.length ? `. Due on it, by hand: ${h.due.join("; ")}` : ""}`);
  if (state?.planner.length) console.info(`The planner's: ${state.planner.join("; ")}`);
  const recent = readLedger(entry.run)
    .filter((e) => e.result === "done")
    .slice(-8);
  for (const e of recent) console.info(`${e.at.slice(0, 16)} ${e.handoff}: ${e.key} (waited ${e.waited} min)`);
  return 0;
}

// One of the team's steps, as a job of its own (lib/steps.ts startStep).
async function step(name: string, id: string): Promise<number> {
  const entry = readRegistry(name);
  if (!entry || asOperator()) {
    console.error("dispatch step: the factory's own, started by its dispatcher");
    return 2;
  }
  let job = readJob(entry.run, id);
  // Its record is written just after it's started.
  for (let i = 0; !job && i < 50; i++) {
    await new Promise((done) => setTimeout(done, 100));
    job = readJob(entry.run, id);
  }
  if (!job) return 2;
  const team = loadTeam(entry.home, { strict: false });
  if (job.own) {
    const store = await openTeamStore(team, entry.run, entry.home);
    let went = "failed: it was cut off";
    try {
      went = await runJob({ home: entry.home, run: entry.run, team }, job, store);
    } catch (error) {
      went = `failed: ${withoutSecrets((error as Error).message)}`;
    } finally {
      await store.close();
      endJob(entry.run, id, job, went);
    }
    console.info(went);
    kick(name);
    return went.startsWith("failed") ? 1 : 0;
  }
  const spec = loadHandoffs(entry.home, team).steps[job.step];
  if (!spec) {
    endJob(entry.run, id, job, "gone from the map");
    return 2;
  }
  const run = await runStep(entry.home, spec, {
    place: { run: entry.run, team },
    sha: job.sha ?? team.branch,
    trusted: team.branch,
    env: { A6G_STEP: job.step, A6G_BRANCH: job.branch ?? team.branch, A6G_SHA: job.sha ?? "", A6G_TASK: job.task ?? "" },
  });
  run.out = withoutSecrets(run.out);
  stepLog(entry.run, id, `${run.why ? `${run.why}\n` : ""}${run.out}`);
  const said = run.why ?? (run.timedOut ? `it ran past its ${spec.timeLimitMin} minutes and was stopped` : tailOf(run.out));
  const store = await openTeamStore(team, entry.run, entry.home);
  let result: string;
  try {
    // One that couldn't run gives no verdict: it's tried again, then raised to the planner. So does a check whose script or
    // program isn't there or can't be run (127, 126), or that never came to its end: that says nothing about the branch.
    const cut = spec.gives === "check" && (run.timedOut || run.code === 126 || run.code === 127);
    if (run.why || cut) {
      result = `${NOT_RUN}${said || `exit ${run.code}`}`;
      // (A check is asked for again by what still needs it.)
      if (spec.gives !== "check") tell(entry.run, `The step ${job.step} ${result}`);
    } else if (spec.gives === "check" && job.check && job.branch && job.sha)
      result = await recordCheck(
        { home: entry.home, team, store },
        {
          check: job.check,
          subject: job.branch,
          sha: job.sha,
          verdict: run.code === 0 ? "pass" : "issues",
          note: said || (run.code === 0 ? "passed" : `exit ${run.code}`),
          by: DISPATCHER,
        },
        job.task ?? undefined
      );
    else if (spec.gives === "findings") {
      result = await fileFindings(store, team.name, job.step, run.out);
      // A scanner may end badly because it found something. One that ends badly and found nothing says nothing about the
      // code, and mustn't pass for a clean one.
      if (run.timedOut || (run.code !== 0 && !findingsIn(run.out).length)) {
        const how = run.timedOut ? "was stopped" : `failed (exit ${run.code})`;
        tell(
          entry.run,
          `The step ${job.step} ${how}, so what it looks for wasn't looked for${run.timedOut ? " in full" : ""}: ${said || "it said nothing"}\nAll it said: .a6g/run/steps/${id}.log`
        );
        result = `${how}; ${result}`;
      }
    } else {
      const words = `${run.code !== 0 && !run.timedOut ? `failed (exit ${run.code}): ` : ""}${said || "it said nothing"}`;
      if (job.task) await noteOn(store, job.task, `the step ${job.step}: ${words}`);
      else tell(entry.run, `The step ${job.step} says:\n${words}`);
      result = "noted";
    }
  } finally {
    await store.close();
  }
  endJob(entry.run, id, job, result);
  console.info(result);
  kick(name);
  return 0;
}

const noteOn = (store: Store, id: string, words: string): Promise<Task> =>
  update(store.tasks, id, (t) => withEvent({ ...t, notes: [...t.notes, { at: nowIso(), by: DISPATCHER, text: words }] }, DISPATCHER, "added a note"));
// A finding already open under the same title isn't filed twice.
async function fileFindings(store: Store, team: string, name: string, out: string): Promise<string> {
  const open = new Set((await store.tasks.all()).filter((t) => t.status !== "done" && t.status !== "rejected").map((t) => t.title));
  const filed: string[] = [];
  for (const f of findingsIn(out)) {
    if (open.has(f.title)) continue;
    const body = `${f.body}\n\nFound by the team's step ${name}.`.trim();
    filed.push((await addTask(store, team, { title: f.title, kind: "bug", severity: f.severity, body }, `step:${name}`)).id);
  }
  return filed.length ? `filed ${filed.map((x) => `#${x}`).join(" ")}` : "nothing new to file";
}
