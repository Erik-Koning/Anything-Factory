import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SubmitButton } from "../../../components/submit-button.tsx";
import { Chip, Notice, type SearchParams } from "../../../components/ui.tsx";
import { can, LIMITS, TEAM_ROLES } from "../../../server/access.ts";
import { auth, isAdminRole } from "../../../server/auth.ts";
import { allTeams } from "../../../server/factory.ts";
import { type Membership, memberships } from "../../../server/people.ts";
import { requireViewer } from "../../../server/viewer.ts";
import { banAction, changeRoleAction, inviteAction, removeAction, unbanAction } from "./actions.ts";
import { ActionForm } from "../../../components/action-form.tsx";

export const metadata: Metadata = { title: "People" };

interface Account {
  id: string;
  name: string;
  email: string;
  role?: string | null;
  banned?: boolean | null;
}

export default async function PeoplePage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireViewer();
  if (!can(viewer, "people:manage")) notFound();
  const [teams, listed, all] = await Promise.all([
    allTeams(),
    auth().api.listUsers({ query: { limit: 500, sortBy: "email", sortDirection: "asc" }, headers: await headers() }),
    memberships(),
  ]);
  const users = listed.users as Account[];
  const byUser = new Map<string, Membership[]>();
  for (const m of all) byUser.set(m.userId, [...(byUser.get(m.userId) ?? []), m]);
  return (
    <>
      <h1>People</h1>
      <p className="lede">Invite people to a team, set their role there, and remove them. Admins are made with create-admin.</p>
      {can(viewer, "organisations:all") ? (
        <p className="small muted">
          Several departments or clients, each with its own people and rules? Put their teams in <Link href="/organisation">an organisation</Link>.
        </p>
      ) : null}
      <Notice searchParams={searchParams} />
      <section className="panel" aria-labelledby="invite">
        <h2 id="invite">Invite someone</h2>
        {teams.length ? (
          <ActionForm action={inviteAction} className="stack">
            <div className="inline">
              <label>
                Email
                <input name="email" type="email" required maxLength={LIMITS.email} autoComplete="off" />
              </label>
              <label>
                Name
                <input name="name" required maxLength={LIMITS.name} autoComplete="off" />
              </label>
            </div>
            <div className="inline">
              <div className="field">
                <label htmlFor="invite-team">Team</label>
                <select id="invite-team" name="team" required>
                  {teams.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.title || t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="invite-role">Role</label>
                <select id="invite-role" name="role" defaultValue="contributor">
                  {TEAM_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <label>
                What they are to the team&apos;s agents
                <input name="label" maxLength={LIMITS.label} placeholder="customer, sales, support…" autoComplete="off" />
              </label>
            </div>
            <p className="hint">
              A contributor sends requests and sees their own, and the team&apos;s overview. A member also sees the board, each task, the graph and every
              request (senders by role), and suggests tasks for the planner to triage. Agents see the role you give here, never a name or email.
            </p>
            <div>
              <SubmitButton className="primary">Invite</SubmitButton>
            </div>
          </ActionForm>
        ) : (
          <p className="empty">No team has published its settings yet.</p>
        )}
      </section>
      <section className="panel" aria-labelledby="everyone">
        <h2 id="everyone">Everyone</h2>
        <ul className="plain rows">
          {users.map((u) => {
            const admin = isAdminRole(u.role);
            const theirs = byUser.get(u.id) ?? [];
            return (
              <li key={u.id} className="person">
                <div className="who-they-are">
                  <div className="head">
                    <span className="title">{u.name}</span>
                    {admin ? <Chip tone="ok">admin</Chip> : null}
                    {u.banned ? <Chip tone="warn">banned</Chip> : null}
                  </div>
                  <p className="small muted">{u.email}</p>
                </div>
                <div className="their-teams">
                  {theirs.length ? (
                    <ul className="plain memberships">
                      {theirs.map((m) => (
                        <li key={m.team}>
                          <span className="on-team">{m.team}</span>
                          {/* The role and the key that saves it, joined: each team's own. */}
                          <ActionForm action={changeRoleAction} className="role-pick">
                            <input type="hidden" name="userId" value={u.id} />
                            <input type="hidden" name="team" value={m.team} />
                            <label className="sr" htmlFor={`role-${u.id}-${m.team}`}>{`${u.email}'s role on ${m.team}`}</label>
                            <select id={`role-${u.id}-${m.team}`} name="role" defaultValue={m.role}>
                              {TEAM_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                            <SubmitButton className="s" label={`Save ${u.email}'s role on ${m.team}`}>
                              Save
                            </SubmitButton>
                          </ActionForm>
                          <ActionForm action={removeAction}>
                            <input type="hidden" name="userId" value={u.id} />
                            <input type="hidden" name="team" value={m.team} />
                            <SubmitButton className="quiet danger s" label={`Remove ${u.email} from ${m.team}`}>
                              Remove
                            </SubmitButton>
                          </ActionForm>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="small muted">{admin ? "Sees every team." : "On no team."}</p>
                  )}
                </div>
                <div className="their-access">
                  {!admin && u.id !== viewer.userId ? (
                    u.banned ? (
                      <ActionForm action={unbanAction}>
                        <input type="hidden" name="userId" value={u.id} />
                        <SubmitButton className="s" label={`Unban ${u.email}`}>
                          Unban
                        </SubmitButton>
                      </ActionForm>
                    ) : (
                      // Asked for first: a ban ends every session the person has. The row says whose it is; a screen reader
                      // hears the address too.
                      <details className="more ban">
                        <summary aria-label={`Ban from signing in: ${u.email}`}>Ban from signing in…</summary>
                        <ActionForm action={banAction} className="stack">
                          <input type="hidden" name="userId" value={u.id} />
                          <p className="hint">It signs them out everywhere and unlinks their machines; Unban lets them in again.</p>
                          <label>
                            {`Why ban ${u.email} (optional)`}
                            <input name="reason" maxLength={LIMITS.label} autoComplete="off" />
                          </label>
                          <div>
                            <SubmitButton className="danger">Ban and sign out</SubmitButton>
                          </div>
                        </ActionForm>
                      </details>
                    )
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
