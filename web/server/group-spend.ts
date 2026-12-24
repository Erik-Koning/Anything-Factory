// What an organisation's teams spent, rolled up by team, by group and in all (its Spend page). A team in two groups
// counts in both, and once in all.
import type { Organisation } from "../../lib/tasks/organisation.ts";
import { dayOf, round, type UsageDay, weekOf } from "../../lib/tasks/spend.ts";
import type { TeamDoc } from "../../lib/tasks/teams.ts";

export interface Rolled {
  today: number;
  week: number;
  // The last so many days, today included.
  days: number;
}

export function rollUp(
  o: Pick<Organisation, "teams" | "groups">,
  docs: readonly Pick<TeamDoc, "name" | "status">[],
  usage: readonly UsageDay[],
  days: number,
  now = new Date()
): { all: Rolled; teams: Record<string, Rolled>; groups: Record<string, Rolled> } {
  // Today on the clock that counted a team's use: its lead's, while it says; the site's for one that's gone quiet.
  const todayOf = new Map(
    docs.map(({ name, status }) => [name, status?.spend && now.getTime() - Date.parse(status.spend.at) < 3_600_000 ? status.spend.day : dayOf(now)])
  );
  const teams: Record<string, Rolled> = Object.fromEntries(o.teams.map((team) => [team, { today: 0, week: 0, days: 0 }]));
  for (const day of usage) {
    const team = teams[day.team];
    if (!team) continue;
    const today = todayOf.get(day.team) ?? dayOf(now);
    const noon = new Date(`${today}T12:00:00`);
    const cost = day.rows.reduce((sum, row) => sum + row.cost, 0);
    if (day.day === today) team.today += cost;
    if (day.day >= weekOf(noon)) team.week += cost;
    if (day.day > dayOf(new Date(noon.getTime() - days * 86_400_000))) team.days += cost;
  }
  const sum = (names: readonly string[]): Rolled => {
    const list = names.flatMap((name) => teams[name] ?? []);
    const add = (key: keyof Rolled): number => round(list.reduce((total, one) => total + one[key], 0));
    return { today: add("today"), week: add("week"), days: add("days") };
  };
  return {
    all: sum(o.teams),
    teams: Object.fromEntries(o.teams.map((team) => [team, sum([team])])),
    groups: Object.fromEntries(Object.entries(o.groups).map(([id, group]) => [id, sum(group.teams)])),
  };
}
