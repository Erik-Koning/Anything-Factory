import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { param, type SearchParams } from "../../../../components/ui.tsx";
import { REASON_WORDS } from "../../../../../lib/attribution.ts";
import { type SpendBreakdown, spendBreakdown } from "../../../../../lib/tasks/spend.ts";
import { can } from "../../../../server/access.ts";
import { usageOf } from "../../../../server/factory.ts";
import { dollars } from "../../../../server/views.ts";
import { readAhead, tasksOf, teamFor } from "../team.ts";

export const metadata: Metadata = { title: "Where it went" };

// The periods it's read over, by the link's word.
const PERIODS = [
  { key: "7", days: 7, label: "Last 7 days" },
  { key: "30", days: 30, label: "Last 30 days" },
  { key: "all", days: null, label: "All of it" },
] as const;
// How many of each list show before the rest is asked for.
const TASKS = 15;
const PARTS = 6;

// A role's name as a person reads it: "security-reviewer" is the Security reviewer.
const roleName = (role: string): string =>
  role
    .replace(/-/g, " ")
    .replace(/^ux\b/, "UX")
    .replace(/^./, (c) => c.toUpperCase());
const share = (cost: number, total: number) => (total ? Math.round((cost / total) * 100) : 0);
const members = (n: number | null) => (n === null ? null : `${n.toLocaleString("en-US")} ${n === 1 ? "member" : "members"}`);

// Where a team's dollars went (lib/tasks/spend.ts spendBreakdown), for its admins: every dollar is a member's (by role),
// and a task's or, when it had none, a reason's (lib/attribution.ts). By member first, each folded to what it was for;
// then the costliest tasks with who spent on each; then what had no task, by reason; and the tasks the watchdog
// stopped for spending without moving forward (lib/loops.ts).
export default async function SpendPage({ params, searchParams }: { params: Promise<{ team: string }>; searchParams: SearchParams }) {
  const { team: name } = await params;
  readAhead(name);
  const { viewer, team } = await teamFor(name);
  if (!can(viewer, "team:control", team.name)) notFound();
  const asked = await searchParams;
  const period = PERIODS.find((p) => p.key === param(asked["days"])) ?? PERIODS[1];
  const everyTask = param(asked["tasks"]) === "all";
  const from = period.days === null ? null : new Date(Date.now() - (period.days - 1) * 86_400_000).toISOString().slice(0, 10);
  const [usage, tasks] = await Promise.all([usageOf(team.name, from ?? "0000-00-00"), tasksOf(team.name)]);
  const b = spendBreakdown(usage, { from });
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const base = `/t/${team.name}`;
  const href = (days: string, more = false) => `${base}/spend?days=${days}${more ? "&tasks=all" : ""}`;
  const onTasks = b.tasks.reduce((sum, t) => sum + t.cost, 0);
  const noTask = b.reasons.reduce((sum, r) => sum + r.cost, 0);
  // Stopped in the period: the watchdog's own move, which says so.
  const stopped = tasks
    .map((t) => ({ t, stop: t.history.findLast((e) => e.by === "watchdog" && /^\w+ → question: stopped/.test(e.what)) }))
    .filter(({ stop }) => stop && (!from || stop.at.slice(0, 10) >= from));
  return (
    <>
      <p className="lede small">
        Every dollar the team&apos;s tokens would cost on the Claude API, by the member that spent it and what it was for: a task, or the reason when there
        was none. <Link href={`${base}#spend`}>The overview&apos;s Spend</Link> has the budget and each day.
      </p>
      <nav className="period" aria-label="Period">
        {PERIODS.map((p) => (
          <Link key={p.key} href={href(p.key)} aria-current={p.key === period.key ? "page" : undefined}>
            {p.label}
          </Link>
        ))}
      </nav>
      {!b.total ? (
        <section className="panel empty">
          <p>Nothing counted {period.days ? "in this period" : "yet"}: the team&apos;s Mac counts what it uses every five minutes.</p>
        </section>
      ) : (
        <>
          <section className="panel" aria-labelledby="spend-total">
            <h2 id="spend-total">
              {dollars(b.total)} {period.days ? `in the last ${period.days} days` : `since ${b.from}`}
            </h2>
            <p className="small muted">
              On tasks {dollars(onTasks)} ({share(onTasks, b.total)}%) · With no task {dollars(noTask)} ({share(noTask, b.total)}%)
              {b.unattributed.cost
                ? ` · Counted before each dollar said what it was for ${dollars(b.unattributed.cost)} (${share(b.unattributed.cost, b.total)}%)`
                : ""}
              {b.unpriced ? ` · ${b.unpriced.toLocaleString("en-US")} requests on a model with no price, not in these figures` : ""}
            </p>
          </section>

          <section className="panel" aria-labelledby="by-member">
            <h2 id="by-member">By member</h2>
            <ol className="plain spend-roles">
              {b.roles.map((role) => (
                <li key={role.role}>
                  <details className="more">
                    <summary>
                      <span className="who">{roleName(role.role)}</span>
                      <span className="amount">{dollars(role.cost)}</span>
                      <span className="meter" aria-hidden="true">
                        <span style={{ width: `${share(role.cost, b.total)}%` }} />
                      </span>
                      <span className="small muted">
                        {share(role.cost, b.total)}%{members(role.members) ? ` · ${members(role.members)}` : ""}
                      </span>
                    </summary>
                    <RoleParts role={role} base={base} titles={titles} />
                  </details>
                </li>
              ))}
            </ol>
          </section>

          {b.tasks.length ? (
            <section className="panel" aria-labelledby="by-task">
              <h2 id="by-task">The costliest tasks</h2>
              <ol className="plain ranked small spend-tasks">
                {(everyTask ? b.tasks : b.tasks.slice(0, TASKS)).map((t) => (
                  <li key={t.id}>
                    <span>
                      <Link href={`${base}/tasks/${t.id}`}>{`#${t.id} ${titles.get(t.id) ?? ""}`}</Link>
                      <span className="muted by">{t.roles.map((r) => `${roleName(r.role)} ${dollars(r.cost)}`).join(" · ")}</span>
                    </span>
                    <span className="amount">{dollars(t.cost)}</span>
                  </li>
                ))}
              </ol>
              {!everyTask && b.tasks.length > TASKS ? (
                <p className="small">
                  <Link className="way" href={href(period.key, true)}>
                    All {b.tasks.length.toLocaleString("en-US")} tasks →
                  </Link>
                </p>
              ) : null}
            </section>
          ) : null}

          {b.reasons.length ? (
            <section className="panel" aria-labelledby="no-task">
              <h2 id="no-task">With no task</h2>
              <ol className="plain ranked small">
                {b.reasons.map((r) => (
                  <li key={r.reason}>
                    <span>
                      <b>{REASON_WORDS[r.reason].label}</b> <span className="muted">{REASON_WORDS[r.reason].means}</span>
                      <span className="muted by">{r.roles.map((x) => `${roleName(x.role)} ${dollars(x.cost)}`).join(" · ")}</span>
                    </span>
                    <span className="amount">{dollars(r.cost)}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </>
      )}

      {stopped.length ? (
        <section className="panel" aria-labelledby="stopped">
          <h2 id="stopped">Stopped for spending that went nowhere</h2>
          <ol className="plain ranked small">
            {stopped.map(({ t, stop }) => (
              <li key={t.id}>
                <span>
                  <Link href={`${base}/tasks/${t.id}`}>{`#${t.id} ${t.title}`}</Link>
                  <span className="muted by">{stop?.what.replace(/^\w+ → question: /, "")}</span>
                </span>
                <span className="amount">{stop?.at.slice(0, 10)}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </>
  );
}

// What one member spent on, most first: its tasks (the first few, then how many more and what they came to), and each
// reason it spent with no task.
function RoleParts({ role, base, titles }: { role: SpendBreakdown["roles"][number]; base: string; titles: Map<string, string> }) {
  const tasks = role.parts.filter((p) => p.task);
  const rest = tasks.slice(PARTS);
  const other = role.parts.filter((p) => !p.task);
  return (
    <ol className="plain ranked small">
      {tasks.slice(0, PARTS).map((p) => (
        <li key={p.task}>
          <Link href={`${base}/tasks/${p.task}`}>{`#${p.task} ${titles.get(p.task ?? "") ?? ""}`}</Link>
          <span className="amount">{dollars(p.cost)}</span>
        </li>
      ))}
      {rest.length ? (
        <li>
          <span className="muted">
            {rest.length.toLocaleString("en-US")} more {rest.length === 1 ? "task" : "tasks"}
          </span>
          <span className="amount">{dollars(rest.reduce((sum, p) => sum + p.cost, 0))}</span>
        </li>
      ) : null}
      {other.map((p) => (
        <li key={p.reason ?? "before"}>
          <span>{p.reason ? REASON_WORDS[p.reason].label : "Counted before each dollar said what it was for"}</span>
          <span className="amount">{dollars(p.cost)}</span>
        </li>
      ))}
    </ol>
  );
}
