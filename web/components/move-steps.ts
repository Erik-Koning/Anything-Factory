// What moves a team whose tasks are in files on its Mac to the database this site reads, in order: the factory copies
// the tasks only while the team's paused, and leaves team.json to its operator (lib/commands/task.ts migrateTasks).
// Pure: the Teams page and the unit tests read it.
export interface MoveStep {
  says: string;
  command: string;
}

export const moveSteps = (team: { name: string; home: string }, machine: string): MoveStep[] => [
  { says: `In a terminal on ${machine}, connect it to the task database. Skip this if you've done it.`, command: "a6g connect mongo" },
  { says: "Pause the team, so nothing changes its tasks while they move.", command: `a6g pause ${team.name}` },
  {
    says: `In the team's checkout (${team.home}), as the steps after this one, copy its tasks. Every one keeps its number.`,
    command: "a6g task migrate --to mongo",
  },
  {
    says: `Under "tasks" in .a6g/team.json there, set "store": "mongo" beside what's in it already, and commit it.`,
    command: 'git commit -m "Tasks in MongoDB" .a6g/team.json',
  },
  { says: "Register it again, which publishes it here.", command: "a6g register" },
  { says: "Start it again.", command: `a6g resume ${team.name}` },
];
