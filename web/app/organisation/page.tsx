import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "../../components/action-form.tsx";
import { SubmitButton } from "../../components/submit-button.tsx";
import { Notice, type SearchParams } from "../../components/ui.tsx";
import { can, visibleOrganisations } from "../../server/access.ts";
import { organisations } from "../../server/organisations.ts";
import { requireViewer } from "../../server/viewer.ts";
import { createAction } from "./actions.ts";

import { sectionsOf } from "./[org]/organisation.ts";

export const metadata: Metadata = { title: "Organisations" };

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : one === "person" ? "people" : `${one}s`}`;

// The organisations above the teams: every one for the installation's admin, who sets them up; the ones they've a part
// in for anyone else. Until there's one, every team is in the same place, as before, and only a line on an admin's People links here.
export default async function OrganisationsPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireViewer();
  const theirs = visibleOrganisations(viewer, await organisations());
  const all = can(viewer, "organisations:all");
  if (!theirs.length && !all) notFound();
  return (
    <>
      <Notice searchParams={searchParams} />
      <h1>Organisations</h1>
      <p className="lede">
        An organisation has teams, the people who work with them, and the rules none of its teams may loosen. People in one see nothing of another.
      </p>
      <section className="panel" aria-labelledby="theirs">
        <h2 id="theirs">{all ? "All of them" : "Yours"}</h2>
        {theirs.length ? (
          <ul className="plain rows">
            {theirs.map((o) => (
              <li key={o.id}>
                <Link className="title" href={sectionsOf(viewer, o.id)[0]?.href ?? `/organisation/${o.id}`}>
                  {o.name}
                </Link>
                <p className="small muted">
                  {count(o.teams.length, "team")},{" "}
                  {count(new Set([...Object.keys(o.people), ...Object.values(o.groups).flatMap((g) => g.people)]).size, "person")}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">
            None yet: every team is in one place, and you hold every right. Setting one up changes nothing for a team until you put it there.
          </p>
        )}
      </section>
      {all ? (
        <section className="panel" aria-labelledby="new">
          <h2 id="new">Set one up</h2>
          <ActionForm action={createAction} className="stack">
            <div className="inline">
              <label>
                Name
                <input name="name" required maxLength={80} autoComplete="off" />
              </label>
              <label>
                Short name
                <input name="org" required maxLength={40} pattern="[a-z][a-z0-9\-]*" autoComplete="off" />
              </label>
            </div>
            <p className="hint">The short name is in its address and can&apos;t change: lowercase letters, digits and dashes.</p>
            <div>
              <SubmitButton className="primary">Set it up</SubmitButton>
            </div>
          </ActionForm>
        </section>
      ) : null}
    </>
  );
}
