// What the organisation's teams spend, by group (a department and its teams) and by team, and what each group's teams
// may spend together: at that limit the watchdog pauses them (lib/budget.ts).
import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "../../../../components/action-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { canIn, seesRules } from "../../../../server/access.ts";
import { type Rolled, rollUp } from "../../../../server/group-spend.ts";
import { allTeams, usageOfTeams } from "../../../../server/factory.ts";
import { dollars, unheld, unheldWords } from "../../../../server/views.ts";
import { CodeField } from "../../code-field.tsx";
import { organisationFor } from "../organisation.ts";
import { groupBudgetAction } from "./actions.ts";

export const metadata: Metadata = { title: "Spend" };

const DAYS = 30;

// A figure, against its limit when there is one.
function Figure({ label, spent, limit }: { label: string; spent: number; limit?: number | null }) {
  const share = limit ? spent / limit : 0;
  const state = share >= 1 ? "over" : share >= 0.8 ? "near" : "ok";
  return (
    <li>
      <span className="small muted">{label}</span>
      <b>{dollars(spent)}</b>
      {limit ? (
        <>
          <span className={`meter ${state}`} aria-hidden="true">
            <span style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} />
          </span>
          <span className="small muted">
            of {dollars(limit)}
            {state === "over" ? " · over the budget" : state === "near" ? " · near the budget" : ""}
          </span>
        </>
      ) : null}
    </li>
  );
}
const Figures = ({ spent, daily, weekly }: { spent: Rolled; daily?: number | null; weekly?: number | null }) => (
  <ul className="counts tiles">
    <Figure label="Today" spent={spent.today} limit={daily ?? null} />
    <Figure label="This week" spent={spent.week} limit={weekly ?? null} />
    <Figure label={`Last ${DAYS} days`} spent={spent.days} />
  </ul>
);

export default async function OrganisationSpendPage({ params }: { params: Promise<{ org: string }> }) {
  const { viewer, organisation: o } = await organisationFor((await params).org, "organisation:spend");
  const from = new Date(Date.now() - (DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
  const [teams, usage] = await Promise.all([allTeams({ retired: true }), usageOfTeams(o.teams, from)]);
  const theirs = teams.filter((t) => o.teams.includes(t.name));
  const spent = rollUp(o, theirs, usage, DAYS);
  const titles = new Map(theirs.map((t) => [t.name, t.title]));
  const manages = canIn(viewer, "organisation:manage", o.id);
  const teamRow = (team: string) => (
    <li key={team}>
      {seesRules(viewer, team) ? <Link href={`/t/${team}/spend`}>{titles.get(team) ?? team}</Link> : <span>{titles.get(team) ?? team}</span>}
      <span className="amount">{dollars(spent.teams[team]?.days ?? 0)}</span>
    </li>
  );
  const most = (list: readonly string[]): string[] => [...list].sort((a, b) => (spent.teams[b]?.days ?? 0) - (spent.teams[a]?.days ?? 0));
  const groups = Object.entries(o.groups).filter(([, g]) => g.teams.length);
  const alone = o.teams.filter((team) => !groups.some(([, g]) => g.teams.includes(team)));
  return (
    <>
      <section className="panel" aria-labelledby="all">
        <h2 id="all">All its teams</h2>
        <Figures spent={spent.all} />
        <p className="small muted">What the tokens would cost on the Claude API. Each team&apos;s Mac counts what it uses every five minutes.</p>
      </section>
      {groups.map(([id, group]) => {
        const old = group.budget ? unheld(theirs, group.teams) : [];
        return (
          <section className="panel" key={id} aria-labelledby={`g-${id}`}>
            <h2 id={`g-${id}`}>{group.name}</h2>
            <Figures spent={spent.groups[id] ?? { today: 0, week: 0, days: 0 }} daily={group.budget?.daily} weekly={group.budget?.weekly} />
            {old.length ? <p className="small muted">{unheldWords(old, "this budget")}</p> : null}
            <ol className="plain ranked small">{most(group.teams).map(teamRow)}</ol>
            {manages ? (
              <details className="more">
                <summary>{group.budget ? "Change its budget" : "Set a budget"}</summary>
                <ActionForm action={groupBudgetAction} className="stack">
                  <input type="hidden" name="org" value={o.id} />
                  <input type="hidden" name="group" value={id} />
                  <div className="inline">
                    <label>
                      Dollars a day
                      <input name="daily" inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" maxLength={9} defaultValue={group.budget?.daily ?? ""} />
                    </label>
                    <label>
                      Dollars a week
                      <input name="weekly" inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" maxLength={9} defaultValue={group.budget?.weekly ?? ""} />
                    </label>
                  </div>
                  <label className="check">
                    <input type="checkbox" name="autoResume" value="yes" defaultChecked={group.budget?.autoResume ?? true} />
                    Start its teams again when the next day or week begins
                  </label>
                  <p className="hint">
                    What its teams may spend together. At a limit each finishes what&apos;s under way and pauses; a tenth past it, each pauses at once.
                    Resuming one doesn&apos;t get past it: raise the budget. Both empty for none.
                  </p>
                  <CodeField id={`budget-${id}`} />
                  <SubmitButton label={`Save ${group.name}'s budget`}>Save the budget</SubmitButton>
                </ActionForm>
              </details>
            ) : null}
          </section>
        );
      })}
      {alone.length ? (
        <section className="panel" aria-labelledby="alone">
          <h2 id="alone">{groups.length ? "In no group" : "Its teams"}</h2>
          <ol className="plain ranked small">{most(alone).map(teamRow)}</ol>
          <p className="small muted">
            {groups.length ? "" : "Put teams in a group to see what a department spends, and to give it a budget. "}Each figure is the last {DAYS} days.
          </p>
        </section>
      ) : null}
    </>
  );
}
