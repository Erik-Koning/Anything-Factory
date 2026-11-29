# Plan: queued work in the graph, and direction proposals

Status: built and tested on branch `direction-review` (2026-11-29); not merged, released or deployed. The operator agreed the plan, with two changes:
accepting takes no authenticator code from someone already signed in, and a live team tries it later.

## Why

The operator asked (2026-11-29) for two things.

- **See the queue.** The features the team has queued but not started, in the task graph, with a toggle to show only
  those and back.
- **Proposals for where the product goes next.** When the team has capacity, it proposes a bigger scope or a new
  direction: more journeys, a new kind of user or channel, or a change in what the product is for. Each proposal is
  shown prominently, as a card or button the operator can't miss, and opens a review with the reasoning, the
  opportunities and the risks.

## What's there today

- **The ideas queue.** `ideasQueued()` (`lib/tasks/model.ts`) counts features that no builder has started (no branch),
  from triage to approved, including those waiting on the operator. The planner keeps at least
  `roles.innovator.minQueue` (default 5) of them queued: when there are fewer, it starts an innovation pass, alternating
  with the business lead's growth pass where the team has one.
- **The graph draws them, but scattered.** An idea that isn't approved yet sits under its journey's work. An approved
  one is drawn "Ready to build", and one waiting on the operator is drawn as a question. Nothing counts them or shows
  only them.
- **Every idea serves the current direction.** The innovator never changes it (`plugin/agents/innovator.md`). An idea
  that goes beyond the documents becomes a change of scope, one feature at a time. Nobody steps back and proposes a
  bigger or different direction as one decision.
- **The direction is the operator's.** Article 3 gives them `.a6g/direction.md`, and Article 12 says agents never change
  it. A proposal can only be a proposal, and only the operator's answer changes the direction.

## Part 1: queued work in the graph

- **The toggle.** Above the drawing: `All work · Queued (7)`. These are two links (`?show=queued`), so the page filters
  on the server, works without scripts, can be linked to, and applies to the phone's list as well as the drawing.
- **The number is the planner's number.** Queued means exactly `ideasQueued()`, and the toggle says how it compares with
  the team's minimum: "7 queued; the team keeps at least 5". A count below the minimum is marked, since the innovator
  is then due.
- **What "Queued" draws.**
  - Only the queued features, inside their journeys. Each journey keeps its frame and says "3 of 9 queued", and work on
    no journey keeps its own band.
  - The cards keep their kinds, so you can still tell an idea from a "Ready to build" from a question for you.
  - They're in the order a builder would take them (`claimOrder`), and the first is tagged "next".
  - A "comes first" line to a card that's hidden becomes a line on the card ("after #12, in progress"), so the order
    isn't lost.
  - A team decision is drawn only when it's tied to a queued card.
  - The key lists what's drawn, as now.
- **On the team's Overview** the small graph gets the same count as a link: "7 queued →" opens the graph filtered.
- **Code.** A pure `queuedView(tasks)` in `lib/tasks/graph.ts` gives the tasks to draw and the notes for hidden
  predecessors. `levelDiagram`, the overview and `GraphSteps` take its result. Tests: unit tests for the filter and
  its count against `ideasQueued`, and browser tests for the toggle on and off, the count, a hidden predecessor's
  note, and the phone list.

## Part 2: direction proposals

### What a proposal is

A team puts one to the operator as a single decision, of one of two kinds:

- **Scope increase.** The direction stays, and the product takes on more: a new journey, a new kind of user, a new
  channel or market, a capability the current work makes possible.
- **Direction change.** What the product is for, who it serves first, or what matters most when goals conflict.

Every proposal comes with **"Keep going as now"** as an option. Where one exists, it also comes with **a smaller
step**: the same move, tried at less cost first.

### When the team proposes one: capacity

Any one of these starts a **direction pass**:

1. **The queue runs thin within the direction.** Two passes in a row (innovation or growth) bring fewer ideas the
   planner keeps than the team's minimum, or most of what they bring goes beyond the documents. The direction is being
   used up, and this is what "the team has capacity" means here.
2. **A regular step back.** A cycle closes with a journey done, and the last direction pass was at least 3 cycles ago.
3. **The team runs out of work.** It has been idle for a day (the `idle` flag) and has nothing left to build: rather
   than rest, it proposes.
4. **The operator asks.** A button on the proposals page, or `a6g direction ask <team> [--focus "…"]`.

Limits:

- One proposal is open at a time.
- At most one a week, unless the operator asks.
- Only when the budget's pace has room, the same check the ideas queue already makes.
- The team never waits on a proposal: it goes on building in the current direction.

**The operator's setting**, in the working agreement (changed at any time, on the Agreement tab):
`direction: on | when asked | off`, and how many cycles go between regular steps back. The default is `on` for a team
in cycles and `when asked` for a team with a finish line, where anything past the finish line is a change of scope.

### Who makes it

1. **The innovator's direction pass** (a new kind of brief, beside the innovation pass and the thinking stream). It
   reads what's built (the journeys done, the app itself), what's used (requests, feedback, analytics where the team
   has them), the decision log and the market. Then it reasons from first principles to one proposal, written to a
   file and submitted with `a6g direction draft --file <proposal.json>`.
2. **The business lead's read**, where the team has one: who gains and who pays, the measure that would show it worked,
   and how it would be told. It ranks the opportunities. Nothing waits for it beyond its own pass.
3. **The planner** checks every source the case leans on, adds the smaller step if it sees one, and opens a council.
4. **The council advises; it never settles.** The direction is always the operator's (Article 3), so a direction
   question is one where the council only advises (`lib/tasks/council.ts`). A new row in the seat table, topic
   `direction`: operator's intent 3, the people who use it 3, business 2, skeptic 2, risk 2. The skeptic argues for
   "keep going" and looks for the smaller step.
5. **It reaches the operator** as a question on the proposal's task, with the council's scores beside each option.

### What a proposal holds

The proposal is stored as structured data, so the review page can lay it out and `a6g direction draft` can refuse an
incomplete one. It carries word limits like the council's (`ASK_LIMITS`).

| Field           | What                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------- |
| `kind`          | `expand` (scope increase) or `change` (direction change)                                     |
| `headline`      | the move, in one sentence                                                                    |
| `now`           | the part of the direction it changes, quoted from `.a6g/direction.md`                        |
| `becomes`       | the proposed wording                                                                         |
| `why`           | 2 to 4 grounds, each with its source: what's built, what's used, what the market says        |
| `opportunities` | 1 to 4: what, who gains, the evidence, a size (S, M, L)                                      |
| `risks`         | 1 to 4: what, how likely, how bad, the mitigation; one is always what the current plan loses |
| `first`         | 1 to 4 draft journeys: title, and what it does for whom (not filed until accepted)           |
| `cost`          | how many journeys and tasks, and what share of the budget at the team's pace                 |
| `smaller`       | optional: the smaller step and its wording                                                   |
| `trigger`       | what started it ("two passes brought 3 ideas the planner kept")                              |
| `sources`       | every source cited                                                                           |

### Prominent in the web app

- **Top right of every team tab.** In the header's tools, before Settings: a **Direction proposal** button with a
  violet dot, shown while one waits for the operator. On a phone it's the first thing on the tools line.
- **The Overview.** A card at the top, above Status, set apart from the "waiting on you" notice. It shows the kind
  (Scope increase or Direction change), the headline, a line of counts ("3 opportunities · 3 risks · council: 4 of 5
  for it") and a **Review the proposal** button.
- **The graph.** A card in the drawing's top-right corner: "Proposed: <headline>", which opens the review. From the
  review, **Show in the graph** draws its draft journeys dashed, beside the current ones.
- **Waiting on you and Teams.** It's the first item on Waiting on you, counted in the waiting number, and Teams marks
  the team.
- **Email.** It goes out as a priority message, like a question.

### The review page

`/t/<team>/direction/<id>`, top to bottom:

1. **The headline**, its kind, who proposed it and when, and what started it.
2. **The direction, today and proposed**, side by side (stacked on a phone), with the changed words marked.
3. **Why now**: the grounds, each with its source.
4. **Opportunities and risks**, in two columns. Each risk has its likelihood, its impact and its mitigation, and what
   the current plan loses comes first.
5. **What it would build first**: the draft journeys as cards, and the cost.
6. **The council's read**: each seat's score for each option and its line, as Waiting on you shows a council now.
7. **Your answer**:
   - **Accept**, with the new wording editable first.
   - **Accept the smaller step.**
   - **Not now**: keep going, and don't propose this again for a while you choose.
   - **No**, with a reason the next direction pass reads.

   Being signed in as someone who may decide for the team is enough: answering takes no authenticator code.

Past proposals and their answers are listed under it.

### What an answer does

- **Accept.** The new wording is in force at once: the web app records it as a `direction` control in the team's store,
  versioned like the agreement. The planner's context reads it after `direction.md` ("the direction, as the operator
  amended it on 30 Nov"). The planner then writes it into `.a6g/direction.md` in a commit that quotes the control. A
  line in Article 12 makes that allowed: it's the operator's amendment, written down. Finally the planner files the
  draft journeys through the gate and the approver, like any other work.
- **Not now** holds off a proposal of the same kind for the window chosen. **No** is recorded, and its reason goes into
  the next pass's brief.
- Each proposal and its answer is recorded on its task and in `.a6g/decisions.md`. It's the operator's decision, so it
  isn't in "Decided for you".

## Decisions taken in this plan

These are recommendations; any of them can change.

1. **A proposal is a task** (`kind: "direction"`, with `Task.proposal`), like the design check-in. The graph, Waiting
   on you, the outbox and the answer form already know tasks. The alternative, a collection of its own, would mean
   building all of that again.
2. **The council only advises** on direction, since Article 3 gives it to the operator.
3. **Accepting goes live through the store.** The web app never writes the repository: the planner writes
   `direction.md` after.
4. **"Capacity" is the queue running thin within the direction**, plus a regular step back at a cycle's close. Idle
   builders alone don't count, since a team waiting on a slow merge isn't out of ideas.
5. **The queued view uses exactly `ideasQueued()`** (features only), so the graph's number is the planner's.

## What the operator decided (2026-11-29)

- A team may propose a **direction change** as well as a **scope increase**.
- **How often:** when the queue runs thin, and every 3 cycles; at most once a week.
- Accepting takes **no authenticator code** from someone already signed in who may decide for the team.
- A live team tries it later, once it's released.

## Building it

1. **The queued toggle.** The filter, the graph page, the phone's list, the Overview's link, and tests. Small.
2. **The model and the commands.** `Task.proposal`, the `direction` kind, and `a6g direction draft|raise|ask|list`.
   Also the council's `direction` row, the agreement's setting, the triggers in the planner's context
   (`lib/tasks/ops.ts`) and the hook at `a6g cycle close`.
3. **The roles.** The innovator's direction pass, the business lead's read, the planner's rules, the councillors'
   lens, and the line in Article 12.
4. **The web app.** The header's button, the Overview's card, the review page, the item on Waiting on you, the graph's
   corner card and its dashed draft journeys, and the answer form with its code.
5. **A trial** with real agents in the lab, then a release.

## What it costs

A direction pass costs about one innovation pass, one business read and one council of five. At most one a week by
default, and none while the budget's pace has no room.

## Known limits

- Most teams have no usage data. There, "what's used" falls back to requests, feedback and the decision log.
- The draft journeys and the cost are estimates. Accepting files them as proposals, and each is scored and approved
  like any other work.
