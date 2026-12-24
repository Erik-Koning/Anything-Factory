// The rules an organisation locks: what's locked now and why, and a form for each kind of rule there is.
import type { ReactNode } from "react";
import { EXCEPTION_FACTS, LOCK_HANDOFFS, LOCK_POLICIES, LOCKABLE, lockable, lockWords, REVIEWED_ROLES } from "../../../../../lib/layers.ts";
import { ActionForm } from "../../../../components/action-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { allTeams } from "../../../../server/factory.ts";
import type { Organisation } from "../../../../server/organisations.ts";
import { unheld, unheldWords } from "../../../../server/views.ts";
import { CodeField } from "../../code-field.tsx";
import { organisationFor } from "../organisation.ts";
import { lockAction } from "./actions.ts";

export const metadata = { title: "Rules" };

const CHOSEN = Object.keys(LOCKABLE).filter((setting) => LOCKABLE[setting]?.choices);
const FACT_WORDS: Record<(typeof EXCEPTION_FACTS)[number], string> = {
  area: "Only for these areas",
  path: "Only for files under these folders",
  kind: "Only for these kinds of work",
  severity: "Only for these severities",
  risk: "Only for these risks, once reviewed",
};

export default async function RulesPage({ params }: { params: Promise<{ org: string }> }) {
  const { organisation: o } = await organisationFor((await params).org, "organisation:manage");
  const locked = Object.entries(o.locks);
  const old = unheld(await allTeams({ retired: true }), o.teams);
  return (
    <>
      <section className="panel" aria-labelledby="locked">
        <h2 id="locked">Locked</h2>
        <p className="small muted">
          A team of {o.name}&apos;s may be stricter than these, never looser: where its own rules ask for more, the lock holds. Each team&apos;s settings
          show them with your reason.
        </p>
        {old.length ? <p className="notice attention small">{unheldWords(old, "these")}</p> : null}
        {locked.length ? (
          locked.map(([setting, lock]) => {
            const { title, says } = lockWords(setting, lock.value);
            const id = setting.replaceAll(".", "-");
            return (
              <section key={setting} className="part" aria-labelledby={`lock-${id}`}>
                <h3 id={`lock-${id}`}>{title}</h3>
                <div className="part-body">
                  <p className="small">
                    {says.charAt(0).toUpperCase() + says.slice(1)}. <span className="muted">Why: {lock.why}</span>
                  </p>
                  <details className="more">
                    <summary aria-label={`Unlock: ${title}`}>Unlock it</summary>
                    <ActionForm action={lockAction} className="stack">
                      <input type="hidden" name="org" value={o.id} />
                      <input type="hidden" name="setting" value={setting} />
                      <CodeField id={`unlock-code-${id}`} />
                      <div>
                        <SubmitButton className="quiet danger" name="move" value="unlock" label={`Unlock: ${title}`}>
                          Unlock it
                        </SubmitButton>
                      </div>
                    </ActionForm>
                  </details>
                </div>
              </section>
            );
          })
        ) : (
          <p className="empty small">Nothing: each team has its own rules, as ever.</p>
        )}
      </section>

      <section className="panel" aria-labelledby="lock">
        <h2 id="lock">Lock a rule</h2>
        <p className="small muted">Locking one again replaces it.</p>
        <Rule o={o} id="commands" title="What no team&rsquo;s agents may do">
          <label>
            Never
            <select name="pick" required defaultValue="">
              <option value="" disabled>
                Choose one
              </option>
              {Object.entries(LOCK_POLICIES).map(([id, title]) => (
                <option key={id} value={`policies.${id}=deny`}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        </Rule>
        <Rule o={o} id="approvals" title="Approvals and checks">
          <label>
            Rule
            <select name="pick" required defaultValue="">
              <option value="" disabled>
                Choose one
              </option>
              {CHOSEN.map((setting) => (
                <optgroup key={setting} label={LOCKABLE[setting]?.title}>
                  {lockable(setting)?.choices?.map((c) => (
                    <option key={String(c.value)} value={`${setting}=${String(c.value)}`}>
                      {c.says.charAt(0).toUpperCase() + c.says.slice(1)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        </Rule>
        <Rule o={o} id="reviews" title={LOCKABLE["review.required"]?.title ?? ""} setting="review.required">
          <fieldset className="choices">
            <legend>A reviewer passes the work of</legend>
            {REVIEWED_ROLES.map((role) => (
              <label key={role} className="check">
                <input type="checkbox" name="value" value={role} defaultChecked={role === "builder"} />
                {role}s
              </label>
            ))}
          </fieldset>
        </Rule>
        <Rule o={o} id="handoffs" title="Hand-offs code may take" setting="handoffs">
          <p className="hint">Kept from code, the planner does it instead. The planner does all of these unless a team's map gives them to code.</p>
          <label>
            Hand-off
            <select name="handoff" required>
              {Object.entries(LOCK_HANDOFFS).map(([id, title]) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Never code&apos;s
            <select name="fact" defaultValue="">
              <option value="">For any work</option>
              {EXCEPTION_FACTS.map((fact) => (
                <option key={fact} value={fact}>
                  {FACT_WORDS[fact]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Which, with commas between
            <input name="value" placeholder="payments, refunds" autoComplete="off" maxLength={1000} />
          </label>
        </Rule>
        <Rule o={o} id="models" title="Models" setting="models">
          <label>
            Only these, with commas between; a role on another runs on the first
            <input name="value" required placeholder="opus, sonnet" autoComplete="off" maxLength={1000} />
          </label>
        </Rule>
        <Rule o={o} id="hosts" title={LOCKABLE["hosts"]?.title ?? ""} setting="hosts">
          <label>
            Only these, with commas between; a team still lists the ones it uses
            <input name="value" required placeholder="api.example.com, *.example.org" autoComplete="off" maxLength={4000} />
          </label>
        </Rule>
        <Rule o={o} id="spend" title="What each team may spend">
          <p className="hint">
            In what its tokens would cost on the Claude API. At the limit a team pauses, and starts again when the day or week is over.
          </p>
          <label>
            Over
            <select name="setting">
              <option value="budget.daily">a day</option>
              <option value="budget.weekly">a week</option>
            </select>
          </label>
          <label>
            Dollars
            <input name="value" required inputMode="decimal" autoComplete="off" maxLength={12} />
          </label>
        </Rule>
      </section>
    </>
  );
}

function Rule({ o, id, title, setting, children }: { o: Organisation; id: string; title: string; setting?: string; children: ReactNode }) {
  return (
    <details className="more">
      <summary>{title}</summary>
      <ActionForm action={lockAction} className="stack">
        <input type="hidden" name="org" value={o.id} />
        {setting ? <input type="hidden" name="setting" value={setting} /> : null}
        {children}
        <label>
          Why, for its teams to read
          <input name="why" required maxLength={300} autoComplete="off" />
        </label>
        <CodeField id={`rule-code-${id}`} />
        <div>
          <SubmitButton className="primary">Lock it</SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}
