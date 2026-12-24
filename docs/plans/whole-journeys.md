# Plan: whole journeys

Status: approved by the operator on 2026-12-23 ("make a thorough plan to build all in an md, then implement until done
and verified"). Built, reviewed, and released in 0.9.0, off until a team asks for it. No running team has it. The boxes under Phases say what is built; "What the trial showed" says what it
caught, and "What the review found" what was wrong with it.

## Why

A team can prove every task it finished and still ship software that isn't finished. On the largest live team:

| What was measured (2026-12-13 to 12-20)                                | Number                                 |
| ---------------------------------------------------------------------- | -------------------------------------- |
| Journeys proven, tests passing, pages passing, on the day it was ready | 21 of 21, 644 of 644, 80 of 80         |
| Defects fixed after people walked it in a browser over the next week   | 86, and 51 more items for the operator |
| Of those 86, a screen telling somebody something untrue                | about 38                               |
| Of those 86, what the page checks look for                             | 3                                      |
| Finished features that belonged to a journey                           | 59 of 286                              |
| A journey's description, at the median                                 | 173 characters                         |
| A finished feature's description, at the median                        | 4,337 characters                       |
| Features scored on a hunch                                             | 62%                                    |
| Features that began with someone asking                                | 9                                      |
| Promotions in 36 days, for about 1,460 merged tasks                    | 1                                      |

(Not all 86 existed on the first day: some came with code added during that week. The trial counts only those that did.)

Three causes, in the factory's own rules:

1. **A journey is a title.** Nothing says who is in it, what can go wrong, or what each person is told. Its spec proves
   the path somebody thought of. One journey closed with three of its six parts never run, because the rule only asks
   whether its tasks are done.
2. **Every examiner looks at a part.** The reviewer reads a branch, the tester a criterion, the UX specialist a page.
   Nobody uses the finished thing as the person it's for, and nobody checks what the _other_ people in it were told.
3. **Nothing owns the whole over time.** No role asks whether a feature repeats what's there. New ideas compete with
   unfinished journeys on a score, and most of what is finished waits unreleased, so real use never corrects it.

## What it is

```
 a journey                                    (kind "journey", as now)
   │
   ├─ RECORD      the planner writes it: who is in it, every state it can be in (stops and failures too), and
   │              for each person in each state what they see, what they can do next, who tells them
   │              code finds the empty cells
   ├─ READS       each member reads it once, from their own ground, and adds what's missing
   │              the planner takes or leaves each addition; then features can be claimed
   ├─ BUILD       as now. A feature that extends what's there waits for the architect's note first
   ├─ PROOF       as now, and every state in the record has a passing test tagged for it
   ├─ PANEL       walkers first, who know only what the person knows; then the tester, UX specialist, security
   │              reviewer, scaffolder, architect and business lead, each on one question, using the running product
   │              any of them holds it with a blocker or major; a fix goes back to the one who found it
   └─ DONE        computed: the record is complete, its tests pass, every seat passed what is merged now
```

It is a setting, `"journeys": { "whole": true }` in `team.json`. Left out, a team works as it did. `a6g init
--whole-journeys` drafts a team with it. It isn't the default: the trial below missed the bar this plan set for that.

## Decisions taken in this plan

1. **The record is data on the journey's task**, not a document. Code can then say which cell is empty, hold the
   work until it's filled, ask the suite for each state, and give a walker the three lines they may know. It moves with
   the task graph (files, MongoDB, the web app) with no new store.
2. **The hold is on the graph, not in a setting.** A journey added on a team with whole journeys carries a mark
   (`Task.journey`). Every rule reads the mark, so a claim, the pace, the web app and a worker machine agree without
   reading `team.json`. Journeys from before have no mark and close as they did, until they're extended: a feature
   can't be scored under one until it has a record.
3. **One gate, where "proven" is already decided.** `journeyProofFor` (`lib/commands/e2e.ts`) is asked by the
   planner's command, the merge queue, the check after merges and the council. The new conditions go there and in the
   finish line, nowhere else.
4. **Two new roles, and no more.** The _walker_ is needed because every existing role has read the plan. The
   _architect_ is needed because nobody owns structure once the foundation is built. Everything else is a new question
   for a member who's already there.
5. **A walker is kept from the answer by the guard, not by asking.** It can't open the repository, the task graph, the
   record or the team's documents. It gets who it is, what it wants, what it knows and where it starts.
6. **The factory gives walkers their browser** (`a6g walk`). It shows a page as a person meets it (what can be read
   and pressed, or a screenshot), records every step, and works where T3 Code's browser doesn't. A walker's pass has to
   quote words that were on a screen it reached, and the command checks they were: evidence, not a claim.
7. **A verdict covers what was merged when it was given.** It keeps the ids of the tasks it saw. What merges later makes
   it due again only for the seats that kind of work bears on, and a fix only for the seat that found it. Otherwise a
   panel of ten would restart with every typo.
8. **The panel sits when the work is done, walkers first.** They cost least and find what sends work back.
9. **The order of work is a rule in the claim.** Finish what's started, then what real use reported, then what extends a
   whole journey, then new ideas. Priority decides within each, as now.
10. **A new idea is a bet.** It names one number, where it's read, and the date the team looks. On the date it comes
    back to be kept, changed or dropped.
11. **Production is compared by name, never by value.** The operator gives the names production has set. The code's
    own reads are found by the factory. What is read and not set is listed, with the file.
12. **The team still promotes nothing** (Article 3). It says when the work is ready and what stops it.

## Design

### The record (`lib/tasks/journey.ts`)

One JSON file, `a6g journey record <id> --file <record.json>` (`a6g journey help record` prints the shape):

- `goal`: why anybody starts it, and what is true when it's over.
- `people`: up to 8. `id`, `who`, `wants`, `knows`, `opens` (where they begin), `as` (a sign-in the harness makes, or
  signed out), `device`, and `inbox` where their messages can be read. One who only waits or is told says
  `"walks": false`.
- `states`: up to 32. `id`, `what`, `kind` (`start`, `step`, `end`, `stop`, `failure`) and `cells`: for each person,
  `sees`, `next`, `told`, or a sentence beginning "not involved:" that says why. `noSpec` says why no test can put the
  product in that state, where that's so.
- `varies`: up to 12. What differs from one time to the next (`id`, `what`) and the 2 to 8 `values` worth trying: how
  many, the smallest and the largest amount, signed in or not, a second try. Added after the trial's first round (below).
- `needs`: `services` (each names the failure state people meet when it's down) and `settings` (each says what happens
  without it).
- `measure`: the number that says it does its job, and where it's read.
- `leaves`: what it leaves out on purpose.

`recordFrom` refuses what isn't a record, with every problem at once. `recordGaps` lists what makes one incomplete:
no start, no end, no way it can stop or fail, a person missing from a state, a cell with a placeholder in it ("n/a",
"tbd"), a service with no failure state, a state nobody is in, nothing that varies.

### Reads, once a journey

`PANEL` is a table: role, the question it answers of the finished product, what it reads the record for, and which
merged work makes its verdict due again. Each role on the team with a seat (never the walker) records one read:
`a6g journey read <id> --gap "<what's missing, for whom, in which state>"` (repeated), or `--nothing "<what you
checked>"`. The planner changes the record and answers each gap: `a6g journey settle <id> g3 taken`, or
`left --why "…"`.

`notReady(whole)` is null when nothing is missing, every seat has read it and every gap is answered. Until then
`claimRefusal` holds the journey's features (not its bugs, tests or chores).

A record whose journey was ready takes a person or a state added or taken out only with `--why "<what changed>"`: a new
edition, read again, with every walker and tester due again. What it's compared with is the shape it had when it was
first ready, so a record can't be emptied and refilled around the rule.

### Proof of each state

A spec that puts the product in a state carries `@state-<id>` beside `@journey-<task>`. `journeyProofFor` asks for one
passing test for each state without `noSpec`.

### Walkers and `a6g walk`

`a6g walk start <journey> --as <person>` prints the brief and the first screen, and starts a browser in a process of
its own (the factory's Chromium), signed in as the harness makes it, at the person's device size. Then `see`, `press
<n>`, `type <n> "…"`, `choose <n> "…"`, `attach <n>`, `key`, `back`, `open <path>`, `look` (a screenshot), `wait`,
`stop`. Each answer is the page's readable text with its controls numbered. It opens the app and the person's inbox on
it, over http, and nothing else on the machine; where a link leads out, it says where and goes no further. It ends after
20 minutes idle. Steps and screens go to `.a6g/run/state/walks/`.

The guard gives the walker its own short list: `a6g walk`, `a6g journey verdict` and `a6g task add`, and reading its own
screenshots. Its session starts without the repository's `CLAUDE.md` and `AGENTS.md` (Claude Code's
`claudeMdExcludes`) and without what earlier sessions noted there (`autoMemoryEnabled`). Its compiled rules leave out the direction, decisions, lessons and documents.

### The panel

`a6g journey verdict <id> pass|issues --did "<what you did and saw>" [--as <person>] [--saw "<words>"] [--found <ids>]`.

| Seat              | Its one question                                                               | Due again after                  |
| ----------------- | ------------------------------------------------------------------------------ | -------------------------------- |
| walker, a person  | Can I finish this, knowing only what I know?                                   | a feature                        |
| tester            | Is every screen true, in every state, for everyone involved?                   | a feature                        |
| ux-specialist     | Is it clear and good, on a phone and a desktop, all the way through?           | a feature or fix that changes UI |
| security-reviewer | Can anyone see or do what they shouldn't, at any point in it?                  | work on a security path          |
| scaffolder        | Does it hold with production's settings, and when each service it needs fails? | a feature, or harness work       |
| architect         | Does it fit the codebase, or is there now a second version of something?       | a feature or a chore             |
| business-lead     | Does it do the job it was built for, and will the measure say so?              | a feature                        |

`issues` names findings already on the board, one of them a blocker or major. `pass` is refused while the seat's own
blocker or major is open. A verdict is refused on a commit that lacks some of the journey's finished work. A
seat still finding something new in its third round is a sign the journey was shaped wrong, and the planner is told to
rethink it rather than patch it.

### The architect, and extending

On a team with an architect, scoring a feature of size M or more that extends a journey with finished features marks it
for a structure note. Nobody claims it until the note is in: `a6g task structure <id> --reuse "<what's there to build
on>" --data none|"<how the change is undone>" [--first <ids>] --note "…"`. `--first` puts refactoring before it.

The merge queue reads each branch for database changes that can't be undone (a dropped or renamed table or column, a
narrowed type). On a team with whole journeys such a branch merges only when its task's note says how it's undone.

### The order of work, and bets

`claimRank` adds one step between "journeys under way" and priority, only in a graph with a marked journey:
`stageOf(task)` is 0 for a fix or feature that people asked for or real use reported, 1 for the rest, extensions among
it, and 2 for a new idea.

A new idea (a feature nobody asked for, that begins a journey or stands alone) has to be a bet, and any other feature may
be one. It's scored with `--measure "<number, and where it's read>"
--goal "<what would make it worth keeping>" --until <date>`. Once it's done and the date has passed, the planner's
context brings it back: `a6g task bet <id> kept|changed|dropped "<what the number said>"`. While a journey is unfinished
the context doesn't ask for new ideas.

A feature with no journey is scored only with `--alone "<why it belongs to none>"`.

### Releases

`a6g release status`: what's merged and not promoted (tasks, features, since when), which journeys are whole at the head,
the settings the code reads that production lacks, changes that can't be undone, and whether it's ready.
`a6g release settings --file <names>` is the operator's: the names production has set. `team.json release.maxTasks` is
the operator's limit: past it, no new idea is claimed until a promotion.

### Seeing it

The web app's task page shows a journey's record as a table (people across, states down), the gaps, the reads and the
panel. `a6g metrics --quality` adds journeys with a complete record, journeys whole, what each seat caught, and defects
people reported in a journey that was whole.

### The benchmark

`a6g benchmark <file>` scores a panel against a list of defects known to have been in one version: found, missed, by
which seat, and findings that matched nothing. The matching is a person's (or an agent's) judgement, written in the
file, so it can be checked.

## Phases

- [x] **1. The record.** `lib/tasks/journey.ts`, `a6g journey`, reads and gaps, the mark on new journeys, the hold on
      claims, a test for every state, the finish line. Setting, schema, tests.
- [x] **2. Walkers.** `a6g walk`, the role, its guard, its short rules, the verdict and its evidence. Tests with a
      real page.
- [x] **3. The panel.** The seats, what makes each due again, the proof, the planner's context.
- [x] **4. The architect.** The role, the structure note, changes that can't be undone, the merge queue.
- [x] **5. Order, bets and releases.** The claim's order, a feature's journey or its reason, bets, `a6g release`.
- [x] **6. Everyone's instructions.** Constitution, the two new roles' prompts, compiled rules for the rest
      (`lib/journey-rules.ts`, only where the setting is on), `docs/team.md`, README,
      CHANGELOG, `a6g init`.
- [x] **7. Seeing it.** The web app's journey page, the quality numbers.
- [x] **8. The trial.** A separate copy of the largest live team's product as it was on 2026-12-14; two journeys;
      walkers and seats that haven't seen the later findings; scored with `a6g benchmark`.

## Tests

- Pure rules (`test/journey.test.ts`): each gap, each problem, readiness, editions, who is due after which merge, the
  order of claims, bets.
- Commands against a real repository and file store: a journey from its record to done, refused at every step it should
  be refused at.
- The walker against a real page: signs in, presses, types, sees a failure; words that weren't on a screen are refused.
- The guard: a walker can't read the repository, the record, the graph or git.
- What must not change: every existing test, and a team without the setting (claims, proof and order as before).

## How we'll know

| Measure                                                  | Before           | Goal                               | Turn it off when                                      |
| -------------------------------------------------------- | ---------------- | ---------------------------------- | ----------------------------------------------------- |
| Known defects of the old version the panel finds (trial) | 0 found that day | half or more, for the two journeys | under a third: fix the prompts before any team has it |
| Findings in the trial that aren't real                   | not measured     | under a quarter                    | over half: people would stop reading them             |
| Finished features that belong to a journey               | 59 of 286        | nearly all, the rest with a reason |                                                       |
| Defects people report in a journey that was whole        | 86 in a week     | under a tenth of that              | no better after three journeys on a live team         |
| Dollars for each journey made whole                      | not measured     | known                              | more than its features cost to build                  |
| Merged tasks at each promotion                           | about 1,460      | under 100                          |                                                       |

## What the trial showed (2026-12-23)

Two journeys of a real product, in the version its team called ready on 2026-12-14. People and later audits found 42
defects in those two that were already there that day, 14 of them serious (blocker or major): the answer key. The panel
never saw it. Two reviewers who had no part in building this did the scoring: one matched findings to the key, strictly;
one read the code to say whether each finding was real.

| Measure                                        | Round one: the whole panel | Both rounds: with what varies  | The bar set beforehand  |
| ---------------------------------------------- | -------------------------- | ------------------------------ | ----------------------- |
| Known defects found, the same defect           | 7 of 42 (17%)              | 11 of 42 (26%)                 | half; under a third off |
| Known defects found, partly the same counted   | 12 of 42 (29%)             | 18 of 42 (43%)                 |                         |
| Serious known defects found                    | 5 of 14                    | 7 of 14, the blocker with them |                         |
| Findings that weren't real                     | 16 of 71 (23%)             | 16 of 99 (16%)                 | under a quarter         |
| Real defects found, each counted once          | 48 (24 filed as serious)   | 75 (33 filed as serious)       |                         |
| Of those, still in the product nine days later | 45                         | 70                             |                         |

**It missed the bar, so it's off unless an operator asks for it.** The plan said under a third means no team has it until
the prompts are better. It's 26%.

**What it does find is real, and mostly new.** 66 of the 75 aren't in the answer key at all. None of the 99 findings was
a mistake about the product: the 16 that didn't count came from the trial's set-up (7) or were a decision the team had
written down (9). Two searches that overlap this little say there is much more to find in both journeys than either saw:
one pass of a panel is a sample, not a proof.

**What it changed here.** Round one walked the usual case well and missed the ordinary others: the cheapest thing, five
instead of one, the second try, a clock that ran out while somebody else had the work. So a record now lists what varies,
and the tester can't pass a journey without trying it. Round two was that alone: somebody who hadn't seen the key wrote
the list, and one new tester took each journey through it. They found 28 defects, all real, and the blocker nine seats had
walked past. Also from the trial: a control keeps its number for a whole walk (a walker pressed an old number, and it had
become another button); walkers need a place that takes a payment, or everything after it is never seen (12 of the 42
showed only then); a panel's own copy needs its own database; a record can be saved as it was printed.

**What this doesn't show.**

- Round two isn't an independent test of the change: whoever wrote the rule had seen what round one missed. The next
  measure has to be on journeys nobody here has looked at.
- The members were subagents of one session, given each role's rules, not the factory's own sessions. A walker kept from
  the code by the guard wasn't tried; here it was only told not to look.
- The gaps the members named when they read the records were set aside, so the product stayed as it was. Whether reading
  a record first prevents defects is not measured.
- It cost 40,000 to 355,000 tokens a sitting: twelve sittings in round one and three in round two, with the reviewers'
  on top.

## What it costs

A team will merge fewer features. Each journey needs a record, up to six short reads, and a panel of about six to nine
sittings at the end. What it saves is the rework of finding the same things later, one by one.

## Considered and left out

- **More reviewers on each task.** 79% of reviews already pass first time; the defects were between tasks.
- **A council on finished work.** Members on one model agree with each other. Different evidence helps more than more
  opinions.
- **Showing walkers the record.** They would check it off. What they stumble on is the point.
- **Blocking every kind of work until a record is ready.** A bug or a test doesn't wait for a description.
- **Reading production's settings directly.** It needs credentials the team shouldn't hold. Names are enough.
- **Promoting on its own.** It's the operator's, and stays so.
- **Turning it on for running teams.** The operator does that, a team at a time.

## What the review found (2026-12-23)

Three reviewers who hadn't built it read and ran it before it went to `main`. Every check passed when they began. What
they found that mattered, each fixed with a test:

- **A walker could open any file on the machine.** `a6g walk 1 open file:///…` showed it, a team's `.env` included: only
  web addresses were held to the app. Now the app over http is all there is, and a redirect out of it is turned back.
- **Finished didn't always mean finished.** A panel could pass a journey while its features were unbuilt; a walk from
  before the last merge, or before the record changed, could stand behind a pass; a task built again after the pass was
  taken as seen; words the walker typed itself counted as the product's.
- **Unfinished didn't always end.** One walker's finding held up another's pass; a role that joined reopened what was
  done; turning the setting off, or taking a role away, left journeys held.
- **The browser misread real pages.** Checkboxes and file fields drawn by their labels weren't there to press; an old
  number could press another row's button; two parts of a page from one address shared numbers; a picture that never
  loaded took half a minute, and a page that hung couldn't be stopped.
- **The shell took prices out of findings.** "It said $40.00" was filed as "It said .00". The guard now says to escape it.
- **Releases misjudged a squash.** Work promoted that way still counted as waiting, and settings read by destructuring
  weren't seen.
- **The web app** gave a journey added there no record, and didn't show a proposal's bet.

## Known limits

- A walker can use the number of another walker's open walk. The verdict still needs a walk as its own person.
- Somebody whose first screen already says they're done has to take a step before they can pass.
- After a merge whose commands failed, the app may run an older commit than the one a walk records.
- A picture that never loads costs each step about ten seconds.

- Walkers run on models like the builders'. They share blind spots with them. People piloting the product still find
  things nobody here will.
- A record can be complete and wrong. The reads and the walkers are the check on that.
- The scan for settings reads common forms (`process.env.NAME`, `const { NAME } = process.env`, `import.meta.env.NAME`,
  `os.environ`). A name built in code gets past it.
- It has only been tried beside code taking the hand-offs (`.a6g/handoffs.json`) in tests. There a whole journey's panel
  stays the planner's to seat.
- A team walks one way. The app checklist's walks (`.a6g/app.json`) and a panel's are two designs for the same question,
  built apart, and `a6g check` refuses both at once.
- `release.maxTasks` counts what `a6g release promote` put live from this machine. After another machine takes the lead,
  what the old one put live counts as waiting until the new one promotes, or the branch you promote into has it.
