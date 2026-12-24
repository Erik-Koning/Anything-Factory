import type { Metadata } from "next";
import { Refresh } from "../../components/refresh.tsx";
import { Ago, Chip } from "../../components/ui.tsx";
import { visibleMachines, visibleTeams } from "../../server/access.ts";
import { allTeams } from "../../server/factory.ts";
import { linkedMachines } from "../../server/machines.ts";
import { type State, statusOf } from "../../server/status.ts";
import { requireViewer } from "../../server/viewer.ts";

export const metadata: Metadata = { title: "Status" };

const TONE: Record<State, string> = { ok: "ok", degraded: "caution", down: "warn" };
const SAYS: Record<State, string> = {
  ok: "Everything you follow works as it should.",
  degraded: "Something isn't as it should be.",
  down: "Your teams aren't being run.",
};

// What works and what doesn't (server/status.ts), of the teams and machines the person sees, the worst first. A page that
// loaded read the database, so that part of it answers.
export default async function StatusPage() {
  const [viewer, teams, linked] = await Promise.all([requireViewer(), allTeams(), linkedMachines()]);
  const seen = new Set(
    visibleTeams(
      viewer,
      teams.map((team) => team.name)
    )
  );
  const status = statusOf({ database: true, teams: teams.filter((team) => seen.has(team.name)), machines: visibleMachines(viewer, linked) });
  const titles = new Map(teams.map((team) => [team.name, team.title]));
  const order: State[] = ["down", "degraded", "ok"];
  const parts = [...status.parts].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  return (
    <>
      <h1>Status</h1>
      <p className="lede">
        {SAYS[status.status]} It&apos;s read from each machine&apos;s last report. A program reads the same at <code>/api/v1/status</code>, with a token of
        yours.
      </p>
      <Refresh every={60} />
      <ul className="cards">
        {parts.map((part, i) => (
          <li key={`${part.kind}:${part.name}:${i}`}>
            <div className="head">
              <h2 className="title">{part.kind === "team" ? (titles.get(part.name) ?? part.name) : part.name}</h2>
              <Chip tone={TONE[part.state]}>{part.state}</Chip>
            </div>
            <p className="small">
              {part.says}
              {part.since ? (
                <>
                  {" "}
                  Since <Ago at={part.since} />.
                </>
              ) : null}
            </p>
          </li>
        ))}
      </ul>
    </>
  );
}
