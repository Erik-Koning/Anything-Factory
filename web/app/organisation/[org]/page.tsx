import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ActionForm } from "../../../components/action-form.tsx";
import { SubmitButton } from "../../../components/submit-button.tsx";
import { Chip } from "../../../components/ui.tsx";
import { ADMIN_ROLE, type Group, type Organisation, RIGHTS } from "../../../../lib/tasks/organisation.ts";
import {
  can,
  groupTakesCode,
  heldBy,
  isAdminOf,
  LIMITS,
  mayChange,
  mayGive,
  mayGiveRight,
  roleGrant,
  roleTakesCode,
  TEAM_ROLES,
} from "../../../server/access.ts";
import { accountsOf } from "../../../server/accounts.ts";
import { allTeams } from "../../../server/factory.ts";
import { losesOn, outsiders } from "../../../server/places.ts";
import { groupAction, personAction, renameAction, teamAction } from "../actions.ts";
import { CodeField, CodeForRole } from "../code-field.tsx";
import { organisationFor } from "./organisation.ts";

export const metadata: Metadata = { title: "People and teams" };

// The roles a form may offer here, by what they're called: the built-in ones, and the organisation's own. `code`: giving
// it takes one.
interface Role {
  id: string;
  name: string;
  code: boolean;
}
const rolesOf = (o: Organisation): Role[] =>
  [
    { id: ADMIN_ROLE, name: "admin" },
    ...TEAM_ROLES.map((id) => ({ id, name: id })),
    ...Object.entries(o.roles).map(([id, { name }]) => ({ id, name })),
  ].map((role) => ({ ...role, code: roleTakesCode(o, role.id) }));
// Its options; one that's theirs already takes no code to keep.
const options = (roles: Role[], had: string | null = null) =>
  roles.map((r) => (
    <option key={r.id} value={r.id} {...(r.code && r.id !== had ? { "data-code": "" } : {})}>
      {r.name}
    </option>
  ));

// Who's in the organisation and what they are there, its groups, and its teams. Names and addresses come from the
// accounts; the organisation keeps ids.
export default async function OrganisationPage({ params }: { params: Promise<{ org: string }> }) {
  const { viewer, organisation: o } = await organisationFor((await params).org, "people:manage");
  const everywhere = can(viewer, "organisations:all");
  const [teams, outside] = await Promise.all([allTeams({ retired: true }), outsiders(o)]);
  const accounts = await accountsOf([...Object.keys(o.people), ...outside.map((one) => one.userId)]);
  const others = everywhere ? teams.filter((t) => !o.teams.includes(t.name)) : [];
  // Who'd lose their role on each team that could be put in, named before it is.
  const loses = await Promise.all(others.map(async (t) => ({ team: t, people: await losesOn(o, t.name) })));
  const people = Object.entries(o.people)
    .map(([id, role]) => ({ id, role, account: accounts.get(id) ?? null }))
    .sort((a, b) => (a.account?.email ?? "").localeCompare(b.account?.email ?? ""));
  const roles = rolesOf(o).filter((r) => mayGive(viewer, o, r.id));
  const titles = new Map(teams.map((t) => [t.name, t.title || t.name]));
  const nameOf = (id: string): string => accounts.get(id)?.email ?? "an account that's gone";
  const roleName = (id: string): string => roleGrant(o, id)?.role ?? `${id}, which is gone`;
  const visitors = [...new Set(outside.map((one) => one.userId))].flatMap((id) => {
    const account = accounts.get(id);
    return account ? [{ account, on: outside.filter((one) => one.userId === id) }] : [];
  });
  return (
    <>
      <section className="panel" aria-labelledby="teams">
        <h2 id="teams">Teams</h2>
        {o.teams.length ? (
          <ul className="plain rows">
            {o.teams.map((team) => (
              <li key={team} className="row-with-key">
                <span className="title">{titles.get(team) ?? team}</span>
                {everywhere ? (
                  <ActionForm action={teamAction}>
                    <input type="hidden" name="org" value={o.id} />
                    <input type="hidden" name="team" value={team} />
                    <input type="hidden" name="move" value="out" />
                    <SubmitButton className="quiet danger s" label={`Take ${titles.get(team) ?? team} out of ${o.name}`}>
                      Take out
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">No teams yet.{everywhere ? "" : " Whoever runs this installation puts teams in an organisation."}</p>
        )}
        {everywhere ? (
          <ActionForm action={teamAction} className="stack">
            <input type="hidden" name="org" value={o.id} />
            <div className="inline">
              <div className="field">
                <label htmlFor="put-team">Put a team in</label>
                <select id="put-team" name="team" required>
                  {others.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.title || t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <SubmitButton>Put it in</SubmitButton>
              </div>
            </div>
            {loses.flatMap(({ team, people }) =>
              people.length
                ? [
                    <p key={team.name} className="notice attention small">
                      <span>
                        With {team.title || team.name}, {people.map((one) => one.email).join(", ")} {people.length === 1 ? "loses" : "lose"} the role they
                        have on it: {people.length === 1 ? "they aren't" : "none of them is"} in {o.name}.
                      </span>
                      <input type="hidden" name={`lose-${team.name}`} value={people.map((one) => one.id).join(",")} />
                    </p>,
                  ]
                : []
            )}
            <p className="hint">
              A team is in one organisation at most: it leaves the one it&apos;s in. Its tasks and history go with it; what its audit trail says up to now
              stays with the one it leaves.
            </p>
          </ActionForm>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="people">
        <h2 id="people">People</h2>
        {people.length ? (
          <ul className="plain rows">
            {people.map(({ id, role, account }) => (
              <li key={id} className="person">
                <div className="who-they-are">
                  <div className="head">
                    <span className="title">{account?.name ?? "Account gone"}</span>
                    {account?.banned ? <Chip tone="warn">{account.left ? "left the directory" : "banned"}</Chip> : null}
                  </div>
                  <p className="small muted">{nameOf(id)}</p>
                </div>
                <div className="their-teams">
                  {mayChange(viewer, o, id) ? (
                    <div className="memberships">
                      <ActionForm action={personAction} className="role-pick">
                        <input type="hidden" name="org" value={o.id} />
                        <input type="hidden" name="userId" value={id} />
                        <input type="hidden" name="move" value="role" />
                        <label className="sr" htmlFor={`role-${id}`}>{`${nameOf(id)}'s role`}</label>
                        <select id={`role-${id}`} name="role" defaultValue={role}>
                          {options(roles, role)}
                        </select>
                        <SubmitButton className="s" label={`Save ${nameOf(id)}'s role`}>
                          Save
                        </SubmitButton>
                        <CodeForRole id={`role-code-${id}`} />
                      </ActionForm>
                    </div>
                  ) : (
                    <p className="small">{roleName(role)}</p>
                  )}
                  <p className="small muted">
                    {Object.values(o.groups)
                      .filter((g) => g.people.includes(id))
                      .map((g) => g.name)
                      .join(", ") || "In no group."}
                  </p>
                </div>
                <div className="their-access">
                  {mayChange(viewer, o, id) ? (
                    <ActionForm action={personAction}>
                      <input type="hidden" name="org" value={o.id} />
                      <input type="hidden" name="userId" value={id} />
                      <input type="hidden" name="move" value="remove" />
                      <SubmitButton className="quiet danger s" label={`Take ${nameOf(id)} out of ${o.name}`}>
                        Take out
                      </SubmitButton>
                    </ActionForm>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">Nobody yet. You, as the installation&apos;s admin, see every organisation without being in it.</p>
        )}
        <details className="more">
          <summary>Add someone</summary>
          <ActionForm action={personAction} className="stack">
            <input type="hidden" name="org" value={o.id} />
            <input type="hidden" name="move" value="add" />
            <div className="inline">
              <label>
                Email
                <input name="email" type="email" required maxLength={LIMITS.email} autoComplete="off" />
              </label>
              <label>
                Name
                <input name="name" required maxLength={LIMITS.name} autoComplete="off" />
              </label>
              <div className="field">
                <label htmlFor="add-role">Role on all its teams</label>
                <select id="add-role" name="role" defaultValue="contributor">
                  {options(roles)}
                </select>
              </div>
            </div>
            <CodeForRole id="add-code" />
            <p className="hint">
              An admin does everything here and nothing outside it. A member and a contributor are what they are on a team, on all of these. For a role on
              some teams only, make a group with those teams.
            </p>
            <div>
              <SubmitButton className="primary">Add and email a link</SubmitButton>
            </div>
          </ActionForm>
        </details>
      </section>

      {visitors.length ? (
        <section className="panel" aria-labelledby="outside">
          <h2 id="outside">From outside, on its teams</h2>
          <p className="small muted">
            They&apos;ve a role on a team of {o.name}&apos;s and aren&apos;t in it: from before the team was here, or given by whoever runs this
            installation.
          </p>
          <ul className="plain rows">
            {visitors.map(({ account, on }) => (
              <li key={account.id} className="row-with-key">
                <div>
                  <span className="title">{account.email}</span>
                  <p className="small muted">
                    {on.map((one) => `${one.role} of ${titles.get(one.team) ?? one.team}`).join(", ")}
                    {account.admin ? " · runs this installation" : ""}
                  </p>
                </div>
                {on.every((one) => mayGive(viewer, o, one.role)) ? (
                  <ActionForm action={personAction}>
                    <input type="hidden" name="org" value={o.id} />
                    <input type="hidden" name="userId" value={account.id} />
                    <input type="hidden" name="move" value="off-teams" />
                    <SubmitButton className="quiet danger s" label={`Take ${account.email} off ${o.name}'s teams`}>
                      Take off
                    </SubmitButton>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="groups">
        <h2 id="groups">Groups</h2>
        <p className="small muted">
          People who belong together: a department and its teams, or those who approve releases. A group&apos;s role is on its own teams.
        </p>
        {Object.entries(o.groups).map(([id, group]) => (
          <GroupPart
            key={id}
            o={o}
            id={id}
            group={group}
            mine={mayGive(viewer, o, group.role) && heldBy(o, id).every((right) => mayGiveRight(viewer, o, right))}
            roles={roles}
            titles={titles}
            nameOf={nameOf}
            roleName={roleName}
          />
        ))}
        <details className="more">
          <summary>Make a group</summary>
          <ActionForm action={groupAction} className="stack">
            <input type="hidden" name="org" value={o.id} />
            <input type="hidden" name="move" value="make" />
            <label>
              Short name
              <input name="group" required maxLength={40} pattern="[a-z][a-z0-9\-]*" autoComplete="off" />
            </label>
            <GroupFields id="new" o={o} group={null} roles={roles} titles={titles} />
            <CodeForRole id="group-code-new" />
            <div>
              <SubmitButton className="primary">Make the group</SubmitButton>
            </div>
          </ActionForm>
        </details>
      </section>

      {isAdminOf(viewer, o) ? (
        <section className="panel" aria-labelledby="name">
          <h2 id="name">Its name</h2>
          <ActionForm action={renameAction} className="inline">
            <input type="hidden" name="org" value={o.id} />
            <label>
              What its people and teams read
              <input name="name" required maxLength={80} defaultValue={o.name} key={o.name} autoComplete="off" />
            </label>
            <div>
              <SubmitButton>Rename it</SubmitButton>
            </div>
          </ActionForm>
          <p className="hint">Its short name, {o.id}, is in its address and stays.</p>
        </section>
      ) : null}
    </>
  );
}

function GroupFields({
  id,
  o,
  group,
  roles,
  titles,
}: {
  id: string;
  o: Organisation;
  group: Group | null;
  roles: Role[];
  titles: ReadonlyMap<string, string>;
}) {
  return (
    <>
      <div className="inline">
        <label>
          Name
          <input name="name" required maxLength={80} defaultValue={group?.name} autoComplete="off" />
        </label>
        <div className="field">
          <label htmlFor={`group-role-${id}`}>Role on its teams</label>
          <select id={`group-role-${id}`} name="role" defaultValue={group?.role ?? ""}>
            <option value="">none</option>
            {options(roles, group?.role)}
          </select>
        </div>
      </div>
      {o.teams.length ? (
        <fieldset className="choices">
          <legend>Its teams</legend>
          {o.teams.map((team) => (
            <label key={team} className="check">
              <input type="checkbox" name="team" value={team} defaultChecked={group?.teams.includes(team)} />
              {titles.get(team) ?? team}
            </label>
          ))}
        </fieldset>
      ) : null}
    </>
  );
}

function GroupPart({
  o,
  id,
  group,
  mine,
  roles,
  titles,
  nameOf,
  roleName,
}: {
  o: Organisation;
  id: string;
  group: Group;
  // Whether whoever is looking may change it.
  mine: boolean;
  roles: Role[];
  titles: ReadonlyMap<string, string>;
  nameOf: (id: string) => string;
  roleName: (id: string) => string;
}) {
  const outside = Object.keys(o.people).filter((person) => !group.people.includes(person));
  const holds = heldBy(o, id).map((right) => RIGHTS[right].title);
  // It holds a right, or its role may do more than a member's: each change to it takes a code.
  const code = groupTakesCode(o, id);
  const hidden = (move: string) => (
    <>
      <input type="hidden" name="org" value={o.id} />
      <input type="hidden" name="group" value={id} />
      <input type="hidden" name="move" value={move} />
    </>
  );
  return (
    <section className="part" aria-labelledby={`group-${id}`}>
      <h3 id={`group-${id}`}>{group.name}</h3>
      <div className="part-body">
        <p className="small">
          {group.role ? `${roleName(group.role)} on ` : ""}
          {group.teams.length ? group.teams.map((team) => titles.get(team) ?? team).join(", ") : "No teams of its own"}
          {holds.length ? <span className="muted"> · holds: {holds.join(", ")}</span> : null}
        </p>
        {group.people.length ? (
          <ul className="plain memberships">
            {group.people.map((person) => (
              <li key={person}>
                <span className="on-team">{nameOf(person)}</span>
                {mine && !code ? <TakeOut hidden={hidden("take-out")} person={person} label={`Take ${nameOf(person)} out of ${group.name}`} /> : null}
                {mine && code ? (
                  <details className="more">
                    <summary aria-label={`Take ${nameOf(person)} out of ${group.name}, with a code`}>Take out</summary>
                    <TakeOut hidden={hidden("take-out")} person={person} label={`Take ${nameOf(person)} out of ${group.name}`}>
                      <CodeField id={`out-code-${id}-${person}`} />
                    </TakeOut>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">Nobody in it yet.</p>
        )}
        {mine && outside.length ? (
          <ActionForm action={groupAction} className="inline">
            {hidden("put-in")}
            <div className="field">
              <label htmlFor={`put-in-${id}`}>Put someone in {group.name}</label>
              <select id={`put-in-${id}`} name="userId">
                {outside.map((person) => (
                  <option key={person} value={person}>
                    {nameOf(person)}
                  </option>
                ))}
              </select>
            </div>
            {code ? <CodeField id={`in-code-${id}`} /> : null}
            <div>
              <SubmitButton className="s">Put in</SubmitButton>
            </div>
          </ActionForm>
        ) : null}
        {mine ? (
          <details className="more">
            <summary aria-label={`Change ${group.name}`}>Change it</summary>
            <ActionForm action={groupAction} className="stack">
              {hidden("save")}
              <GroupFields id={id} o={o} group={group} roles={roles} titles={titles} />
              {code ? <CodeField id={`save-code-${id}`} /> : <CodeForRole id={`save-code-${id}`} />}
              <div>
                <SubmitButton className="primary">Save</SubmitButton>
              </div>
            </ActionForm>
            <ActionForm action={groupAction} className="stack">
              {hidden("remove")}
              {code ? <CodeField id={`remove-code-${id}`} /> : null}
              <SubmitButton className="quiet danger s" label={`Remove the group ${group.name}`}>
                Remove the group
              </SubmitButton>
            </ActionForm>
          </details>
        ) : null}
      </div>
    </section>
  );
}

function TakeOut({ hidden, person, label, children }: { hidden: ReactNode; person: string; label: string; children?: ReactNode }) {
  return (
    <ActionForm action={groupAction}>
      {hidden}
      <input type="hidden" name="userId" value={person} />
      {children}
      <SubmitButton className="quiet danger s" label={label}>
        Take out
      </SubmitButton>
    </ActionForm>
  );
}
