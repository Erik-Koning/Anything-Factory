// How the team's app reaches its people, on its overview: what's live, the last releases and how each ended, the previews
// that are up, what goes wrong in the live app, and the last rehearsals (server/views.ts releasesShown). Only to read:
// all of it is done on the lead, at its operator's own terminal (a6g release).
import Link from "next/link";
import type { ReactNode } from "react";
import type { ReleasesShown } from "../server/views.ts";
import { Ago, Chip } from "./ui.tsx";

const PREVIEW: Record<ReleasesShown["previews"][number]["state"], string> = {
  making: "being put up",
  up: "up",
  failed: "didn't come up",
  stuck: "can't be taken down",
};
const PRACTISED: Record<ReleasesShown["rehearsals"][number]["what"], string> = {
  restore: "Restoring a backup",
  rollback: "Going back a version",
};
const short = (sha: string): ReactNode => <code>{sha.slice(0, 9)}</code>;

// One part of it, with what it says when there's nothing.
function Part({ title, none, children }: { title: string; none: string; children: ReactNode[] }) {
  return (
    <div>
      <h3>{title}</h3>
      {children.length ? <ul className="plain rows">{children}</ul> : <p className="empty small">{none}</p>}
    </div>
  );
}

export function ReleasesPanel({ team, shown }: { team: string; shown: ReleasesShown }) {
  const { live, last, previews, faults, rehearsals, quiet } = shown;
  const task = (id: string) => <Link href={`/t/${team}/tasks/${id}`}>#{id}</Link>;
  return (
    <section className="panel" aria-labelledby="releases">
      <h2 id="releases">Releases</h2>
      {quiet ? (
        <p className="small quiet-note">
          No Mac runs this team now. This is what its Mac last said, <Ago at={quiet.last} />, and may have changed since.
        </p>
      ) : null}
      <dl className="facts brief">
        <dt>Live</dt>
        <dd>
          {live ? (
            <>
              {live.id ?? "What was there before the first release"}, {short(live.commit)}, since <Ago at={live.at} />, from {live.machine}
              {live.how === "live" ? null : (
                <>
                  {" "}
                  <Chip tone={live.wrong ? "warn" : ""}>{live.how}</Chip>
                </>
              )}
            </>
          ) : (
            "Nothing the team knows of: no release has been put live yet"
          )}
        </dd>
      </dl>
      <div className="grid">
        <Part title="Last releases" none="None yet. The team prepares one, and its operator puts it live.">
          {last.map((r) => (
            <li key={r.id}>
              <div className="head">
                <span className="title">
                  {r.id} {short(r.commit)}
                </span>
              </div>
              <p className="small muted facts-line">
                {r.wrong ? <Chip tone="warn">{r.how}</Chip> : r.how} · <Ago at={r.at} />
                {r.why ? `: ${r.why}` : null}
              </p>
            </li>
          ))}
        </Part>
        <Part title="Previews" none="None up.">
          {previews.map((p) => (
            <li key={`${p.shows} ${p.sha}`}>
              <div className="head">
                <span className="title">
                  {p.state === "up" && p.url ? (
                    <a href={p.url} rel="noreferrer" target="_blank">
                      {p.url}
                    </a>
                  ) : (
                    p.shows
                  )}
                </span>
              </div>
              <p className="small muted facts-line">
                {p.state === "up" ? null : (
                  <>
                    <Chip tone={p.state === "making" ? "" : "warn"}>{PREVIEW[p.state]}</Chip>{" "}
                  </>
                )}
                {p.task ? <>{task(p.task)} · </> : null}
                {p.state === "up" && p.url ? `${p.shows} at ` : "at "}
                {short(p.sha)} · <Ago at={p.at} />
              </p>
            </li>
          ))}
        </Part>
        <Part title="Wrong in the live app" none="Nothing open.">
          {faults.map((f) => (
            <li key={f.id}>
              <div className="head">
                <span className="title">{f.title}</span>
              </div>
              <p className="small muted facts-line">
                {f.task ? task(f.task) : `${f.id}, no task yet`} · {f.count === 1 ? "once" : `${f.count} times`}, last <Ago at={f.last} />
              </p>
            </li>
          ))}
        </Part>
        <Part title="Last rehearsals" none="None yet.">
          {rehearsals.map((r) => (
            <li key={r.what}>
              <div className="head">
                <span className="title">{PRACTISED[r.what]}</span>
              </div>
              <p className="small muted facts-line">
                <Chip tone={r.ok ? "ok" : "warn"}>{r.ok ? "went well" : "didn't work"}</Chip> <Ago at={r.at} />: {r.said}
              </p>
            </li>
          ))}
        </Part>
      </div>
    </section>
  );
}
