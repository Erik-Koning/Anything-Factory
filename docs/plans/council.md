# Plan: the council

Status: built and tested on branch `council` (the factory's commands, the role, the planner's and councillors' rules,
and the web app's pages). Not merged, released or deployed: a team runs it once it's on a release that has it, its
rules list `councillor`, and its planner is rotated.

## Why

A question the working agreement asks goes to the operator as the planner put it: one agent's options, one agent's
recommendation. The operator asked (2026-11-28) for two things.

- **The inbox leads with the decision.** Each item on Waiting on you shows the question, then its options, each with a
  score; everything else (why it's theirs, the rule that asked, the task, the notes, approve and reject) sits behind a
  quiet "Show more" under the question.
- **A council weighs every question first.** Members that each look at it from a different lens generate and score the
  options, may add one the planner missed, and discuss where they disagree, within limits on how many ideas, how many
  words and how long. The planner leads and consolidates. A question reaches the operator **only when the council
  doesn't agree**; then it arrives with every option's score, each member's reasoning, and an icon beside each option
  that opens it.

## What it is

```
 a question the working agreement would ask (a6g decision route → asked)
        │  the planner: a6g council open <task> --topic --stakes --confidence --headline --options --reason
        ▼
 THE COUNCIL  3 seats (low or medium stakes) or 5 (high), chosen and weighted by the question's topic
   1 options    the planner's 2–4; each seat may add one it finds missing (5 in all)        ≤ 12 min
   2 opinions   each seat scores every option 0–10 with a reason, on its own, unseen           ≤ 10 min
   3 debate     only if they didn't agree: each reads the others once, then revises or holds  ≤ 8 min
                and may name the one change that would make another option its first choice
   4 last ask   only if every seat that differs named one for the option that leads:
                each seat says once whether it takes that option so changed                   ≤ 5 min
        │  the planner: a6g council close <task> --recommend "<the one reason for the option ranked first>"
        │  the result is computed from the seats' scores; nobody chooses it
        ├─ every seat ranked the same option first (or took it so changed), none unsure, enough sat
        │        └─▶ settled: recorded in the decision log, flagged     → Decided for you (to review, or overturn)
        └─ anything else, or a question that is always the operator's
                 └─▶ a `question` task with each option's score          → Waiting on you (scores, and each seat's reasoning)
```

- **A seat is a lens.** Seven exist: the people who use the product, the operator's intent, the business, engineering,
  risk, the experience, and a skeptic who questions the question. A councillor holds one seat for one council and
  weighs only from it; the ranking does the balancing.
- **Who sits is a table, by topic** (`lib/tasks/council.ts`): the seats that know the topic best, each with a weight of
  1 to 3 there, and a skeptic in every list. A security question seats risk and engineering at 3; a design question
  seats the experience and the people who use it at 3.
- **An option's score** is 0 to 100: each seat's 0 to 10 for it, weighted by the seat's weight for the topic and by
  how sure the seat said it was (low ×0.5, medium ×0.8, high ×1). This is the confidence shown beside each option.
- **The planner leads and has no seat.** It proposes the first options, starts the members, and closes the council with
  the one reason for the option the ranking puts first. Its own view, when it differs, goes in a line marked as its own.
  A member's brief leaves the planner's view out, so nobody is anchored to it (Article 4: nobody grades their own work).

## Decisions taken in this plan

1. **A council is a team role, not a new kind of process.** `councillor` is a role like any other: its members are
   threads the planner starts (`delegate_task`), within the role's limit (5, a full council), on the role's model,
   under the guard, counted in the team's spend. The alternative, the factory calling a model itself, would have put
   work outside every limit the team's rules set.
2. **One session per seat, for the whole council.** A member can't be woken once its turn ends, so the phases are
   joined by a command that waits (`a6g council wait`): it returns when the council moves on, or after nine minutes.
   Two waves of members (one to propose, one to score) would have doubled the cost.
3. **Phases are computed from the record and the clock, never stored.** Nothing has to run for a council to move on: a
   seat that doesn't arrive only shortens it, and the planner closes whatever stands once the windows have passed.
4. **Opinions are given unseen.** A seat reads the others only once its own scores are in. They read each other once,
   and only when they didn't agree: independent estimates, shared, revised once.
5. **The result is code.** `tally()` works out the scores, the first choices, whether it's clear, and the contenders
   (some seat's first choice, or within 10 points of the first). `a6g council close` then either records the decision
   or raises the question: the planner doesn't choose which, and `a6g task status <id> question` is refused for a
   planner on a team with a council.
6. **The council lives on its task** (`Task.council`), and a council that settled a decision is kept whole on the
   decision record. The web app reads both with what it already reads, so its database user needs no new permission.
7. **What the council settles is flagged.** It's a decision made in the operator's place, so it goes in the decision
   log as decided and flagged, with every seat's reasoning, and they can overturn it like any other.

## Safeguards

- **What is always the operator's stays theirs.** A clear result settles only what the working agreement could leave to
  the team. Privacy and the team's own rules (Article 3), and a topic the agreement always asks about, reach the
  operator whatever the council finds: there it advises, and the question says "the council agreed" beside its
  recommendation. The agreement is read again when the council closes, so a change made while it sat counts.
- **A change of scope is left to the council, and recorded where it can be traced** (the operator's answer, below).
- **A council settles only what hasn't reached the operator.** A question already in their inbox (the approver's
  escalation, an older one, or one the planner raised again in its own name) is advised on, never settled, and its
  council's options and recommendation aren't replaced by hand or by a second council while it waits.
- **The operator's word ends it.** If they answer, approve or reject while a council sits, or the approver sends the
  task up meanwhile, the close stands the council down: nothing is decided, nothing is asked again, whatever the seats
  found and whatever phase it was in. A task that's done or rejected takes its question with it.
- **No shopping for a result.** Two councils a task; the second only advises unless the first settled, and it carries
  what the first found.
- **Clear is a high bar:** every seat that sat ranked the same option first, none at low confidence, and enough sat (all
  three of a small council, four of a full one). A council that's too small, split, or unanimous but unsure goes to
  the operator.
- **Few ideas:** two to four options from the planner, five in all, one added per seat at most, none a variation of
  another.
- **Few words:** 160 characters for an option's reason, 600 for a seat's reasoning, 400 for its reply in the debate.
- **Little time:** twenty minutes for the first member to arrive, then 12, 10 and 8 for the three phases, and 5 for the
  last question when there is one; each ends sooner once every seat has had its turn. About half an hour at most, and
  a minute or two in practice.
- **No loops:** one reply each in the debate, one change named at most, one answer to the last question; one council
  at a time on a team; two councils on a task at most.
- **Not everything is a judgment.** What only the operator knows or holds (a key, an account, a fact) is a block, with
  no council; the design check-in has none either.

## Scope, and decisions in the task graph

The first build kept a change of scope the operator's whatever the council found, since the default agreement always
asks about it. Asked whether the council should settle it when unanimous, the operator said (2026-11-28): yes, and
record it for lineage and governance in the task graph as a team decision, with a date, so they can see when it
happened relative to other tasks and the tasks that come after it.

- **A fourth setting for a topic: left to the council** (`lib/tasks/agreement.ts`). Beside always ask, never ask and
  follow the level. It's always put to the council, whatever it would cost and however sure the planner is, so it's
  never the planner's alone; a clear result settles it, and anything else reaches the operator. On a team with no
  council it's always asked. It's the default for scope; `--ask scope` keeps scope the operator's.
- **It's stored beside the topic's rule, not as a rule** (`Agreement.council`, a list of topics that are also `ask`).
  A factory version from before the council reads such a topic as always asked, which is right there. Stored as a
  rule of its own, an older version would have dropped it and let scope follow the level.
- **An agreement saved before the choice existed is read with the default's.** Nobody had said, of scope always
  asked, whether a council might settle it. One saved since keeps what it says, including none.
- **A decision is a card in the task graph** (`lib/tasks/graph.ts`, `lineage`). Every decision flagged for the
  operator (each one a council settles is), and any that work follows from, is drawn with the day it was made, in a
  lane above the work, straight over the task it was about: a dashed line down to that task, a solid one to each that
  follows from it, which run along a strip under the lane and down the gutter before a task, into its top, so they
  cross no card. Where two decisions want one column, the second takes the column of another task it's tied to, or
  the nearest free one. All four drawings have it: the web app's Graph (a card of its own kind, dated by the reader's
  own day) and overview, `a6g serve`, and `a6g task graph`.
  - First drawn as a step in the work (in the column the task it was decided on would have had, which moved that
    task on). Reviewers reading the drawing took the line into it from the work before as "the decision waited for
    that work", though it was made while that work was still being built, and its lines crossed cards. Out of the
    chain, the work keeps its own order; work that follows from a decision sits no earlier than what it was decided
    on. The graph's look was then worked over in rounds of screenshots scored by reviewers who saw nothing else: from
    about 4.5 of 10 to 7, where it held for five rounds (the phone's list reached 8).
- **Work names the decision it follows from** (`Task.decision`; `a6g task add … --decision`, `a6g task edit …
--decision`). The link is on the task, so it's written with the task and can't be half made. The planner's rules ask
  for it above all for scope: whatever a decision adds to the brief is in the graph only because the team decided so.
- Not done: nothing makes the planner add the link, so a decision's card always shows the task it was decided on, and
  what followed only where the planner said so.

## Tried with real agents

On 2026-11-28 the operator asked for it to be tried and improved. It was run with real Claude sessions started as
`a6g register` sets a member up (the role's agent, the factory's plugin with its guard and hooks, the team's compiled
rules, the member's environment) on a throwaway team with a file store, a brief, a direction and a little code. First
with no T3 Code and no watchdog: a stand-in for T3 Code's `delegate_task` recorded the planner's calls and started the
councillors it named.

| Run | Seats              | What happened                                                                                                                                                                                                                                                                                     | Time                 | Cost                       |
| --- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------- |
| 1   | 3 real             | the skeptic added an option; split 2 to 1; one debate round, all held; to the operator                                                                                                                                                                                                            | 1 min 40             | $1.00                      |
| 2   | 3 real             | all ranked the same option first; settled                                                                                                                                                                                                                                                         | 35 s                 | $0.60                      |
| 3   | 3 real             | split, and the skeptic changed its scores on the business seat's point; settled                                                                                                                                                                                                                   | 50 s                 | $0.60                      |
| 4   | 3 real             | four options from the start; all ranked the same first; settled                                                                                                                                                                                                                                   | 50 s                 | $0.60                      |
| 5   | 2 real, 1 scripted | split; the business seat named its change; the last question; all took it; settled so changed                                                                                                                                                                                                     | 45 s                 | $0.55                      |
| 6   | planner + 3 real   | the planner opened it on a scope change its approver sent back, started the seats, closed it, tied the work to the decision                                                                                                                                                                       | 3 planner turns      | $3.80 planner, $0.60 seats |
| 7   | 5 real             | a security question at high stakes; all five ranked the same option first                                                                                                                                                                                                                         | 48 s                 | $0.95                      |
| 8   | 3 real             | after the changes below: the operator seat added an option and ranked it first, then changed its scores on the others' point; settled, with no command refused                                                                                                                                    | 53 s                 | $0.86                      |
| 9   | through T3 Code    | a lab team registered with a council: the watchdog started the planner, which opened the council on a scope change its approver had sent back, started three councillor threads, was woken as they finished and closed it; the approver then approved the task without sending its scope up again | 80 s for the council | $2.80 in all               |

What the runs showed, and what changed for it:

- **The seats agreed on something no option said.** In run 1 all three wrote, in their one reply, that they'd take
  the leading option with a cutoff, and the council had no way to settle on that: it went to the operator as a split.
  Now a seat names such a change in the debate (`--if-<letter> "…"`), and where every seat that differs names one for
  the option that leads, a last question is put: does each seat take it so changed? All do, none unsure, and the
  council settles on the option with its change (`settledOn`). One change a seat, one answer each, five minutes. Run 5
  did exactly that with real seats.
- **The guard refused every councillor while the machine was busy** (run 6, load 42 on 20 cores). A council waits
  twenty minutes for its first seat, and its teams are busiest when the machine is: it would have lapsed unweighed. A
  councillor runs no build, test or browser, so its role starts whatever the load (`LIGHT_ROLES`, `lib/load.ts`).
- **Seats found the limits by being refused.** An option at 81 characters, a reasoning at 608, an answer at 409: each
  cost a turn. Every command now says how much may be written where it's named, in words as well as characters.
- **The last opinion in was told to read reasoning "above" that hadn't been printed.** It now prints the others'
  reasoning, then what to do with it.
- **A seat's last message ran to a table**, addressed to "you". It wakes the planner and nothing else, so it's now one
  line: the seat, its first choice, its confidence.
- **A councillor could file a task.** It reads the graph (`a6g task show`, `list`) and nothing else of `a6g task`.
- **A decision the council settled said "decided by the planner"** in `a6g decision show`. It says who settled it.

Runs 1 to 8 stood in for T3 Code. Run 9 didn't: on the operator's word (2026-11-28) a lab team was registered from a
copy of this branch in a factory home of its own, with builders and reviewers limited to none so that nothing was
built, a budget of 15 dollars, and one task its approver had sent back as a change of scope. `a6g register` made its
`councillor` instance beside the others; the guard counted three councillors at work and refused nothing; T3 Code's
own message woke the planner as each member finished ("Delegated task … [completed]: Business seat: (c) …", which a
seat's one-line ending keeps short); and the task graph's export has the decision, dated, with the task it was
decided on and the one it led to. Not tried there: a council whose seats don't agree, the last question, and a
council on a team whose tasks are in MongoDB and on the web app.

## What the trials warranted

Status: built (2026-11-28), on the operator's word, with one thing they added: every seat reasons from first
principles, and a council that agrees so decides for them whatever a wrong call would cost. Each change the trials
suggested, weighed against what a council is for.

**What it's for.** To spare the operator a question without deciding worse than they would, and to make the questions
that do reach them quick to answer. When a council settles, its seats' agreement stands in for the operator. That is
worth something only where the right option was on the table, the seats knew what the operator knows, and their
agreement isn't one opinion given three times. The trials say:

- **The options are the weak point.** Much the same question settled unanimously on two different answers, by which
  options had been proposed and what had been decided before. A seat's own option ranked first in three of the four
  councils where one was added; the council where none was added agreed on what the others beat 80 to about 60.
- **What the seats don't know is said and not used.** Nearly every seat named something it couldn't check, in its
  prose.
- **Confidence carries no signal.** In about 25 opinions no seat said `low`, and nearly nine in ten said `medium`.

A question asked costs the operator a tap; a wrong settlement costs work built on it. So the bar is: settle only
where nothing the council can see for itself argues against it.

### Built

0. **Every seat reasons from first principles** (the operator's addition). Each seat has its own questions
   (`SEAT_FIRST`): down to what is true on its ground, up to what a right answer must do, and only then to the
   options. They're compiled into its rules and printed with its brief. An opinion says what it reasons from
   (`--from`, required) before how its first choice follows (`--why`), and the operator reads both beside its scores.
   The planner gets to its options the same way. And a council that agrees decides at high stakes as at low: the
   operator asked for exactly that, so no harder line was drawn there.
1. **The options get as much care as the scores.** The skeptic's turn at the options stops being optional thinking:
   it adds the option nobody listed (do less, do nothing yet, the same end another way) or says in a line why there
   is none (`--none --why "…"`, kept on the record). The other seats' instructions lose the sentence that says
   nothing is usually missing. The planner brings two or three options, not four, so two seats always have room under
   the cap of five (both real planners brought three).
2. **A seat can send it up.** `--theirs "<why>"` on an opinion or an answer in the debate: whatever my ranking,
   reasoning can't settle this one for the operator, because they have already decided this very question otherwise,
   or it turns on something only they can supply. One such seat and the council doesn't settle; the question reaches
   the operator with the ranking and that reason first, and no last question is put. It does what `low` confidence
   was meant to and never did. It's kept rare on purpose. The first real council run with it had two seats send a
   change of scope up because it departed from the brief, which every change of scope does, and which the operator
   has the council settle: so the rule says that isn't a reason, nor is a costly call, nor a brief and a direction
   that pull apart (the direction says what matters most; a seat reasons from it). The reason is required, shown to
   the operator and counted (6), so a seat that sends everything up is seen.
3. **What a seat couldn't check, said once.** `--unknown "<the one thing>"`, optional. It doesn't stop a council
   settling (something that would change the seat's choice is what `--theirs` is for). The close lists the unknowns
   for the planner, to raise what only the operator knows as a block tied to the decision, and the pages show them
   with the question or the decision. Both real planners did this from the seats' prose; it shouldn't depend on that.
4. **Close behind is said, not a bar.** Planned as a bar: a council whose seats all rank one option first while
   another is within 10 points would go to the operator. The reruns below took that back. It sent two unanimous
   councils of eight to the operator for a point's difference a seat, on a question that got the same answer six
   times in six, and the operator had asked for an agreed answer to be decided. So a settlement with another option
   within 10 points says so ("(a) was close behind, 80 to 70"), where whoever reviews it sees it.
5. **An overturn tightens it.** Once the operator overturns a decision a council settled, councils on that topic only
   advise ("you overturned d7") until the operator sets that topic again (the agreement's form, or
   `a6g agreement <team> --council <topic>`, recorded even where nothing else changed). It never loosens by itself.
   No run tested it: nothing was overturned. The reason is the principle: the operator's review is the only measure
   of whether a settlement was right, and the council should answer to it.
6. **The council's own numbers.** With the last 30 days (`a6g agreement <team>`, the agreement's page): councils held,
   settled, sent to the operator, sent up by a seat, and settled then overturned. Without them the next change to
   these rules is a guess.

### Weighed, and left

- **Shorter windows.** They only run out when a seat is missing; in every run the phases ended as soon as each seat
  had its turn. Shorter ones would cut off a seat that reads for a few minutes on a real repository, which costs a
  small council its quorum. The one stall the trials found (the guard on a busy machine) is fixed.
- **Slimmer rules for councillors.** Measured: the factory's compiled rules are about 5,000 of the 43,000 tokens a
  councillor carries. The rest is Claude Code's own.
- **Closing by itself.** It wouldn't save the planner's wake-ups, which T3 Code sends as each member finishes whoever
  closes, and it would take the lead planner's line out of the result. Most of what the planner cost in the trials
  was its ordinary work, not the council.
- **A harder line at high stakes.** The operator said no: where its seats agree on an answer reasoned from first
  principles, the council decides for them, whatever the stakes. 2, 4 and 5 hold at every level of stakes.
- **Another model for one seat.** A seat's model is its role's, so this needs settings and a guard rule of its own.
  Tried first as an experiment in the next real run: the skeptic on another model for five councils, compared.

### The reruns

Eight more real councils with all of this in place (three seats each; the skeptic on another model in two):

- **The same question six times.** The skeptic added the option nobody had listed all six times (before: about one
  council in two), and every council came to the same answer. Five settled on it outright; in the sixth the business
  seat ranked another first, named its one change, and all three took the option so changed in the last question.
- **What couldn't be checked** was named by all 24 seats (the shop's hours, mostly), and handed to the planner.
- **Sending it up:** two seats of three in the first try, because the change of scope departed from the brief; none
  of 24 once the rule said that isn't a reason. No run put a case where it should be used, so that it's used when it
  should be is still unseen.
- **A question that pushed against a decision the operator had recorded** (pay when ordering, against "pay at the
  counter"): in both councils the seats kept the decision as ground and added options that kept it. One agreed on
  such an option; the other split two to one and went to the operator.
- **The skeptic on another model:** the same option, the same answer. Nothing to choose between them on this question.
- **Cost:** about 95 cents a council of three, up from 60: each seat writes more.
- **Once more through T3 Code,** on the lab team from a new copy of the branch: the planner opened a council on a second
  change of scope its approver had sent back, three councillors gave their ground, their scores and what they couldn't
  check, the skeptic said why it added nothing, and it settled; the planner tied the task to the decision. The
  machine was at a load of 49 to 65 on 20 cores: the guard held the approver back, as it should, and started the
  three councillors, which is what `LIGHT_ROLES` is for.

Also fixed on the way: two closes at the same instant could each have recorded the decision. A close that finds its
council marked settled a moment ago now waits for the other to finish, and finishes an interrupted one only after.

## Review

An independent review of the first build (2026-11-28) found, and this build fixes:

- A council could settle after the operator had answered or approved, once the task had left `question`; an advisory
  council on an escalation could put approved work back to them; and one opened on a proposal could be laid over an
  escalation the approver made meanwhile. Now `overtaken()` reads the task as it stands at the close, and the council
  stands down.
- Whether a council only advised hung on who had raised the question last, which `a6g task ask` and a second council on
  another topic could change. Now any question in the inbox is advised on, a second council inherits what the first
  didn't settle, and none opens over a question a council already put to the operator.
- The agreement was read only when a council opened. It's read again at the close.
- A council on a task since rejected couldn't be closed, and held every other question behind it ("one at a time").
- Two closes at once recorded the decision twice. The council is now marked closed first, so one close wins; a close
  that stops before the record is written finishes when run again.
- `a6g task ask`, and a block raised with a recommendation, could replace what a council had asked.
- A member arriving after the council had waited out its time started it again.
- Smaller: options in a non-Latin script all counted as the same; "4.9" was read as 4; a refusal named the wrong
  seats; a councillor could read the others' scores with `a6g council show` or a task's JSON before giving its own; a
  question with five options couldn't get its advisory council; an option could arrive after a seat had scored, on a
  machine whose clock ran behind.

## What a team needs

`"councillor": {}` in `roles` (team.json), then `a6g register` (or `a6g upgrade <team>` from an older release), which
makes the role's T3 instance, and `a6g rotate <team>` so the planner starts on the new rules. Without the role nothing
changes: questions are raised as before.

A question already with the operator when the team gets its council is listed in the planner's context as not yet
weighed, and the planner opens an advisory council on it.

## Guarded questions, and deciding last (0.8.31)

Three questions reached an operator in one evening that the team had already worked out: every seat agreed, and the
operator took the recommendation. Each was forced by a gate that read a label, before anything the team had found:

- a request screened risky passed its verdict to every task made of it, the part the screen itself called harmless
  included;
- "work screened risky is the operator's to approve" sent a proposal up though the team's choice was not to build it;
- "privacy is always the operator's" asked whatever the seats found.

So the gates now read what the chosen option does, and are read last.

**A screen for each task.** A risky request's tasks each say what that task alone would need (`a6g task add
--request rN --screen clear|risky --screen-note`). A clear request still passes its screen on.

**Guarded, not always asked.** Privacy and the team's rules (Article 3), and what the approver sends up under an
approval rule, are the operator's wherever the choice moves what they guard (`GUARDS` in `lib/tasks/council.ts`). A
council on one may settle it, but agreement isn't enough: every seat that sat must also have said what its first
choice rests on. `--keeps`: it moves none of what's guarded, with what stays as it is. `--follows`: it's what a
principle the operator confirmed says. The close works it out (`heldWhy`): a seat without either, a choice taken only
as changed in the last question, or the option that builds work only the operator approves (`theirBuild`), and the
question is theirs, with the reason on it ("the risk seat didn't find that (b) keeps what the operator guards").
Under a hands-on agreement, after an overturn on the topic, and on the direction, the council only advises, as before.

**Two levels past hands-off (0.8.32).** An operator who took the team's recommendation on most of what it asked
wanted to be asked less, by a setting of their own for each team: a slider. The agreement's level became that
slider: five stops, each asking about one kind of question fewer than the one before (`REACH` in
`lib/tasks/agreement.ts`, which the web app's slider and the Agreement page's table are drawn from). The first three
are the levels there were. The two new ones move two lines of this document, and nothing else:

- `yours-only` (`leadDecides`): a council that didn't agree is settled at the close on the option its ranking puts
  first, `Outcome.led` saying why it could be. It's recorded and flagged like any settlement. Never a guarded
  question: what the operator guards is settled by seats that agree, or by them. And a ranking is one at least half
  the seats made, with no seat saying the question is the operator's: a council nobody came to has weighed nothing,
  and a seat that says "they ruled on this" is usually right. At `on-its-own` neither holds (`whatever`): the
  operator has said nothing is to come back.
- `on-its-own` (`releases`): what Article 3 keeps the operator's is the team's. `settlesUnder` returns `released`
  (the words for what was theirs) in place of `guarded` or `advises` for privacy, rules and direction, and
  `a6g council open` does the same for what the approver sent up under an approval rule: no seat has to say what its
  choice keeps, and the option that builds the work can win (`releasedBuild`), but only by seats that agree: the
  lead never decides to build work only the operator approves (a split, a tie or an empty council on that option is
  raised, `Outcome.held` saying why), since the planner made the proposal. When the seats did agree, the approver may
  approve the task (`settledToBuild` in `lib/tasks/model.ts`, read off the council's own record; `decide` checks it
  still stands: the level still releases, the decision isn't overturned, and the task wasn't screened, scored or
  edited since). On a team with no council the planner decides a question on a released topic and it's flagged
  (`route` returns "tell"), until the operator overturns one on that topic (`overturnedOn`); work only they approve
  stays theirs there.

What no level moves: a direction proposal (its council advises at every level), a topic the operator set to always
ask, the tightening after an overturn, and what only the operator holds, which was never a judgment to route. The
agreement is read again at the close, so a level lowered while a council sat takes the question back.

On work only the operator approves, "which choice builds it" is the approver's word (`--builds <letter>`), and the
council can only go by it. So it settles only a choice the approver put that isn't that one: an option a seat added
may be the same work in another shape, and reaches the operator; and where the approver marked none (`--builds
none`), the council only advises. Work made of a stakeholder's words that the approver sends up on its own call is
held the same way: every such task carries the planner's own screen now, the approver sending one up is the check on
that screen, and the team doesn't then settle on building it.

**The approver's send-up waits for the council.** On a team with a council `a6g task escalate` no longer makes a
question. The task waits as `researching` with what was sent up on it (`Task.sentUp`: the headline, the options and
what each does to the task, the recommendation, the rule), the planner's context lists it, and `a6g council open`
takes all of it as sent: the approver's options (the planner brings its own only where the approver gave fewer than
two) and the approver's topic, which the command asks for, since what's guarded is told from it. The planner can't
move a sent-up task before its council has closed, and can't decide it alone whatever the agreement would make of the
question as its own: the approver is the check on the planner's proposals. The close settles it or raises it,
carrying `--builds` and `--drops` through wherever the council weighed the asker's own options (with other options a
letter would name another one, so they're dropped), so the operator's yes still approves the work there and then. Nothing reaches the operator before that close: it's the one
place where what's asked of them is decided, with the approver's case, the business lead's read and every seat's
reasoning in front of it. (An advising council used to drop `--builds` and `--drops` from the question it rewrote;
that's fixed with it.)

**Principles.** A question carries the principle that would settle it and others like it (`--principle`), and the
operator's answer may confirm it: a tick beside the recommendation on the web app, `a6g task answer <id>
--recommended --principle`, or their own words. It's kept on the answer (`Note.principle`), named for its task (p41),
listed in the planner's context and every seat's brief, and in force until the operator withdraws it or overturns a
decision that followed it (`lib/tasks/principles.ts`). That is the learning: the operator corrects an abstraction
once, not each case, and their review is the measure of whether it was read right.

What this doesn't do: it doesn't let the agreement set privacy to "never asked", it doesn't settle anything on a
team with no council, and it doesn't judge whether a seat's `--keeps` is true. The seats are independent and say so
in writing, every settlement is flagged for review with each seat's words, and one overturn stops the council
settling that topic until the operator sets the agreement again.

## What it costs

Three or five members a question, each a short read-only session: a brief, a few minutes of looking, two or three
commands. The working agreement already decides how many questions are asked at all; a `hands-off` team convenes a
council rarely.

## Known limits

- A member names its own seat, and nothing ties a seat to one thread: a member that broke its rules could speak for
  another seat. The guard is a seatbelt, not a sandbox (Part IV).
- The seats and their weights are the factory's, the same for every team. A team can't yet add a seat of its own (a
  clinician, a lawyer).
- A council settles by unanimity of first choices. What it learns from the operator's reviews is coarse: an overturn
  stops it settling that topic, and ends any principle the decision followed. It doesn't yet propose the narrower
  principle by itself; the planner does, with the next question like it.
- Whether a choice "moves nothing the operator guards" is each seat's own finding, written down and reviewed after.
  Nothing checks it against the diff the task later produces.
- `a6g serve`'s local page shows each option's score and who ranked it first, not each seat's reasoning
  (`a6g council show <task>` has it).
