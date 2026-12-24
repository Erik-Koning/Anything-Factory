// What's kept of the organisation and of each of its people: a copy to take away, and deletion.
import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "../../../../components/action-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { canIn } from "../../../../server/access.ts";
import { accountsOf } from "../../../../server/accounts.ts";
import { config } from "../../../../server/config.ts";
import { organisationsNow, peopleOf } from "../../../../server/organisations.ts";
import { answersFor, eraseProblem, stillRun } from "../../../../server/records.ts";
import { CodeField } from "../../code-field.tsx";
import { organisationFor } from "../organisation.ts";
import { deleteOrganisationAction, erasePersonAction } from "./actions.ts";

export const metadata: Metadata = { title: "Data" };

export default async function DataPage({ params }: { params: Promise<{ org: string }> }) {
  const { viewer, organisation: o } = await organisationFor((await params).org, "organisation:manage");
  const [accounts, all, running] = await Promise.all([accountsOf(peopleOf(o)), organisationsNow(), viewer.admin ? stillRun(o) : []]);
  const people = await Promise.all(
    [...accounts.values()]
      .sort((a, b) => a.email.localeCompare(b.email))
      .map(async (person) => ({ person, problem: eraseProblem(viewer, person, o, await answersFor(viewer, person, o, all)) }))
  );
  const here = `/organisation/${o.id}/data/export`;
  return (
    <>
      <section className="panel" aria-labelledby="copy">
        <h2 id="copy">A copy of everything</h2>
        <p className="small muted">
          Its people, groups, roles, rules and sign-in (without secrets), and its teams&apos; tasks, requests, decisions, controls and spend: JSON lines, a
          document each. {canIn(viewer, "audit:read", o.id) ? <Link href={`/organisation/${o.id}/audit`}>Its audit trail</Link> : "Its audit trail"} is a
          file of its own.
        </p>
        <p>
          <a href={here} download>
            Download it
          </a>
        </p>
      </section>
      <section className="panel" aria-labelledby="people">
        <h2 id="people">A person</h2>
        <p className="small muted">
          Erasing takes away their account, their ways of signing in, their machines&apos; keys, their part in every team, and their name and address
          wherever they are. What they wrote stays, as &quot;someone since erased&quot;. The audit trail keeps their account&apos;s id alone, so it still
          checks out. A directory that still lists them adds them again: take them out there first. A copy has all of that for someone whose account is{" "}
          {o.name}&apos;s own: an address in a domain it has proven, and no part elsewhere. For anyone else it has their role, their groups and what they
          did here.
        </p>
        {people.length ? (
          <ul className="plain rows">
            {people.map(({ person, problem }) => (
              <li key={person.id}>
                <div className="head">
                  <span className="title">{person.email}</span>
                  <a href={`${here}?person=${person.id}`} download aria-label={`Copy of what's kept of ${person.email}`}>
                    Copy
                  </a>
                </div>
                {problem ? (
                  <p className="small muted">{problem}</p>
                ) : (
                  <details className="part">
                    <summary>Erase {person.email}</summary>
                    <ActionForm action={erasePersonAction} className="stack">
                      <input type="hidden" name="org" value={o.id} />
                      <input type="hidden" name="userId" value={person.id} />
                      <p className="small">There&apos;s no way back. Take a copy first if they, or you, want one.</p>
                      <CodeField id={`erase-${person.id}`} />
                      <SubmitButton className="danger">Erase them</SubmitButton>
                    </ActionForm>
                  </details>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">Nobody is in it.</p>
        )}
        <p className="small muted">The installation&apos;s own audit log lets go of each event after {config().auditDays} days, whoever it names.</p>
      </section>
      {viewer.admin ? (
        <section className="panel" aria-labelledby="delete">
          <h2 id="delete">Delete {o.name}</h2>
          <p className="small muted">
            Its roles, groups, rules, sign-in and audit trail go, and its teams are in no organisation, as before it. Take a copy of its audit trail first:
            the installation&apos;s own audit log keeps where it ended, so a copy can still be checked.
          </p>
          <details className="part">
            <summary>Delete it</summary>
            <ActionForm action={deleteOrganisationAction} className="stack">
              <input type="hidden" name="org" value={o.id} />
              <label className="check">
                <input type="checkbox" name="records" value="yes" disabled={running.length > 0} />
                With its teams&apos; records, and the accounts of its people who have no part elsewhere
              </label>
              {running.length ? (
                <p className="hint">
                  A Mac still runs {running.join(", ")}: its records can go once it&apos;s unregistered there (<code>a6g unregister</code>).
                </p>
              ) : null}
              <label>
                Its short name, {o.id}, to be sure
                <input name="confirm" autoComplete="off" autoCapitalize="none" required />
              </label>
              <CodeField id="delete-code" />
              <SubmitButton className="danger">Delete {o.name}</SubmitButton>
            </ActionForm>
          </details>
        </section>
      ) : null}
    </>
  );
}
