// The rules a team's organisation holds it to, on its settings page: each with its reason, and whether the team's own
// file asked for something looser, as its Mac last said (lib/tasks/teams.ts held).
import { lockWords } from "../../lib/layers.ts";
import type { TeamDoc } from "../../lib/tasks/teams.ts";
import type { Organisation } from "../server/organisations.ts";
import { beforeOrganisations, dollars } from "../server/views.ts";

const plain = (value: unknown): string => (Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : JSON.stringify(value));

export function LockedRules({ team, organisation }: { team: TeamDoc; organisation: Organisation | null }) {
  const locks = Object.entries(organisation?.locks ?? {});
  // What its departments' teams may spend together (lib/budget.ts groupCaps).
  const budgets = Object.entries(organisation?.groups ?? {}).filter(([, g]) => g.budget && g.teams.includes(team.name));
  if (!organisation || !(locks.length || budgets.length)) return null;
  const held = team.status?.held;
  const old = beforeOrganisations(team);
  return (
    <section className="panel" id="rules" aria-labelledby="rules-h">
      <h2 id="rules-h">Rules from {organisation.name}</h2>
      <p className="small muted">Locked for all its teams: this one may be stricter, never looser. An admin of {organisation.name} changes them.</p>
      {old ? (
        <p className="notice attention small">It isn&apos;t held to them yet: its Mac runs a factory version from before this. Upgrade the team first.</p>
      ) : null}
      <ul className="plain rows small">
        {locks.map(([setting, lock]) => {
          const { title, says } = lockWords(setting, lock.value);
          // The hand-off map and the budget are held where they're used; the rest is the file's, which the Mac reports.
          const read = held !== undefined && Object.hasOwn(held, setting);
          const own = read ? held[setting] : null;
          return (
            <li key={setting}>
              <strong>{title}</strong>: {says}. <span className="muted">Why: {lock.why}</span>
              {own !== null && own !== undefined ? (
                <span className="muted"> The team&apos;s own file asks for {plain(own)}, which isn&apos;t used.</span>
              ) : null}
              {read || old ? null : <span className="muted"> The team&apos;s Mac hasn&apos;t read this yet.</span>}
            </li>
          );
        })}
        {budgets.map(([id, { name, budget }]) => (
          <li key={id}>
            <strong>What {name}&apos;s teams spend together</strong>:{" "}
            {[budget?.daily ? `${dollars(budget.daily)} a day` : null, budget?.weekly ? `${dollars(budget.weekly)} a week` : null]
              .filter(Boolean)
              .join(" and ")}
            , then each of them pauses{old ? ", once this one's factory version reads it" : ""}.
          </li>
        ))}
      </ul>
    </section>
  );
}
