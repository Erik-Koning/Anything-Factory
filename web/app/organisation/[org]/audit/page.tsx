// The organisation's audit trail, and each of its teams': what was done, newest first, whether anything in it was changed
// since, and a copy to keep elsewhere.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "../../../../components/action-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { Ago, param, type SearchParams } from "../../../../components/ui.tsx";
import { TRAIL_DAYS } from "../../../../../lib/tasks/organisation.ts";
import { canIn } from "../../../../server/access.ts";
import { accountsOf } from "../../../../server/accounts.ts";
import { partsKept, reachOf, trailOf } from "../../../../server/trail.ts";
import { detailWords, doneWords, peopleIn, whoWords } from "../../../../server/trail-words.ts";
import { organisationFor } from "../organisation.ts";
import { CodeField } from "../../code-field.tsx";
import { checkTrailAction, keepTrailAction } from "./actions.ts";

export const metadata: Metadata = { title: "Audit trail" };

const PAGE = 50;

export default async function TrailPage({ params, searchParams }: { params: Promise<{ org: string }>; searchParams: SearchParams }) {
  const { viewer, organisation: o } = await organisationFor((await params).org, "audit:read");
  const asked = await searchParams;
  const of = param(asked["of"]);
  const reach = await reachOf(o, of);
  if (!reach) notFound();
  const trail = trailOf(reach.chain);
  const [head, left] = await Promise.all([trail.head(), partsKept(o)]);
  // The first that's this organisation's to read, and the last, where the team is in another now.
  const least = (reach.start?.seq ?? 0) + 1;
  const most = reach.end?.seq ?? Infinity;
  const before = Number(param(asked["before"])) || null;
  const top = Math.min(before && before > 1 ? before - 1 : (head?.seq ?? 0), most);
  // Those the store hasn't noted as its last yet come with the newest.
  const entries = (await trail.read(Math.max(least, top - PAGE + 1), before ? top : Math.min(top + PAGE, most))).reverse();
  const accounts = await accountsOf(peopleIn(entries));
  const emails = new Map([...accounts].map(([id, account]) => [id, account.email]));
  const oldest = entries.at(-1)?.seq ?? 1;
  const here = `/organisation/${o.id}/audit`;
  const query = (more: Record<string, string>) => `?${new URLSearchParams({ ...(of ? { of } : {}), ...more })}`;
  return (
    <>
      <form className="panel filters" method="get" aria-label="Choose a trail">
        <label>
          Trail
          <select name="of" defaultValue={of} key={of}>
            <option value="">{o.name} itself</option>
            {o.teams.map((team) => (
              <option key={team} value={team}>
                {team}
              </option>
            ))}
            {left.map((part) => (
              <option key={part.of} value={part.of}>
                {part.team}, until it left on {part.until.toISOString().slice(0, 10)}
              </option>
            ))}
          </select>
        </label>
        <div className="inline">
          <button type="submit">Show</button>
        </div>
      </form>
      <section className="panel" aria-labelledby="entries">
        <h2 id="entries">What was done</h2>
        {entries.length ? (
          <ol className="plain rows audit">
            {entries.map((e) => (
              <li key={e.seq}>
                <span className="when small muted">
                  <Ago at={e.at} />
                </span>
                <div>
                  <div className="head">
                    <span className="title">{doneWords(e.does)}</span>
                  </div>
                  <div className="small">
                    {whoWords(e.who, emails)}
                    {e.for ? <span className="muted"> for {whoWords(e.for, emails).replace(/^The /, "the ")}</span> : null}
                    {e.target ? ` → ${e.target.startsWith("person:") ? whoWords(e.target, emails) : e.target}` : ""}
                    {e.detail ? <span className="muted"> · {detailWords(e.detail, emails)}</span> : null}
                  </div>
                  <div className="small muted">
                    Entry {e.seq} · {e.where === "site" ? "on this site" : `on ${e.where.replace(/^machine:/, "")}`}
                    {e.commit ? (
                      <>
                        {" "}
                        · <code>{e.commit.slice(0, 9)}</code>
                      </>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="empty">Nothing yet.</p>
        )}
        {oldest > Math.max(least, head?.from ?? 1) ? (
          <p>
            <Link href={`${here}${query({ before: String(oldest) })}`}>Older entries →</Link>
          </p>
        ) : null}
      </section>
      <section className="panel" aria-labelledby="check">
        <h2 id="check">Check it, or keep a copy</h2>
        <p className="small muted">
          Each entry carries the hash of the one before it, so one that was changed, taken out, moved or cut off shows. It names people by their
          account&apos;s id only; this page looks their addresses up.
        </p>
        <ActionForm action={checkTrailAction} className="inline">
          <input type="hidden" name="org" value={o.id} />
          <input type="hidden" name="of" value={of} />
          <SubmitButton>Check it now</SubmitButton>
        </ActionForm>
        <p className="small">
          <a href={`${here}/export${query({ as: "jsonl" })}`} download>
            JSON lines
          </a>{" "}
          <span className="muted">
            (<code>a6g audit verify --file</code> checks it anywhere) ·{" "}
          </span>
          <a href={`${here}/export${query({ as: "csv" })}`} download>
            CSV
          </a>
        </p>
      </section>
      <section className="panel" aria-labelledby="kept">
        <h2 id="kept">How long it&apos;s kept</h2>
        <p className="small muted">
          {o.retention.trailDays ? `${o.retention.trailDays} days: this trail and each team's.` : "For good: this trail and each team's."}
        </p>
        {canIn(viewer, "organisation:manage", o.id) ? (
          <details className="part">
            <summary>Change how long</summary>
            <ActionForm action={keepTrailAction} className="stack">
              <input type="hidden" name="org" value={o.id} />
              <label>
                Days, from {TRAIL_DAYS.least} to {TRAIL_DAYS.most}; empty keeps it for good
                <input name="days" inputMode="numeric" pattern="[0-9]{1,4}" maxLength={4} defaultValue={o.retention.trailDays ?? ""} />
              </label>
              <CodeField id="keep-code" />
              <SubmitButton>Keep it that long</SubmitButton>
            </ActionForm>
          </details>
        ) : null}
      </section>
    </>
  );
}
