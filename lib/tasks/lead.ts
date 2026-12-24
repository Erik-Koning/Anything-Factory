// Which machine leads a team that names machines to stand by (team.json tasks.standby): one lease per team in the
// shared store, with a number that goes up each time the lead changes hands. A lead that was away (its Mac asleep, a
// process stopped half way) comes back with an old number, and what would change the team's work looks at the lease in
// the store at the moment it acts, never at what it knew when it began (lib/lead.ts).
//
// Machines' clocks don't agree, so nothing compares one's time with another's: the lead changes `beat` each minute, and
// a machine standing by measures, on its own clock, how long it has seen the same beat.
export interface Lease {
  // The fencing number: 1 for the team's first lead, one more for each that takes over.
  number: number;
  machine: string;
  beat: number;
  // When the beat last changed, by the lead's clock: for people to read.
  at: string;
  since: string;
  // The team's own lead starting, the operator's command, or on its own once the lead before had stopped.
  by: "start" | "command" | "lapsed";
  from: string | null;
  // The operator took the team off its lead: nobody takes over on their own.
  released?: boolean;
  // What the machine that holds it waits for before it leads, while it can't finish taking over: nobody leads then.
  waits?: string;
  // Let go: the team names nobody to stand by any more, so tasks.lead leads as it did before there was a lease. It stays
  // for its number, which the next one goes on from.
  ended?: boolean;
  // The turns of the team's schedules that were taken last (lib/dispatcher.ts): the next lead takes none again.
  turns?: Turn[];
}
export interface Turn {
  key: string;
  at: string;
  machine: string;
}

export interface LeadStore {
  read(): Promise<Lease | null>;
  // Writes `next` only if the lease is still exactly `was` (null: none yet). False when someone was first.
  swap(next: Lease, was: Lease | null): Promise<boolean>;
}
