import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "../../../../components/action-form.tsx";
import { Command } from "../../../../components/command.tsx";
import { MapForm } from "../../../../components/map-form.tsx";
import { MODE_MEANS } from "../../../../components/map-words.ts";
import { Refresh } from "../../../../components/refresh.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { CodeField } from "../../../../components/team-controls.tsx";
import { Ago, Chip } from "../../../../components/ui.tsx";
import { actionOpen, actionsOf } from "../../../../../lib/tasks/controls.ts";
import { seesRules } from "../../../../server/access.ts";
import { actionSaid, askedBy } from "../../../../server/views.ts";
import { mapAction } from "../actions.ts";
import { controlsFor, readAhead, teamFor } from "../team.ts";

export const metadata: Metadata = { title: "Hand-offs" };

const TONES: Record<string, string> = { done: "ok", failed: "warn" };
const ORDER = ["Code", "Planner", "Approver", "You"];

// Who does each hand-off of a team's work: what its Mac last reported of the map in force (lib/tasks/map.ts), how the
// last changes went, the form that changes it, and what no map can change. One of the team's settings; admins only.
export default async function MapPage({ params }: { params: Promise<{ team: string }> }) {
  const { team: name } = await params;
  readAhead(name, "controls");
  const { viewer, team } = await teamFor(name);
  if (!seesRules(viewer, team.name)) notFound();
  const view = team.status?.map ?? null;
  const asked = actionsOf(await controlsFor(team.name)).filter((s) => s.action === "map");
  const busy = asked.some(actionOpen);
  const counts = ORDER.map((by) => [by, view?.rules.filter((r) => r.by === by).length ?? 0] as const).filter(([, n]) => n);
  return (
    <>
      <p className="lede small">
        <Link className="way" href={`/t/${team.name}/settings#hand-offs`}>
          ← Settings
        </Link>{" "}
        Each time work changes hands, either code does it by a rule, or someone decides: the planner, the approver or you. This is which.
      </p>
      {asked.length ? (
        <section className="panel" aria-labelledby="map-asked">
          <h2 id="map-asked">What was asked</h2>
          <ul className="plain rows small">
            {asked.slice(0, 5).map((s) => (
              <li key={s.control.id}>
                <div className="head">
                  <span>{actionSaid(s.control, view)}</span>
                  <Chip tone={TONES[s.outcome] ?? "caution"}>{s.outcome}</Chip>
                  <span className="muted">
                    {askedBy(s.control.by)} · <Ago at={s.at} />
                  </span>
                </div>
                {s.said ? <p className="said">{s.said}</p> : null}
              </li>
            ))}
          </ul>
          {busy ? <Refresh every={10} forMinutes={10} /> : null}
        </section>
      ) : null}
      {view ? (
        <>
          {view.problem ? (
            <p className="notice attention" role="status">
              The team&apos;s map doesn&apos;t hold up, so the default is in force until it&apos;s mended on its Mac: {view.problem}
            </p>
          ) : null}
          <p className="small">
            {counts.map(([by, n], i) => (
              <span key={by}>
                {i ? ", " : ""}
                {by} <b>{n}</b>
              </span>
            ))}
            . {MODE_MEANS[view.mode]}
          </p>
          <MapForm
            key={view.hash}
            team={team.name}
            view={view}
            closed={
              view.problem
                ? "Nothing is changed from here until the map is mended on its Mac."
                : busy
                  ? "One is on its way to the team's Mac: wait for it to say how that went."
                  : null
            }
          />
          {view.back ? (
            <section className="panel" aria-labelledby="map-back">
              <h2 id="map-back">Go back</h2>
              <p className="small muted">Puts back the map as it was before its last change.</p>
              <ActionForm action={mapAction} className="stack">
                <input type="hidden" name="team" value={team.name} />
                <input type="hidden" name="ask" value={JSON.stringify({ base: view.hash, back: true })} />
                <CodeField id="map-back-code" />
                <div className="inline">
                  <SubmitButton>Go back to the version before</SubmitButton>
                </div>
              </ActionForm>
            </section>
          ) : null}
          {/* From a Mac whose factory version takes no change to them from here; a later one's are in the form above. */}
          {!view.own && (view.checks.length || view.schedules.length) ? (
            <section className="panel" aria-labelledby="map-own">
              <h2 id="map-own">This team&apos;s own checks and schedules</h2>
              <ul className="plain rows small">
                {[...view.checks, ...view.schedules].map((c) => (
                  <li key={c.title}>
                    <b>{c.title}</b>: {c.says}
                  </li>
                ))}
              </ul>
              <p className="small muted">These are changed on the team&apos;s Mac, in .a6g/handoffs.json.</p>
            </section>
          ) : null}
          <section className="panel" aria-labelledby="map-floors">
            <h2 id="map-floors">What no map changes</h2>
            <ul className="small">
              {view.floors.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <section className="panel">
          <p className="small">
            The team&apos;s Mac hasn&apos;t said who does each hand-off: its factory version doesn&apos;t yet, or it hasn&apos;t reported since. On that
            Mac, this shows it:
          </p>
          <Command>{`a6g handoffs ${team.name}`}</Command>
        </section>
      )}
    </>
  );
}
