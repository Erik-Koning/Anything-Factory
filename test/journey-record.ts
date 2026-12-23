// A journey's record with nothing missing, and a team whose journeys are whole, for the tests of both.
import assert from "node:assert/strict";
import { baseTeam } from "./helpers.ts";
import type { RawTeam } from "../lib/config.ts";
import { type JourneyRecord, type JourneyWhole, newWhole, recordFrom } from "../lib/tasks/journey.ts";

export const cell = (sees: string) => ({ sees, next: "Go back to the list and choose something else", told: "The page says so, and a message follows" });
// A record with nothing missing: somebody gives, somebody else is told.
export const RECORD = {
  goal: "Somebody gives one thing, and the person who gets it knows it's coming",
  people: [
    { id: "donor", who: "somebody giving for the first time", wants: "to give one thing", knows: "the address, and a card", opens: "/", device: "phone" },
    { id: "receiver", who: "the person it's for", wants: "to know it's coming", knows: "their own page", opens: "/mine", walks: false },
  ],
  states: [
    {
      id: "choosing",
      kind: "start",
      what: "nothing is chosen yet",
      cells: { donor: cell("The list of what's needed"), receiver: "not involved: nothing has been given yet" },
    },
    {
      id: "given",
      kind: "end",
      what: "the gift is ordered",
      cells: { donor: cell("Thank you, with the order's number"), receiver: cell("What's coming, and from whom") },
    },
    {
      id: "refused",
      kind: "stop",
      what: "the card is refused",
      cells: { donor: cell("That the card was refused and nothing was charged"), receiver: "not involved: nothing was promised" },
    },
    {
      id: "paydown",
      kind: "failure",
      what: "payments don't answer",
      cells: { donor: cell("That paying isn't working now, and to try later"), receiver: "not involved: nothing was promised" },
      noSpec: "the stand-in can't be stopped yet",
    },
  ],
  needs: { services: [{ name: "payments", down: "paydown" }], settings: [{ name: "GIFT_EMAIL", without: "nobody is told a gift was made" }] },
  measure: { what: "gifts finished out of gifts begun", where: "the admin page's first number" },
  varies: [
    { id: "how-many", what: "how many are given", values: ["one", "five of the same"] },
    { id: "again", what: "which time it is", values: ["the first", "straight after the card was refused"] },
  ],
  leaves: ["giving money without choosing a thing"],
};
export const read = (change: (r: typeof RECORD) => void = () => {}): JourneyRecord => {
  const raw = structuredClone(RECORD);
  change(raw);
  const got = recordFrom(raw);
  assert.ok(!("problems" in got), JSON.stringify(got));
  return got;
};

export const SEATS = ["walker", "tester", "architect"];
export const ready = (change: Partial<JourneyWhole> = {}): JourneyWhole => ({
  ...newWhole(SEATS),
  record: read(),
  reads: ["tester", "architect"].map((role) => ({ role, edition: 1, at: "2026-12-01T00:00:00.000Z", checked: "every state", gaps: [] })),
  ...change,
});

export const wholeRaw = (extra: RawTeam = {}): RawTeam =>
  baseTeam({
    board: "tasks",
    mode: "cycles",
    roles: { planner: {}, builder: {}, reviewer: {}, approver: {}, innovator: {}, tester: { write: ["^e2e/"] }, walker: {}, architect: {} },
    journeys: { whole: true },
    ...extra,
  });
