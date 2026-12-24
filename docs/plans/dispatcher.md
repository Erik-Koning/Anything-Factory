# Plan: routine starts and merges done by code, and a planner that wakes only to decide

Status: built, and off until a team's map turns it on. `docs/team.md` says how it works; this page is why. What's left is
the trial: about 300 tasks in each half on one team. It's milestone 1 of [complete-factory.md](complete-factory.md).

## Why

The operator asked whether the teams spend too much on planning (2026-12-21). They do, but not on deciding. Leaving out
the turns where it reads itself back in, about two thirds of the planner's money goes on what a rule already settles: starting the reviewer once a task is handed in,
queueing the merge once it's approved, starting the next builder, and looking to find nothing changed.

### What was measured

All four teams' history: 1,889 merged tasks. The planner took 26% of the spend, about as much as the builders. The
turns with transcripts, 12,084 of them, are sorted by the commands they ran (589 never reached the model).

| What the planner's turn did                                   | Turns | Share of the planner's cost |
| ------------------------------------------------------------- | ----: | --------------------------: |
| Started members or queued merges, nothing else                | 3,633 |                         28% |
| Looked, logged, changed nothing                               | 5,228 |                         16% |
| Judged: scored, edited, added, rejected, asked, ran a council | 1,155 |                         18% |
| Approved a finding, or left a note and started a member       |   499 |                          5% |
| Read itself back in after its context filled                  |   980 |                         33% |

- **Ticks:** 3,375 of about 4,580 routine ticks changed nothing.
- **Refused starts:** 2,981 of 7,783 were refused, most because the Mac was busy, and 959 because one team kept asking
  for a model that wasn't available (fixed in 0.8.19). 1,458 turns did nothing but have a start refused.
- **Idle teams:** two teams with nobody at work still spent on their planners.

### What turned out not to be a problem

- **Deciding what to build.** The innovator, business lead, approver and councils took 13%, and they change
  what happens. On the busiest team the approver changed or stopped 27% of what it judged. Council seats added an option in 24 of
  42 councils. Of the innovator's 366 tasks, 80% were built and 9% rejected. This plan leaves them alone.
- **Speed, mostly.** The busiest team's planner queued an approved merge in a median of 30 seconds, and started a reviewer in a
  median of 3 minutes (one in ten waited over 27). Another team's median was 48 minutes, which may include
  waits for its subscription (not separated out). So the gain here is money and subscription limits, with some speed at the slow end.

### What may be fixed already

0.8.36 cut the planner's fixed prompt and stopped ticks while the Mac is busy and members work. No team has run on it.
With the smaller prompt alone, the same history would have cost the planner an estimated 16% to 20% less.
Everything below is counted from there.

### What this plan should add

| Planner on the same work                    | Share of all spend |
| ------------------------------------------- | -----------------: |
| As measured                                 |                26% |
| With 0.8.36                                 |         22% to 23% |
| With this plan, if 35% of the routine stays |         14% to 15% |
| With this plan, if 15% of the routine stays |         11% to 12% |

The shares scale the turns with transcripts to all of the planner's spend. It's an estimate: 10%
to 15% more finished work for the same money, and a planner whose context fills far less often.

## Decisions (operator, 2026-12-22)

1. **The Constitution changes.** Articles 2 and 4 let the factory's own code start members and queue merges, where the
   operator's map gives it that. Nobody's judgment moves: the reviewer still approves the exact commit, and the merge
   queue still checks everything.
2. **Hand-offs are one file per team, from a default, drawn as a diagram.** The operator sees where code acts and where
   the planner decides, and changes or adds rules there.

Still open: the team to try it on. Recommended: the busiest one. It merges enough to compare the two ways in about two weeks at
its past pace; the other three have merged fewer than 160 tasks each in all.

## Design

### The map (`.a6g/handoffs.json`, built)

`templates/packs/` holds the defaults; a team's file holds only what differs from the one it extends. Each hand-off names an event, an
action, who does it, and what the planner keeps. `routeOf(map, event, facts)` answers who takes a piece of work, and the
dispatcher will ask it rather than hold rules of its own.

- **The file is the source, the diagram is drawn from it**, as `a6g task graph` is. In a drawing you edit, moving a box
  or losing a line would change what merges, and a rule's change would be lost among positions in the diff.
- **It chooses, it doesn't program.** Events, conditions and actions are code with tests (`lib/handoffs.ts`); the file
  joins them. A script in it would run with the merge queue's rights and no test.
- **Judgment can't be given to code**, and what must hold before a merge isn't in the file at all.

### The rules (`lib/dispatch.ts`)

One pure function, `owed(tasks, state, map)`, returns what's due now. It reuses what exists: `routeOf`, `claimRefusal`,
`claimRankFor`, `needsSecurity`, `pace`, `machineBusy`, `waitRefusal`, holds and drains. With the default map:

| What happened                                    | The code does                                                                                                                 | The planner is woken                           |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| A task is handed in                              | Starts the reviewer, and the security reviewer if due                                                                         | No                                             |
| Every approval holds on the same commit          | Queues the merge                                                                                                              | No                                             |
| A merge lands                                    | Fills the free slot; the result shows at the next wake                                                                        | No                                             |
| A review asks for changes, or a merge conflicts  | Starts a builder on the same branch                                                                                           | At the limit of rounds                         |
| A rebased branch is handed in                    | Queues it with `--rebased-from`, or starts a reviewer if the change differs                                                   | No                                             |
| A slot is free                                   | Starts a member for the next task in claim order and pace, unless it shares files with a branch in review or waiting to merge | When nothing is ready to claim                 |
| A start is refused (busy, limit, model)          | Tries again each minute, silently                                                                                             | After an hour                                  |
| A member stops without handing in                | Nothing                                                                                                                       | Yes                                            |
| A merge times out behind another                 | Queues it again                                                                                                               | At the third time                              |
| The merge queue refuses for any other reason     | Nothing                                                                                                                       | Yes                                            |
| Triage, research, a question, an answer, a cycle | Nothing                                                                                                                       | Yes, several together; a blocker or answer now |

The shared-files rule is new. `claimRefusal` only looks at tasks being built, and the planner holds back work that would
collide with a branch still in review or in the queue.

### What the operator can set

- **How far it goes:** any hand-off, `"by": "planner"`.
- **What stays with the planner:** `unless`, by risk, severity, kind, area or path. By default high-risk merges do: 96 of
  the busiest team's merged tasks, about 6%.
- **Rules of its own:** a new hand-off, such as the UX specialist looking at every merge that changed a page.
- **One task held:** `a6g task hands-off <id> --reason "…"`, by the operator or the planner. Code leaves it alone until
  it's lifted: what's due on it is the planner's, by hand. The team's own checks still run.
- **All of it off:** `"mode": "off"`, or the usual pause. The planner then works as it does today.

### Running it (`a6g dispatch`)

- `task submit`, `verdict`, `task release`, `task approve` and the end of a merge each start it in the background, as
  `merge --queue` does today. The watchdog's minute run is the backstop.
- It takes a lock, reads the graph again, then acts. Each action is recorded in `run/dispatch.jsonl` under its task,
  commit and kind, so the same one never happens twice.
- It runs as `A6G_ROLE=dispatcher`, which `merge` accepts. The guard refuses members the command and the variable.

### Counting members

This has to come first. Members started by code aren't in the T3 Code table the guard, the pace and the stuck-member
checks count from (`runningByInstance`, `startedByInstance`, `childCounts`, `quietChildren`, `waitingChildren`). With
two starters, a team could run past its limits unseen. All of them move to one count built on `threadsAtWork`, which
already sees both kinds.

### Briefs

The planner's briefs are the real loss to guard against. On the busiest team 40% of their text repeats across briefs (ports,
fixtures, how to copy a branch); the rest is about the task, and some of it is judgment. So a generated brief holds:

- the task, branch, commit and round, and the last review's list;
- branches in flight that touch the same files, from the graph;
- the team's standing brief for that role, a file the planner keeps (`.a6g/briefs/<role>.md`);
- anything the planner left for that role: `a6g task note <id> --for reviewer "…"`, written while it shapes the task.

### Quiet ticks

A tick is sent only when something is owed to the planner or changed since it last woke: the graph, a merge refused, an
answer, the environment, a stopped member. Otherwise one an hour, and one a day when only the operator can move things.
Without quiet ticks, a team that only the operator can move is ticked hourly.

## Phases

Each is its own release, and each can be turned off with `mode` in the map (`off`, `shadow`, `half`, `on`). A mode is
refused until the phase that builds it.

- [x] **The map.** The default, a team's changes, the checks, the diagram, and the Articles.
- [ ] **0. Baseline.** One team runs on 0.8.37 for about 100 merges. If the planner's share is already under 15%, do
      phase 1 and stop there.
- [x] **1. Quiet ticks.** Small, useful alone, and needs no change to the Constitution.
- [x] **2. One count of members, and shadow mode.** The dispatcher works out what it would do and only writes it down.
      On the four histories it had due 99% of the reviews and every merge. Go on when, live, it matches at least 95% of the planner's own review starts and merges, with every miss explained.
- [x] **3. Reviews and merges.** `half`: odd-numbered tasks go to the dispatcher, even ones stay with the planner.
- [x] **4. Builders, testers, rework and conflicts.** Also `half` first.
- [x] **The map on the web app.** Who does each hand-off, stage by stage, from the team's Settings; and changes made there,
      tried on the team's history first or confirmed with a code, checked the same way before the Mac writes the file.
- [x] **5. A smaller planner.** Its rules say which steps are code's, and what code started or merged no longer wakes it.

## Tests

- `owed` on graphs for every row above, and on the four teams' real histories, replayed.
- Two dispatchers at once, one killed midway, and a planner starting the same review: one member starts.
- Never past a role's limit, the pace, a pause, a drain, or a closed subscription, with members of both kinds running.
- The guard refuses a member that runs `a6g dispatch` or sets its role.
- A pause and a resume reach members the dispatcher started.

## How we'll know

`a6g metrics` counts the planner's turns that changed nothing, with its routine ticks among them, and `a6g metrics --spend`
has its share of spend. `a6g dispatch report` has that share too, and the wait from handed in to review.
The two halves of the trial are compared after about 300 tasks each, enough to see a change of about 10 points.

| Measure (busiest team)                 | Before     | Goal               | Turn it off if                 |
| -------------------------------------- | ---------- | ------------------ | ------------------------------ |
| Planner's share of spend               | 24%        | 15% or less        |                                |
| Handed in to reviewer, slowest tenth   | 27 min     | 5 min, Mac willing |                                |
| Reviews approved first time            | 79%        | the same           | it moves 10 points, either way |
| Failures found after merge, per merge  | 0.21       | the same or lower  | it passes 0.30                 |
| Members past a limit, or started twice | none known | none               | it happens once                |

First-time approvals rising sharply would be a warning too: a thinner brief can make a reviewer miss things.

## Considered and left out

- **Moving the planner to Opus.** It would save an estimated 28% of the planner's cost today with one setting, if it
  took the same turns. But it cheapens the judging along with the routine. It's the fallback if phase 2 doesn't match.
- **A fresh planner session instead of a summarised one.** It saves nothing: the busiest team's fresh sessions opened at 108,000
  to 170,000 tokens, about the same as after a summary (153,000).
- **Fewer approvals or councils.** They change outcomes, at 13% of spend.

## Known limits

- Turns are sorted by the commands they ran, so judgment inside a brief counts as starting a member. The 28% is a
  ceiling; the trial is what tests it.
- The busiest team's planner transcripts before 20 November weren't kept.
- launchd can't read a checkout in ~/Documents. There, merges start from the reviewer's own command, and the backstop
  wakes the planner instead of merging.
- 177 of the busiest team's 283 features were scored on a hunch. Whether they were the right things to build is a separate
  question that no saving here answers.
