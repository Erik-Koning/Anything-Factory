// Who may do what in an organisation: who holds each right of the operator's, and the roles it defines.
import { NOT_YET, type Right, RIGHTS, type RightRule, shut } from "../../../../../lib/tasks/organisation.ts";
import { ActionForm } from "../../../../components/action-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { mayGiveRight, ORGANISATION_ABILITIES, ROLE_ABILITIES, TEAM_ABILITIES } from "../../../../server/access.ts";
import { accountsOf } from "../../../../server/accounts.ts";
import { allTeams } from "../../../../server/factory.ts";
import type { Organisation } from "../../../../server/organisations.ts";
import { unheld } from "../../../../server/views.ts";
import { CodeField } from "../../code-field.tsx";
import { organisationFor } from "../organisation.ts";
import { rightAction, roleAction } from "./actions.ts";

export const metadata = { title: "Access" };

const LABEL: Readonly<Record<string, string>> = { ...TEAM_ABILITIES, ...ORGANISATION_ABILITIES };

export default async function AccessPage({ params }: { params: Promise<{ org: string }> }) {
  const { viewer, organisation: o } = await organisationFor((await params).org, "organisation:manage");
  const [accounts, teams] = await Promise.all([accountsOf(Object.keys(o.people)), allTeams({ retired: true })]);
  const old = unheld(teams, o.teams);
  const nameOf = (id: string): string => accounts.get(id)?.email ?? "an account that's gone";
  return (
    <>
      <section className="panel" aria-labelledby="rights">
        <h2 id="rights">Who holds each right</h2>
        <p className="small muted">
          These are the operator&apos;s. Name people or groups, and only they do it on {o.name}&apos;s teams, whatever anyone&apos;s role; ask for two, and
          it waits for a second of them under Approvals. Each team&apos;s Mac checks it again. Pausing or stopping a team is never held back.
        </p>
        {old.length ? (
          <p className="notice attention small">
            {old.join(", ")}: this site holds everyone to it, but {old.length === 1 ? "the team's Mac doesn't" : "those teams' Macs don't"} check it again
            yet, with a factory version from before this. Upgrade {old.length === 1 ? "it" : "them"} first.
          </p>
        ) : null}
        {(Object.keys(RIGHTS) as Right[])
          .filter((right) => !NOT_YET.includes(right))
          .map((right) => (
            <RightPart key={right} o={o} right={right} mine={mayGiveRight(viewer, o, right)} nameOf={nameOf} />
          ))}
      </section>

      <section className="panel" aria-labelledby="roles">
        <h2 id="roles">Roles</h2>
        <p className="small muted">
          What a role may do, on the teams it&apos;s given on. Give it to someone under People and teams, on all the teams, or to a group, on the
          group&apos;s.
        </p>
        <ul className="plain rows small">
          <li>
            <strong>admin</strong>: everything on {o.name}&apos;s teams, and in this organisation.
          </li>
          {Object.entries(ROLE_ABILITIES).map(([role, abilities]) => (
            <li key={role}>
              <strong>{role}</strong>: {abilities.map((a) => LABEL[a]).join("; ")}.
            </li>
          ))}
        </ul>
        {Object.entries(o.roles).map(([id, role]) => (
          <section key={id} className="part" aria-labelledby={`role-${id}`}>
            <h3 id={`role-${id}`}>{role.name}</h3>
            <div className="part-body">
              <p className="small">{role.abilities.map((a) => LABEL[a] ?? a).join("; ") || "Nothing yet"}.</p>
              <details className="more">
                <summary aria-label={`Change ${role.name}`}>Change it</summary>
                <ActionForm action={roleAction} className="stack">
                  <input type="hidden" name="org" value={o.id} />
                  <input type="hidden" name="role" value={id} />
                  <RoleFields name={role.name} has={role.abilities} />
                  <CodeField id={`role-code-${id}`} />
                  <div className="inline">
                    <SubmitButton className="primary" name="move" value="save">
                      Save
                    </SubmitButton>
                    <SubmitButton className="quiet danger" name="move" value="remove" label={`Remove the role ${role.name}`}>
                      Remove the role
                    </SubmitButton>
                  </div>
                </ActionForm>
              </details>
            </div>
          </section>
        ))}
        <details className="more">
          <summary>Make a role</summary>
          <ActionForm action={roleAction} className="stack">
            <input type="hidden" name="org" value={o.id} />
            <input type="hidden" name="move" value="make" />
            <label>
              Short name
              <input name="role" required maxLength={40} pattern="[a-z][a-z0-9\-]*" autoComplete="off" />
            </label>
            <RoleFields />
            <CodeField id="role-code-new" />
            <div>
              <SubmitButton className="primary">Make the role</SubmitButton>
            </div>
          </ActionForm>
        </details>
      </section>
    </>
  );
}

function RoleFields({ name, has = [] }: { name?: string; has?: readonly string[] }) {
  const boxes = (legend: string, abilities: Readonly<Record<string, string>>) => (
    <fieldset className="choices">
      <legend>{legend}</legend>
      {Object.entries(abilities).map(([ability, says]) => (
        <label key={ability} className="check">
          <input type="checkbox" name="ability" value={ability} defaultChecked={has.includes(ability)} />
          {says}
        </label>
      ))}
    </fieldset>
  );
  return (
    <>
      <label>
        Name
        <input name="name" required maxLength={80} defaultValue={name} autoComplete="off" />
      </label>
      {boxes("On its teams", TEAM_ABILITIES)}
      {boxes("In the organisation, for someone who has it on all the teams", ORGANISATION_ABILITIES)}
    </>
  );
}

function RightPart({ o, right, mine, nameOf }: { o: Organisation; right: Right; mine: boolean; nameOf: (id: string) => string }) {
  const { title, says, two } = RIGHTS[right];
  const rule: RightRule | undefined = o.rights[right];
  const named = rule && !rule.anyone;
  const holders = named ? [...rule.groups.map((id) => o.groups[id]?.name ?? id), ...rule.people.map(nameOf)].join(", ") : "";
  return (
    <section className="part" aria-labelledby={`right-${right}`}>
      <h3 id={`right-${right}`}>{title}</h3>
      <div className="part-body">
        <p className="small">
          {named ? holders || "Nobody" : "Whoever may by their role"}
          {rule?.two ? ", two different people" : ""}
          <span className="muted"> · {says}</span>
        </p>
        {shut(o, right) ? (
          <p className="notice attention small">
            <span>Too few people hold it, so nobody can. Name someone.</span>
          </p>
        ) : null}
        {mine ? (
          <details className="more">
            <summary aria-label={`Change who holds: ${title}`}>Change it</summary>
            <ActionForm action={rightAction} className="stack">
              <input type="hidden" name="org" value={o.id} />
              <input type="hidden" name="right" value={right} />
              {Object.keys(o.groups).length ? (
                <fieldset className="choices">
                  <legend>Groups</legend>
                  {Object.entries(o.groups).map(([id, group]) => (
                    <label key={id} className="check">
                      <input type="checkbox" name="group" value={id} defaultChecked={rule?.groups.includes(id)} />
                      {group.name}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {Object.keys(o.people).length ? (
                <fieldset className="choices">
                  <legend>People</legend>
                  {Object.keys(o.people).map((id) => (
                    <label key={id} className="check">
                      <input type="checkbox" name="person" value={id} defaultChecked={rule?.people.includes(id)} />
                      {nameOf(id)}
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {two ? (
                <label className="check">
                  <input type="checkbox" name="two" value="yes" defaultChecked={rule?.two} />
                  It takes two different people
                </label>
              ) : null}
              <p className="hint">Tick nobody, and it&apos;s whoever may by their role. You keep it yourself only if you&apos;re one of those you tick.</p>
              <CodeField id={`right-code-${right}`} />
              <div>
                <SubmitButton className="primary">Save</SubmitButton>
              </div>
            </ActionForm>
          </details>
        ) : null}
      </div>
    </section>
  );
}
