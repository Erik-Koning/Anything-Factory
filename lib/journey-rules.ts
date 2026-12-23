// What each role is told of whole journeys (team.json journeys.whole), compiled into its rules only on a team that has
// them (lib/prompts.ts), so no other team's members carry it. The rules themselves are code (lib/tasks/journey.ts);
// this is the judgment they need.
import type { Team } from "./config.ts";
import { PANEL, readersOf, seatsOf, WALKER } from "./tasks/journey.ts";

const WHAT =
  "On this team a journey is something somebody gets done from start to finish, for everyone it touches. It keeps a **record**: who is in it, every state it can be in (the ways it stops, and what happens when something it needs is down, among them), and for each person in each state what they see, what they can do next, and how they come to know. Each member with a seat on its **panel** reads the record once before it's built, and uses the finished thing once it is. It's done when its record is complete, every state's test passes, and every seat has passed what's merged now.";

const SEAT = [
  '**Reading a record** ("read journey 12"): `a6g journey show 12`, then think of what it leaves out, from your own ground only. Name what is missing, for whom, in which state. One or two gaps that matter beat ten that don\'t; nothing missing is a good answer when you say what you checked. You read it once.',
  "**Sitting on a panel** (\"sit on journey 12's panel\"): use the running product, not the code or somebody's report, and answer your seat's one question. Compare what each screen says with what is really so: a screen that tells someone something untrue is the defect that tests and page checks miss. See what the seats before you filed (`a6g task list`) and don't file it again: find what they couldn't. File each finding first (`--parent <journey>`, with a severity you'd defend), then record your verdict, which may name another member's finding you'd hold the journey for too. A blocker or a major is `issues`, and holds the journey until it's fixed and you've looked again. Minor findings alone are a pass.",
];

const PLANNER = (team: Team): string[] => [
  "**Every feature belongs to a journey.** Before you score one, give it its journey (`--parent`), or say why it belongs to none (`--alone`). Think in journeys first: what does somebody need to get done, and what is missing before they can?",
  "**Write the record before the features** (`a6g journey help record`). It's the most valuable half hour you spend on a journey. Walk through it as each person in turn, those who only wait or are told included, and ask in every state: what do they see, what can they do now, and how would they know without looking? Then every way it stops: refused, expired, cancelled, changed their mind, paid twice, ran out, came back a week later, and each service it needs being down. Say what's true, not what's planned: \"sees: that the order is placed, with its number\", never \"sees: a confirmation\". Everybody with something to do in it walks it, an approver included; those who only wait or are told don't (`walks: false`). Two to four walkers and ten to twenty states is usual, most of them stops and failures. If it needs more than the record holds (32 states), it's two journeys. A finished journey whose record you change is open again until its panel has passed what it says now.",
  "**Then what varies** (`varies`). A journey that works the usual way still breaks in ordinary ones: the cheapest thing and the dearest, one and several, signed in, signed out and signing in halfway, the first try and the one after it stopped, a clock that runs out while somebody else still has the work, two people at once. List what differs from one real time to the next in this one, with the values furthest from the usual. For each rule that adds, limits or counts something, take the values that sit just either side of it. Give walkers different ones too: a second donor who wants five and has been refused once finds what the first never meets.",
  `**Then have it read** by ${readersOf(seatsOf(Object.keys(team.roles))).join(", ") || "nobody (no member here has a seat)"}, all at once, and settle each gap: take it into the record, or leave it and say why. Your context names who hasn't read what. Bugs, tests and chores in a journey don't wait for any of this.`,
  "**Give each state its test.** The tester tags a spec for each (`@state-<id>`): file the `test` tasks with the features. A state nobody can test says why in the record (`noSpec`), which is a gap in the harness more often than a fact: file the `test-infra` task.",
  '**Then the panel,** once its work is merged and its tests pass: the walkers first, one for each person who walks it, in the order the work passes between them (whoever asks before whoever approves), so each finds what the one before really left. What the record says a walker knows must be true in the app when they begin: have the scaffolder make the harness put it there, and look before you brief them. Otherwise they walk the set-up, not the product. Brief a walker with "walk journey 12 as donor" and nothing else: not what changed, what to look at or what you worry about. What they stumble on is the point. When they pass, start the other seats together. What they find is work in the journey like any other, and the seat that found it looks again after the fix. A seat that has found something new in three rounds is telling you the journey was shaped wrong: rethink it before you patch it again.',
  ...(team.roles["architect"]
    ? [
        "**Extending what's there** waits for the architect's note: scoring a feature that adds to a built journey marks it, and nobody claims it until the note says what to build on, what's refactored first and how a change to stored data is undone. Ask for one on anything else that worries you (`a6g task structure <id> want`), and take it off what turns out to be small.",
      ]
    : []),
  "**The order of work** is the claim's: what finishes a journey under way, then what people asked for or met in use, then the rest, then new ideas. Don't start a second journey to keep people busy while the first waits for something you could unblock. An idea nobody asked for is a bet: score it with the one number it should move and where that's read (`--measure`), what would make it worth keeping (`--goal`), and the day you'll look (`--until`). On that day read the number and settle it: kept, changed, or dropped and taken out. \"Nobody can tell\" is dropped; only when nobody has had the thing long enough to say (it was promoted late, or isn't yet) do you move the day (`a6g task bet <id> later`).",
  "**Release small and often.** What isn't in front of people hasn't been tested by anybody. When a journey is whole, `a6g release status` says whether it can go: tell the operator what it gives people, in a line, and what production lacks, by name. Promoting stays theirs.",
  "**When a person reports something wrong in a journey that was whole,** ask which seat should have caught it and what it would have had to do. If the answer holds for the next journey too, it's a lesson (`.a6g/lessons.md`).",
];

const ROLE: Record<string, (team: Team) => string[]> = {
  planner: PLANNER,
  builder: () => [
    "**Read your journey's record** (`a6g journey show <journey>`) before you build. The states your task touches are your criteria, the ways it stops as much as the way it works: what each person sees, can do next and is told in each. Say only what the code knows to be true: a page never promises a date, a person or an outcome that nothing makes sure of.",
    "**The architect's note** on your task (`a6g task show`) says what to build on. Follow it. If the code shows it's wrong, say so in your report, and why.",
  ],
  tester: () => [
    '**A test for each state.** Tag a journey\'s spec with the state it puts the product in, beside the journey: `{ tag: ["@journey-12", "@state-expired"] }`. Assert what the record says each person sees and is told there, against what is really so, not only that a page opened. One spec may carry several states when it really passes through them. A state you can\'t reach is a `test-infra` finding, not a skipped line.',
    ...SEAT,
    "On a panel, put the product in each state in turn and read every word shown and sent, as each person in it. For each claim (a price, a count, a date, a name, \"we've told them\"), find where it comes from and check it's so. Then take each value of what varies through to the end, not to the first page that looks right, and work out by hand what each number should be: that's where a journey that works still breaks. Say which you tried (`--tried`). Then try what the record doesn't list: twice at once, half done and left, back after it expired.",
  ],
  "ux-specialist": () => [
    ...SEAT,
    "On a panel, judge the way through, not the pages: at both sizes, from the first screen to the last word. Where does somebody have to remember, guess, wait without knowing how long, or go back? What do they need that's on another page? Your audits of single pages go on as before; don't file those again here.",
  ],
  "security-reviewer": () => [
    ...SEAT,
    "On a panel, take each step as the wrong person: another account, signed out, after it expired, by address and through the API the page calls. Then read what the right person sees and work out what it gives away about somebody else: a total that only one person could have made, a name in a link, an address in a message.",
  ],
  scaffolder: () => [
    ...SEAT,
    "**Give walkers somewhere they can finish.** The harness puts in the app what each walker's brief says is there: people and an account of their own, that no test and no other walker touches or clears away. Each step that leaves the app (a store's payment page, a bank, a carrier) needs a stand-in somebody can really use here: one that takes the payment, one that refuses it, and one that's down. And there's a way to make time pass, since many of a record's states are an hour or a week running out. A link to a placeholder page ends every walk there, and whatever comes after it is never seen by anybody.",
    "On a panel, find out what production would do. `a6g release status` lists what the code reads that production hasn't set. Run the journey in a preview of your own, on its own database and queues so nobody else's work goes through it, with only those set, then with each service in the record failing (a refused connection, a slow answer, an error): do people meet what the record says they do, and does what they did survive?",
  ],
  architect: () => SEAT,
  "business-lead": () => [
    ...SEAT,
    "On a panel, go through it as the person it's for and say whether they got what they came for, not whether it works. Then read the measure where the record says it's kept: is it really counted, and would it tell you if this failed people?",
  ],
  innovator: () => [
    "**A new idea is a bet, and it comes after what's begun.** Name in it the one number it should move and where that's read today, what the number has to be for the idea to be worth keeping, and by when you'd know. An idea with no such number isn't ready. Say which journey it belongs to, or that it starts one, and who is in it.",
    "The best ideas on this team finish a journey: a person in it who's told nothing, a way it stops that leaves somebody stuck, a step nobody should have to take. Look there first (`a6g journey status`).",
  ],
  approver: () => [
    "**Check where it belongs.** A feature names its journey, or says why it's part of none: send back one whose reason is only that nobody looked. A new idea carries a number, a goal and a day: send back one whose number nobody could read.",
  ],
  reviewer: () => [
    "**The record is part of the brief.** For a feature in a journey, read the states it touches (`a6g journey show <journey>`): a branch that handles the way it works and not the ways it stops isn't finished. A screen that says something the code doesn't make sure of is a change to ask for.",
  ],
};

// A role's part, or null where it has none. The walker is told none of it.
export function journeyRules(team: Team, role: string): string | null {
  if (role === WALKER) return null;
  const mine = ROLE[role]?.(team);
  if (!mine) return null;
  const seat = PANEL[role];
  return [WHAT, ...mine.map((line) => `- ${line}`), ...(seat ? [`Your seat's one question: **${seat.asks}**`] : [])]
    .join("\n\n")
    .replace(/\n\n- /g, "\n- ");
}
