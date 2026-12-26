import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { online } from "../../../lib/fleet.ts";
import { readsOf } from "../../../lib/tasks/start.ts";
import { percentWords } from "../../components/budget-words.ts";
import { Refresh } from "../../components/refresh.tsx";
import { keepsTasksHere, macStanding, OFF_WORDS, type OtherMac, whyOff } from "../../components/mac-standing.ts";
import { LinkMacSteps, MacSteps, UpdateFactory } from "../../components/mac-steps.tsx";
import { type Earlier, theMac } from "../../components/start-choices.ts";
import { MARKS } from "../../components/start-marks.ts";
import { Chip, Notice, param, type SearchParams } from "../../components/ui.tsx";
import { can } from "../../server/access.ts";
import { config } from "../../server/config.ts";
import { allTeams } from "../../server/factory.ts";
import { linkedMachines, machineSubscriptions } from "../../server/machines.ts";
import { waysOf } from "../../server/machine-health.ts";
import { queueOn, startFor, startingMachines, startOpen, starts } from "../../server/starts.ts";
import { requireViewer } from "../../server/viewer.ts";
import type { StartFormState } from "./actions.ts";
import { StartForm, type StartMachine } from "./start-form.tsx";

export const metadata: Metadata = { title: "Start a project" };

const EMPTY: StartFormState = {
  error: null,
  machine: "",
  repo: "new",
  create: "",
  existing: "",
  github: "",
  publish: "private",
  trusted: false,
  base: "",
  mode: "finish",
  approval: "operator",
  push: "pull-request",
  level: "balanced",
  hold: false,
  title: "",
  name: "",
  goal: "",
  technical: true,
  unit: "usd",
  daily: "",
  weekly: "",
  total: "",
  autoResume: false,
  use: [],
  planner: [],
  builders: [],
};

// An admin asks one of their own Macs to start a team (docs/plans/run-from-the-site.md). The form shows once one of them
// starts projects, which its operator says at its terminal; until then the page says how. Either way every Mac linked to
// their account is there, one that can't be asked with why and what to run on it.
export default async function StartPage({ searchParams }: { searchParams: SearchParams }) {
  // The machines and the names taken (every team that published its settings: those taken off the site keep theirs),
  // read beside the session.
  const [viewer, all, teams] = await Promise.all([requireViewer(), linkedMachines(), allTeams({ retired: true })]);
  if (!can(viewer, "projects:start")) notFound();
  const linked = all.filter((machine) => machine.userId === viewer.userId);
  const now = Date.now();
  const asked = startingMachines(linked, viewer.userId);
  // Which of their subscriptions are closed, and why: a start on none but those would stop.
  const reported = await machineSubscriptions(asked.map((machine) => machine.id));
  const machines: StartMachine[] = asked
    .map((machine) => ({
      id: machine.id,
      name: machine.name,
      up: online(machine, now),
      dir: machine.projects?.dir ?? "",
      repos: machine.projects?.repos ?? [],
      subscriptions: (machine.projects?.subscriptions ?? []).map((sub) => {
        const closed = reported.get(machine.id)?.find((each) => each.name === sub.name)?.closed;
        return { ...sub, closed: closed?.why ?? null, resetsAt: closed?.until ?? null };
      }),
      percentMeans: percentWords(reported.get(machine.id)?.find((sub) => sub.week)?.week ?? null),
      // As it stood at its last report: one that isn't reporting may be another matter by now.
      trouble: online(machine, now) ? waysOf(machine.health).starts : [],
      teams: machine.teams.map((team) => team.name),
      // Whether it reads an ask's newer choices (its report says which GitHub account it uses, or none), and which.
      newer: machine.projects?.github !== undefined,
      github: machine.projects?.github ?? null,
      byRole: readsOf(machine.projects, "roles"),
    }))
    // The first is the one chosen until they say otherwise: one that reports, and that a start wouldn't stop on.
    .sort((a, b) => Number(b.up) - Number(a.up) || Number(a.trouble.length > 0) - Number(b.trouble.length > 0) || a.name.localeCompare(b.name));
  // The rest of theirs, by name: linked, and not to be asked yet.
  const others: OtherMac[] = linked
    .flatMap((machine) => {
      const up = online(machine, now);
      const standing = macStanding(machine, up);
      if (standing === "ready" || standing === "quiet") return [];
      return [
        {
          id: machine.id,
          name: machine.name,
          standing,
          up,
          factory: machine.factory,
          database: keepsTasksHere(machine.teams) || Boolean(machine.health?.needs?.some((need) => need.id === "database" && need.level === "ready")),
          way: waysOf(machine.health).asks,
        },
      ];
    })
    .sort((a, b) => Number(b.up) - Number(a.up) || a.name.localeCompare(b.name));
  // Asked again after one stopped: the form opens with what that one said. From a Mac's own card: with that Mac chosen.
  const params = await searchParams;
  const again = param(params["again"]);
  const from = linked.find((machine) => machine.id === param(params["machine"]));
  // Names taken: those teams', and the asks open.
  const [started, before] = await Promise.all([starts(new Set(teams.map((team) => team.name))), again ? startFor(again) : Promise.resolve(null)]);
  const open = started.filter(startOpen);
  // What each Mac has to do before it picks another up, by title.
  const queues = Object.fromEntries(machines.map(({ id }) => [id, queueOn(id, open).map((start) => start.ask.title)]));
  const taken = [...teams.map((team) => team.name), ...open.map((start) => start.team)];
  // Those of theirs that are over, whose names and repositories one asked again may take up. A Mac linked again as another
  // is the same one by its name.
  const earlier = [...started, ...(before ? [before] : [])].flatMap((start): Earlier[] => {
    const mac = startOpen(start) ? null : theMac(linked, start.ask.machine, start.ask.machineName);
    return mac ? [{ team: start.team, machine: mac.id, repo: start.ask.repo }] : [];
  });
  const mac = before ? theMac(linked, before.ask.machine, before.ask.machineName) : null;
  const initial: StartFormState =
    before && !startOpen(before)
      ? {
          ...EMPTY,
          machine: mac?.id ?? before.ask.machine,
          repo: "github" in before.ask.repo ? "github" : "existing" in before.ask.repo ? "existing" : before.ask.repo.publish ? "new-github" : "new",
          create: "create" in before.ask.repo ? before.ask.repo.create : "",
          existing: "existing" in before.ask.repo ? before.ask.repo.existing : "",
          github: "github" in before.ask.repo ? before.ask.repo.github : "",
          publish: "create" in before.ask.repo && before.ask.repo.publish === "public" ? "public" : "private",
          // Trusting someone's code is said again each time, never carried over.
          trusted: false,
          base: before.ask.base ?? "",
          mode: before.ask.mode ?? "finish",
          approval: before.ask.approval ?? "operator",
          push: before.ask.push ?? "none",
          level: before.ask.level ?? "balanced",
          hold: before.ask.hold ?? false,
          title: before.ask.title,
          name: before.team,
          goal: before.ask.goal,
          technical: before.ask.technical,
          unit: before.ask.limits?.unit ?? "usd",
          daily: String(before.ask.limits?.daily ?? ""),
          weekly: String(before.ask.limits?.weekly ?? ""),
          total: String(before.ask.limits?.total ?? ""),
          autoResume: before.ask.limits?.autoResume ?? false,
          use: before.ask.use,
          planner: before.ask.roles?.["planner"] ?? [],
          builders: before.ask.roles?.["builder"] ?? [],
        }
      : { ...EMPTY, machine: from?.id ?? "" };
  const wanted =
    before && !startOpen(before) ? { id: initial.machine, name: mac?.name ?? before.ask.machineName } : from ? { id: from.id, name: from.name } : null;
  return (
    <>
      <p className="small">
        <Link className="way" href="/">
          ← Teams
        </Link>
      </p>
      <h1>Start a project</h1>
      <p className="lede">
        Say what to build and where. One of your Macs makes the team, proves its setup and starts it; you answer what it asks from{" "}
        <Link href="/inbox">Waiting on you</Link>.
      </p>
      <Notice searchParams={searchParams} />
      {machines.length ? (
        <div className="start-layout">
          <StartForm
            machines={machines}
            queues={queues}
            others={others}
            wanted={wanted}
            baseURL={config().baseURL}
            taken={taken}
            earlier={earlier}
            initial={initial}
          />
          <aside className="panel next-steps" aria-labelledby="what-happens">
            <h2 id="what-happens">What happens next</h2>
            {/* The same six steps, in the same words, as the marks on a project being started (components/start-marks.ts). */}
            <ol className="plain timeline">
              {MARKS.map(({ step, label, will }) => (
                <li key={step}>
                  <span>
                    <b>{label}.</b> {will}
                  </span>
                </li>
              ))}
            </ol>
            <p className="hint">Each step shows on the Teams page as it goes. One that stops says why, and what to run on the Mac.</p>
          </aside>
        </div>
      ) : (
        // Until a Mac starts projects there's no form: each of the person's Macs is there with why it can't be asked and
        // the commands that change that, in order; why it's done at the Mac and not here is under its own heading.
        <section className="panel how" aria-labelledby="no-mac">
          <p className="how-state">
            {linked.length ? "None of your Macs starts projects yet" : "No Mac is linked to your account yet"}, so there&apos;s no form here yet.
          </p>
          <h2 id="no-mac">{linked.length ? "Turn it on at one of your Macs" : "Link a Mac and turn it on there"}</h2>
          <p>The form to say what to build shows here by itself, within half a minute of a Mac reporting that it starts projects.</p>
          {others.length ? (
            <>
              <ul className="plain macs-off">
                {others.map((mac) => (
                  <li key={mac.id} className="mac-off">
                    <h3 className="mac-name">
                      <span className="code">{mac.name}</span>
                      <Chip tone="caution">{OFF_WORDS[mac.standing].chip}</Chip>
                      {mac.up || mac.standing === "silent" ? null : <Chip tone="caution">not reporting</Chip>}
                    </h3>
                    <p className="hint">{whyOff(mac)}</p>
                    {/* One Mac: what to run is what the page is for. More: each opens on its own. */}
                    <details className="more" open={others.length === 1 || mac.id === from?.id}>
                      <summary>
                        {OFF_WORDS[mac.standing].how} <span className="sr">on {mac.name}</span>
                      </summary>
                      <MacSteps mac={mac} />
                    </details>
                  </li>
                ))}
              </ul>
              <details className="more">
                <summary>Use a Mac that isn&apos;t listed</summary>
                <LinkMacSteps baseURL={config().baseURL} />
              </details>
            </>
          ) : (
            <LinkMacSteps baseURL={config().baseURL} />
          )}
          <UpdateFactory />
          <details>
            <summary>Why it&apos;s turned on at the Mac</summary>
            <p className="small">
              A Mac starts projects from here only once you&apos;ve said so at its own terminal. It can&apos;t be turned on from this page, so nobody who
              gets into your account can start work on your Mac without having been at it.
            </p>
          </details>
          <Refresh every={20} forMinutes={20} />
        </section>
      )}
    </>
  );
}
