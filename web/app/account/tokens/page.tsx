import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MAX_DAYS, SCOPES } from "../../../../lib/connect/tokens.ts";
import { ActionForm } from "../../../components/action-form.tsx";
import { SubmitButton } from "../../../components/submit-button.tsx";
import { CodeField } from "../../../components/team-controls.tsx";
import { Ago, Chip } from "../../../components/ui.tsx";
import { can } from "../../../server/access.ts";
import { tokensNotGranted, tokensOf } from "../../../server/api-tokens.ts";
import { notGranted } from "../../../server/db.ts";
import { allTeams } from "../../../server/factory.ts";
import { requireViewer } from "../../../server/viewer.ts";
import { revokeTokenAction } from "./actions.ts";
import { TokenForm } from "./token-form.tsx";

export const metadata: Metadata = { title: "API tokens" };

// An admin's tokens for the API (server/api-v1.ts): what each may do, on which teams and until when, when it was last
// used, and a new one.
export default async function TokensPage() {
  const viewer = await requireViewer();
  if (!can(viewer, "api:tokens")) notFound();
  const [tokens, teams] = await Promise.all([
    tokensOf(viewer.userId).catch((error: unknown) => {
      if (notGranted(error)) return null;
      throw error;
    }),
    allTeams(),
  ]);
  const now = Date.now();
  const head = (
    <>
      <p className="small">
        <Link className="way" href="/account">
          ← Account
        </Link>
      </p>
      <h1>API tokens</h1>
      <p className="lede">
        For a program of yours that reads your teams, asks them for things or answers them. What a token may do is described at{" "}
        <a href="/api/v1/openapi.json">/api/v1/openapi.json</a>.
      </p>
    </>
  );
  if (!tokens)
    return (
      <>
        {head}
        <p className="notice attention">{tokensNotGranted()}</p>
      </>
    );
  return (
    <>
      {head}
      <section className="panel" aria-labelledby="tokens">
        <h2 id="tokens">Yours</h2>
        {tokens.length ? (
          <ul className="plain rows">
            {tokens.map((t) => (
              <li key={t.id} className="head">
                <span className="title">{t.name}</span>
                <span className="muted small">
                  {t.scopes.join(", ")} on {t.teams.join(", ")} ·{" "}
                  {t.usedAt ? (
                    <>
                      last used <Ago at={t.usedAt} />
                      {t.usedFrom ? (
                        <>
                          {" "}
                          from <span className="ip">{t.usedFrom}</span>
                        </>
                      ) : null}
                    </>
                  ) : (
                    "never used"
                  )}
                </span>
                {Date.parse(t.expiresAt) > now ? <Chip>{`until ${t.expiresAt.slice(0, 10)}`}</Chip> : <Chip tone="warn">expired</Chip>}
                <ActionForm action={revokeTokenAction}>
                  <input type="hidden" name="id" value={t.id} />
                  <SubmitButton className="danger">{`Revoke ${t.name}`}</SubmitButton>
                </ActionForm>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">None yet.</p>
        )}
      </section>
      <section className="panel" aria-labelledby="new-token">
        <h2 id="new-token">Make one</h2>
        <p className="hint">Nothing that asks for your authenticator on this site can be done with a token.</p>
        <TokenForm
          scopes={Object.entries(SCOPES).map(([scope, says]) => ({ scope, says: `${says[0]?.toUpperCase()}${says.slice(1)}` }))}
          teams={teams.map((t) => ({ name: t.name, title: t.title }))}
          days={[7, 30, MAX_DAYS]}
        >
          <CodeField id="token-code" />
        </TokenForm>
      </section>
    </>
  );
}
