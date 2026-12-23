// A journey's record and its panel (lib/tasks/journey.ts), as the task page shows them: people across, states down, what
// each sees, can do next and is told; then who has read it and where each seat stands. Pure, so it's tested without a page.
import {
  isWhole,
  type JourneyCell,
  notReady,
  openGaps,
  PANEL,
  panelStands,
  readersOf,
  recordGaps,
  seatPerson,
  seatRole,
  type SeatState,
  unread,
} from "../../lib/tasks/journey.ts";
import type { Task } from "../../lib/tasks/model.ts";

export interface JourneyView {
  // Where it stands, in a sentence.
  stands: string;
  goal: string;
  people: { id: string; who: string; walks: boolean }[];
  states: {
    id: string;
    kind: string;
    what: string;
    noTest: string | null;
    cells: { who: string; said: { label: string; text: string }[]; none: string | null }[];
  }[];
  missing: string[];
  readers: { role: string; read: boolean }[];
  gaps: { id: string; role: string; text: string; state: string; why: string | null }[];
  panel: { seat: string; asks: string; state: SeatState; words: string; why: string; did: string | null; at: string | null }[];
  varies: { what: string; values: string[] }[];
  measure: string;
  leaves: string[];
}

const STATE_WORDS: Record<SeatState, string> = { due: "to sit", issues: "holds it", again: "looks again", passed: "passed" };
const cellOf = (cell: JourneyCell | undefined): { said: { label: string; text: string }[]; none: string | null } => {
  // Empty isn't "not involved": nobody has said either way, and the journey isn't ready until somebody does.
  if (!cell) return { said: [], none: null };
  if ("none" in cell) return { said: [], none: cell.none };
  return {
    said: [
      { label: "sees", text: cell.sees },
      { label: "next", text: cell.next },
      { label: "told", text: cell.told },
    ].filter((part) => part.text),
    none: null,
  };
};
const seatWords = (seat: string): string => {
  const person = seatPerson(seat);
  return `${seatRole(seat).replace(/-/g, " ")}${person ? `, as ${person}` : ""}`;
};

// Null for a journey without the mark: one from before records, or on a team that keeps none.
export function journeyView(task: Task, all: Task[]): JourneyView | null {
  if (!isWhole(task)) return null;
  const whole = task.journey;
  const record = whole.record;
  const early = notReady(whole);
  const stands = panelStands(task, all);
  const passed = stands.filter((s) => s.state === "passed").length;
  return {
    stands: early
      ? `Not ready to build: ${early}.`
      : passed === stands.length
        ? "Whole: everyone on its panel has used it and passed it."
        : `Ready to build, and done once its panel has used it: ${passed} of ${stands.length} have passed it.`,
    goal: record?.goal ?? "",
    people: (record?.people ?? []).map(({ id, who, walks }) => ({ id, who, walks })),
    states: (record?.states ?? []).map((s) => ({
      id: s.id,
      kind: s.kind,
      what: s.what,
      noTest: s.noSpec ?? null,
      cells: (record?.people ?? []).map((p) => ({ who: p.id, ...cellOf(s.cells[p.id]) })),
    })),
    missing: record ? recordGaps(record) : [],
    readers: readersOf(whole.seats).map((role) => ({ role: role.replace(/-/g, " "), read: !unread(whole).includes(role) })),
    gaps: [...openGaps(whole), ...whole.gaps.filter((g) => g.state !== "open")].map((g) => ({
      id: g.id,
      role: g.role.replace(/-/g, " "),
      text: g.text,
      state: g.state,
      why: g.why ?? null,
    })),
    panel: stands.map((s) => ({
      seat: seatWords(s.seat),
      asks: PANEL[seatRole(s.seat)]?.asks ?? "",
      state: s.state,
      words: STATE_WORDS[s.state],
      why: s.why,
      did: s.last?.did ?? null,
      at: s.last?.at ?? null,
    })),
    measure: record?.measure.what ? `${record.measure.what}${record.measure.where ? `, read at ${record.measure.where}` : ""}` : "",
    varies: (record?.varies ?? []).map(({ what, values }) => ({ what, values })),
    leaves: record?.leaves ?? [],
  };
}
