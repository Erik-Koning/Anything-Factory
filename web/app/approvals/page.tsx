// What waits for a second person's yes, on the teams whose organisation asks for two (server/approvals.ts): each with
// what was asked, by whom and until when, for someone else who holds the right to agree to or refuse; and what became of
// those of the last 30 days, for whoever asked and whoever could have answered.
import Link from "next/link";
import { ActionForm } from "../../components/action-form.tsx";
import { SubmitButton } from "../../components/submit-button.tsx";
import { Ago, Chip } from "../../components/ui.tsx";
import { askers, asksFor, type AskSettled, settledFor } from "../../server/approvals.ts";
import { requireViewer } from "../../server/viewer.ts";
import { CodeField } from "../organisation/code-field.tsx";
import { agreeAction, dropAction } from "./actions.ts";

export const metadata = { title: "Approvals" };

// How long an ask still waits, in words.
function left(until: Date): string {
  const minutes = Math.max(1, Math.round((until.getTime() - Date.now()) / 60_000));
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const ENDED: Record<AskSettled["state"], { word: string; tone: string }> = {
  given: { word: "agreed to", tone: "ok" },
  refused: { word: "refused", tone: "warn" },
  withdrawn: { word: "taken back", tone: "" },
  expired: { word: "ran out", tone: "warn" },
};

export default async function ApprovalsPage() {
  const viewer = await requireViewer();
  const [asks, settled] = await Promise.all([asksFor(viewer), settledFor(viewer)]);
  const names = await askers([...asks, ...settled]);
  const whoOf = (id: string | null): string => (id === viewer.userId ? "you" : ((id && names.get(id)) ?? "someone"));
  return (
    <>
      <h1>Approvals</h1>
      <p className="lede">{asks.length ? "Asked by one person, and done once a second agrees." : "Nothing waits for a second person's yes."}</p>
      {asks.map((ask) => {
        const own = ask.by === viewer.userId;
        return (
          <section key={ask.id} className="panel" aria-labelledby={`ask-${ask.id}`}>
            <h2 id={`ask-${ask.id}`} className="title">
              {capital(ask.says)}
            </h2>
            <p className="small muted">
              <Link href={`/t/${ask.team}`}>{ask.team}</Link> · asked by {whoOf(ask.by)}, <Ago at={ask.at.toISOString()} /> · waits another{" "}
              {left(ask.expiresAt)}
            </p>
            {ask.detail ? <p className="text">{ask.detail}</p> : null}
            {ask.task ? (
              <p className="small">
                <Link href={`/t/${ask.team}/tasks/${ask.task}`}>Read #{ask.task} as it stands</Link>
              </p>
            ) : null}
            {own ? (
              <p className="small">It waits for someone else who may.</p>
            ) : (
              <ActionForm action={agreeAction} className="inline">
                <input type="hidden" name="id" value={ask.id} />
                <CodeField id={`code-${ask.id}`} />
                <div>
                  <SubmitButton className="primary" label={`Agree: ${ask.says}`}>
                    Agree
                  </SubmitButton>
                </div>
              </ActionForm>
            )}
            <ActionForm action={dropAction}>
              <input type="hidden" name="id" value={ask.id} />
              <SubmitButton className="quiet danger s" label={`${own ? "Take back" : "Refuse"}: ${ask.says}`}>
                {own ? "Take it back" : "Refuse it"}
              </SubmitButton>
            </ActionForm>
          </section>
        );
      })}
      {settled.length ? (
        <section className="panel" aria-labelledby="settled">
          <h2 id="settled">Settled in the last 30 days</h2>
          <ul className="plain rows">
            {settled.map((ask) => (
              <li key={ask.id}>
                <div className="head">
                  <span className="title">{capital(ask.says)}</span>
                  <Chip tone={ENDED[ask.state].tone}>{ENDED[ask.state].word}</Chip>
                </div>
                <p className="small muted">
                  <Link href={`/t/${ask.team}`}>{ask.team}</Link> · asked by {whoOf(ask.by)}, <Ago at={ask.at.toISOString()} /> ·{" "}
                  {ask.state === "expired" ? (
                    "nobody else agreed in time, so it wasn't done"
                  ) : (
                    <>
                      {ENDED[ask.state].word} by {whoOf(ask.second)}, <Ago at={(ask.settledAt ?? ask.at).toISOString()} />
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
