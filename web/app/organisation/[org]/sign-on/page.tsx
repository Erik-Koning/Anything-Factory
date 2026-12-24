import type { Metadata } from "next";
import { ActionForm } from "../../../../components/action-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { Ago, Chip } from "../../../../components/ui.tsx";
import { ADMIN_ROLE } from "../../../../../lib/tasks/organisation.ts";
import { isAdminOf, mayGive } from "../../../../server/access.ts";
import { joinsBroken, provenDomains, RECORD, recordOf, signOnOf } from "../../../../server/sign-on.ts";
import { ourAddresses } from "../../../../server/sign-on-provider.ts";
import { CodeField } from "../../code-field.tsx";
import { organisationFor } from "../organisation.ts";
import { domainAction, groupsAction, providerAction, requireAction } from "./actions.ts";
import { DirectoryKey } from "./directory-key.tsx";

export const metadata: Metadata = { title: "Sign-on" };

// How the organisation's people sign in: the domains that are its own, its identity provider, whether everyone must use
// it, and the directory that says who they are. The installation's admins sign in as ever, whatever is set here.
export default async function OrganisationSignOnPage({ params }: { params: Promise<{ org: string }> }) {
  const { viewer, organisation: o } = await organisationFor((await params).org, "organisation:manage");
  const s = await signOnOf(o.id);
  // Whoever controls how people sign in can come in as any of them: only an admin changes it.
  const mine = isAdminOf(viewer, o);
  const at = ourAddresses(o.id);
  const proven = provenDomains(s);
  const broken = joinsBroken(s, o);
  const roles = [
    ...["contributor", "member", ADMIN_ROLE].map((id) => ({ id, name: id })),
    ...Object.entries(o.roles).map(([id, role]) => ({ id, name: role.name })),
  ].filter((role) => mayGive(viewer, o, role.id));
  return (
    <>
      <p className="hint">
        {mine
          ? `Only an admin of ${o.name} changes anything here, with a code, and every admin gets an email that says what changed and who did it.`
          : `Only an admin of ${o.name} changes anything here.`}
      </p>
      <section className="panel" aria-labelledby="domains">
        <h2 id="domains">Domains</h2>
        <p className="lede small">
          The addresses {o.name} may speak for, once a record in their DNS shows they&apos;re its own. Its sign-in and its directory reach nobody else.
        </p>
        {s.domains.length ? (
          <ul className="plain rows">
            {s.domains.map((d) => (
              <li key={d.domain}>
                <div className="head">
                  <span className="title">{d.domain}</span>
                  {d.verifiedAt ? <Chip tone="ok">proven</Chip> : <Chip tone="warn">not proven yet</Chip>}
                </div>
                {d.verifiedAt ? null : (
                  <dl className="facts">
                    <dt>Add a TXT record at</dt>
                    <dd>
                      <code className="key">{`${RECORD}.${d.domain}`}</code>
                    </dd>
                    <dt>that says</dt>
                    <dd>
                      <code className="key">{recordOf(d)}</code>
                    </dd>
                  </dl>
                )}
                {!mine ? null : d.verifiedAt ? (
                  <details className="more">
                    <summary aria-label={`Remove ${d.domain}`}>Remove it</summary>
                    <ActionForm action={domainAction} className="stack">
                      <input type="hidden" name="org" value={o.id} />
                      <input type="hidden" name="domain" value={d.domain} />
                      <input type="hidden" name="move" value="remove" />
                      <CodeField id={`domain-code-${d.domain}`} />
                      <div>
                        <SubmitButton className="danger">{`Remove ${d.domain}`}</SubmitButton>
                      </div>
                    </ActionForm>
                  </details>
                ) : (
                  <ActionForm action={domainAction} className="inline">
                    <input type="hidden" name="org" value={o.id} />
                    <input type="hidden" name="domain" value={d.domain} />
                    <input type="hidden" name="move" value="check" />
                    <CodeField id={`check-code-${d.domain}`} />
                    <div>
                      <SubmitButton className="s">{`Check ${d.domain}`}</SubmitButton>
                    </div>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {mine ? (
          <ActionForm action={domainAction} className="stack">
            <input type="hidden" name="org" value={o.id} />
            <input type="hidden" name="move" value="add" />
            <div className="inline">
              <label>
                Add a domain
                <input name="domain" required maxLength={253} placeholder="example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} />
              </label>
              <CodeField id="domain-code" />
              <div>
                <SubmitButton>Add it</SubmitButton>
              </div>
            </div>
          </ActionForm>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="provider">
        <h2 id="provider">Its own sign-in</h2>
        <p className="lede small">
          {s.provider ? (
            <>
              {s.provider.kind === "saml" ? "SAML" : "OpenID Connect"}, from <b>{s.provider.issuer}</b>, set up <Ago at={s.provider.at.toISOString()} />. A
              session from it lasts a day.
            </>
          ) : (
            "None: its people sign in as anyone does, with a link by email, a password or a passkey."
          )}
        </p>
        {mine ? (
          <>
            <details className="more">
              <summary>{s.provider?.kind === "oidc" ? "Change it (OpenID Connect)" : "Set up with OpenID Connect"}</summary>
              <ActionForm action={providerAction} className="stack">
                <input type="hidden" name="org" value={o.id} />
                <input type="hidden" name="move" value="oidc" />
                <p className="small">
                  Make an app for this site at your provider (a web application), with this redirect address: <code className="key">{at.oidc}</code>
                </p>
                <label>
                  Issuer
                  <input name="issuer" type="url" required placeholder="https://login.example.com" autoComplete="off" />
                </label>
                <label>
                  Client id
                  <input name="clientId" required maxLength={500} autoComplete="off" />
                </label>
                <label>
                  Client secret
                  <input name="clientSecret" type="password" required maxLength={2000} autoComplete="off" />
                </label>
                <CodeField id="oidc-code" />
                <div>
                  <SubmitButton className="primary">Set it up</SubmitButton>
                </div>
              </ActionForm>
            </details>
            <details className="more">
              <summary>{s.provider?.kind === "saml" ? "Change it (SAML)" : "Set up with SAML"}</summary>
              <ActionForm action={providerAction} className="stack">
                <input type="hidden" name="org" value={o.id} />
                <input type="hidden" name="move" value="saml" />
                <dl className="facts">
                  <dt>This site&apos;s entity id (audience)</dt>
                  <dd>
                    <code className="key">{at.entity}</code>
                  </dd>
                  <dt>Where to send the answer (ACS)</dt>
                  <dd>
                    <code className="key">{at.saml}</code>
                  </dd>
                </dl>
                <p className="hint">Your provider sends the person&apos;s email address as the name id, and signs the assertion with SHA-256 or better.</p>
                <label>
                  The provider&apos;s entity id
                  <input name="issuer" required maxLength={1000} autoComplete="off" />
                </label>
                <label>
                  Its sign-in address
                  <input name="entryPoint" type="url" required maxLength={2000} autoComplete="off" />
                </label>
                <label>
                  Its signing certificate
                  <textarea name="certificate" required rows={5} maxLength={20_000} spellCheck={false} />
                </label>
                <CodeField id="saml-code" />
                <div>
                  <SubmitButton className="primary">Set it up</SubmitButton>
                </div>
              </ActionForm>
            </details>
          </>
        ) : null}
        {mine && s.provider ? (
          <details className="more">
            <summary>Remove it</summary>
            <ActionForm action={providerAction} className="stack">
              <input type="hidden" name="org" value={o.id} />
              <input type="hidden" name="move" value="remove" />
              <CodeField id="provider-code" />
              <div>
                <SubmitButton className="danger">Remove its own sign-in</SubmitButton>
              </div>
            </ActionForm>
          </details>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="who">
        <h2 id="who">Who uses it</h2>
        {broken ? (
          <p className="notice attention" role="status">
            Nobody new joins {o.name} now: whoever came in was to get the role {s.joinAs}, which isn&apos;t there any more.{" "}
            {mine ? "Choose another below, then add whoever came in meanwhile on the organisation's page." : "Its admin has to choose another."}
          </p>
        ) : null}
        {mine ? (
          <ActionForm action={requireAction} className="stack">
            <input type="hidden" name="org" value={o.id} />
            <label className="check">
              <input type="checkbox" name="required" value="yes" defaultChecked={s.required} />
              Everyone{proven.length ? ` at ${proven.join(", ")}` : " in its domains"} signs in through it, and no other way
            </label>
            <div className="field">
              <label htmlFor="join-as">Someone who comes in through it, or from its directory, joins {o.name} as</label>
              <select id="join-as" name="joinAs" defaultValue={s.joinAs ?? ""}>
                <option value="">Nobody joins by themselves</option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </select>
            </div>
            <p className="hint">
              The installation&apos;s admins sign in as they always have, whatever is set here, so a sign-in that breaks locks nobody out of the
              installation.
            </p>
            <CodeField id="require-code" />
            <div>
              <SubmitButton className="primary">Save who uses it</SubmitButton>
            </div>
          </ActionForm>
        ) : (
          <p className="small">
            {s.required ? `Everyone at ${proven.join(", ")} signs in through it, and no other way.` : "Nobody has to: they may sign in as anyone does."}{" "}
            {s.joinAs && !broken ? `Whoever comes in through it joins ${o.name} as ${o.roles[s.joinAs]?.name ?? s.joinAs}.` : ""}
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="directory">
        <h2 id="directory">Its directory</h2>
        <p className="lede small">
          {s.directory ? (
            <>
              On since <Ago at={s.directory.at.toISOString()} />
              {s.directory.usedAt ? (
                <>
                  , last heard from <Ago at={s.directory.usedAt.toISOString()} />.
                </>
              ) : (
                ", and not heard from yet."
              )}{" "}
              Someone it turns off is signed out everywhere as it says so, and can&apos;t sign in again.
            </>
          ) : (
            "Off. Turned on, your directory (Okta, Entra and others, over SCIM 2.0) says who your people are: someone it removes is signed out everywhere at once."
          )}
        </p>
        {mine ? (
          <>
            <DirectoryKey org={o.id} on={s.directory !== null}>
              <p className="small">
                Its address for this site: <code className="key">{at.directory}</code>
              </p>
              <CodeField id="directory-code" />
            </DirectoryKey>
            {Object.keys(o.groups).length ? (
              <details className="more">
                <summary>Groups from the directory</summary>
                <ActionForm action={groupsAction} className="stack">
                  <input type="hidden" name="org" value={o.id} />
                  <p className="hint">
                    Name the directory&apos;s own group for one of yours, and the directory says who&apos;s in it. Left empty, it stays yours to fill.
                  </p>
                  {Object.entries(o.groups).map(([id, group]) => (
                    <label key={id}>
                      {group.name}
                      <input name={`group-${id}`} defaultValue={s.groups[id] ?? ""} maxLength={200} autoComplete="off" />
                    </label>
                  ))}
                  <CodeField id="groups-code" />
                  <div>
                    <SubmitButton className="primary">Save the groups</SubmitButton>
                  </div>
                </ActionForm>
              </details>
            ) : null}
          </>
        ) : null}
      </section>
    </>
  );
}
