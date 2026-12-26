# Anything Factory

Anything Factory provisions a software engineering team of Claude Code agents in any code repository, fast. You give
as much direction as the project needs. A planner then runs builders, testers, a scaffolder, a reviewer, a UX
specialist, an approver and an innovator (and a security reviewer, where the app has sign-in, payments or an API of
its own), until a checkable finish line holds or, for open-ended work, cycle after cycle. The team contacts you only
when the work is done or a cycle closes, or when a decision would change the outcome a lot.

It's built on [T3 Code](https://github.com/pingdotgg/t3code), which runs the agents' threads, gives each one its own
worktree, and wakes the planner when a member finishes. Claude Code is each agent. Anything Factory adds the roles, the
rules that hold them (enforced by hooks and scripts, not just prompts), the merge queue, the finish line, a
watchdog that keeps teams alive, and measurement. [CONSTITUTION.md](CONSTITUTION.md) is its purpose, principles and
the articles every agent works under.

## Quick start

```bash
git clone https://github.com/Erik-Koning/Anything-Factory && cd Anything-Factory
npm install && node bin/a6g.ts self-install     # installs ~/.a6g and links `a6g` into ~/.local/bin (keep that on PATH)
a6g doctor                                       # tools, T3 Code's version and contract, the watchdog

a6g init ~/code/my-app                           # detect, make the team's checkout, then interview you
```

`init` does the following:

1. Detects what it can about the repository: its scripts, what CI runs, its tests and UI, and every way it can
   reach outside the machine (deploy targets, hosted databases, publishing, payments).
2. Makes the team's own checkout beside yours (`~/code/my-app-a6g`, on a new branch `a6g/next`).
3. Writes a draft `.a6g/`, pinned to the factory version that wrote it.
4. Opens the **setup agent**. It asks you only what it couldn't detect: the goal, how done is proven, the team,
   a budget, branches, the board, data, contact, taste, and which policies to unlock. The budget goes into the
   brief as guidance for the planner, and `a6g budget` holds the team to it (the command is yours to run: the
   setup agent tells you the line). It finishes `.a6g/`, commits it on the integration branch (members' worktrees
   are made from it), and proves it with `a6g check --run`. If you say so, it registers and starts the team.

`a6g init --no-interview` writes the draft only, and prints the same steps for you to do by hand.

**A new project.** Where nothing is built yet, say what you want made and `init` drafts a team that starts with the
foundation. The setup agent asks what you've already fixed (a host, a database, a language) and proposes the rest
from what the product needs; the scaffolder completes it, builds a skeleton that runs end to end with its checks,
and writes the design down in `docs/architecture.md`: each choice, why, what else was weighed, what it costs to run
and how it's changed later. Then the team **checks the design with you** and builds no feature until you've agreed
it (`operator.designCheckIn`). If you're not technical, it doesn't ask: it takes the safer choice each time, records
it, and comes to you only about the product, what it may cost and the accounts it needs (`operator.technical`,
which the setup agent works out without asking; `a6g init --non-technical` says it outright). The interview runs on
Fable; `--model` names another.

To watch a team:

```bash
a6g teams                  # every team on this Mac, its version, and whether it's active, pausing, paused or complete
a6g status                 # each team: planner, members running, its environment, what it spent, what's drained
a6g metrics --team my-app  # agents, runs, model requests, tokens and time per role
a6g metrics --quality --team my-app --since 2026-03-01   # how the merged work went (below)
a6g metrics --spend --team my-app --since 2026-12-01     # where every dollar went: by member, task and reason
a6g pause my-app           # and a6g resume my-app; a6g rotate my-app for a fresh planner
```

When work is ready and nobody has been started for a quarter of an hour, `a6g status` says so on a line of its own, and
the overview and the board do for whoever runs the team: the worst of what holds it (Claude out of reach, a subscription
used up, the budget, a task that has had its tries, a start that fails, a drain, a restart of the planner you asked for,
this Mac's load, the planner, who starts its members and hasn't, or every place taken), and what you can do about it.

What a team spends is counted from its agents' Claude transcripts each watchdog run: tokens by day, role, model and
what they were for, priced at the API-equivalent rate (`lib/prices.ts`; on a subscription, how fast it uses your
limits). `a6g status` shows today, this week and in all; the web app adds each day and the costliest journeys and tasks.

Every dollar is a member's (its role) and a task's or, when it had none, a reason's (`lib/attribution.ts`). A builder
or tester on a task's branch works for that task. The rest work in the team's checkout on the integration branch,
where the branch says nothing, so the message that opened each turn says it: the planner's tick, a member's report
on its task, the merge queue's word on a branch, a reviewer's "Review task 142 on branch …", the approver's
proposals. The planner and the approver also go from task to task within a turn, so the task each turns to with a
command (`a6g task approve 142`, `git diff …a6g/b142-…`) is the one the requests from there are for; any other role
works for what its turn opened with, so a reviewer reading a related task still reviews its own. With no task, the
reason: routine check-ins, starting up, catching up after a context filled, minding members, your messages, idea
passes, page audits, the environment, and so on. `a6g metrics --spend [--since <day>] [--until <day>] [--json]` shows
it by member (each member's dollars by task and reason), the costliest tasks by member, and what had no task by
reason; the web app's **Where it went** page shows the same. Days counted before 0.8.35 are counted again from the
transcripts on the first run after the upgrade, for the 27 days Claude Code still keeps them all; older days keep
their rows, which say only the role and the branch's task.

**Spending that goes nowhere is stopped** (`lib/loops.ts`). Work that costs and moves forward is the budget's to
limit, however much it costs; work that costs without moving is a loop (a member failing the same way each time, a
review sent back on the same point, agents talking past each other). The watchdog stops approved work (a task
approved, being built or in review) that has spent $25 since it last moved forward (a new commit handed in, a review
passed, a move to a later status; counted from the hour after it, so nothing spent before the step counts) while its
history
shows a loop: sent back, let go by its member and taken up again, handed in again at a commit it was handed in at
before, or notes going back and forth between two members; or $50 with nothing in its history at all (one member
spinning). It's raised to you as a question, its claim let go so no member keeps it, the planner told to leave it:
"try it again" approves it back to work as it is, "drop it" rejects it, and an answer in your own words goes to the
planner. The team is paused after $60 with nothing moving anywhere (no task moved forward, none added, nothing raised
to you), counted from your last resume at the earliest. Journeys, direction proposals, what isn't approved yet (the
approver's and the council's to weigh), finished work and what already waits on you are never stopped. The limits go with the budget: `a6g budget my-app --loop-task 35 --loop-team 100` (dollars), `off`
turns one off and `default` gives it back to the factory's.

How the merged work went is `a6g metrics --quality [--since <time>] [--until <time>] [--json]`, read from what the
factory records anyway (each task's history, what the check after merges filed, the suite's recorded runs, the spend
on each task's branch), so no agent reports any of it:

- **Merged:** the tasks the merge queue merged in the period, by kind. A task counts once, at its last merge.
- **Reviews passed first time:** of the merged tasks a review approved, the share that never had a round of changes
  (a reviewer's, or the security reviewer's issues).
- **Found after merge:** the failures the check after merges filed in the period (a page, a test, who a page is
  served to, the app down), per merged task, and how many of them the planner has rejected since. The harness's gaps,
  package advisories and findings about the checks themselves (a suite that didn't run, a flaky test, fewer tests) are
  counted apart: no merge broke those.
- **Journeys proven:** of the team's journeys, those whose tagged tests all passed in the newest recorded run of the
  suite.
- **Flaky tests:** the tests that passed only on a retry in the period's recorded runs (the last 20 runs are kept).
- **Cost per merged task:** what was spent on the merged tasks, on any day (their branches, and since 0.8.35 their
  reviews and the planner's and approver's turns on them too), at the API-equivalent rate and as the watchdog last
  counted it, beside all the team spent in the period.
- **Claimed to merged:** the median time from a task's first claim to its merge.

A number that can't be known says so, and why, rather than read 0: the suite's runs are kept on the team's lead
machine, so journeys and flaky tests are known there. A date alone is its first moment in UTC, so `--until 2026-04-01`
takes in all of March. The numbers need the task graph: a team on a GitHub board is told so.

To hold a team to a budget: `a6g budget my-app --daily 40 --weekly 200 --total 1500` (dollars, API-equivalent; a limit
left out keeps its value, 0 removes it; `a6g budget my-app` shows them). Or as shares of a Claude subscription:
`a6g budget my-app --weekly 60% --total 300%`, where 100% is one subscription's weekly limit and more is more than one
subscription's worth. The watchdog reads each subscription's usage every quarter hour, from Claude Code's own usage
report (`claude -p /usage`, a local command that uses nothing), and with what the Mac used that week, every session's,
works out what one subscription's week comes to in API-equivalent dollars; `a6g subscriptions` shows it. Until there's
a reading with 5% of the week used, a budget in shares isn't checked, and says so. At 80% of a limit you're warned, once
per day, week or budget; at 100% the team pauses after the work under way, with the report; at 110% it pauses now.
Resume it and the budget leaves that limit alone for the rest of its day or week (for the total, until you change the
budget): you chose to carry on. With `--auto-resume`, a team only the daily or weekly budget paused starts again when
the next day or week does, and you and the planner are told when that will be. With it, changing the budget so that
nothing is over (raising the total too) starts the team again at the watchdog's next run; without it, the team stays
paused until `a6g resume`. `a6g start` never lifts a pause; `a6g resume` does. With the task graph out of reach,
`a6g pause` still stops the team on this machine, and on a worker machine pause and resume are that machine's alone.

### Code does the routine

A planner is an agent, and much of its day is what a rule could settle: starting a reviewer when work is handed in,
queueing a merge once it's approved, starting the next builder. The factory's own code can do those instead, and the
planner is left with what takes judgment. **It's off until you turn it on**, and until then a team works as it always has.
Every approval a merge needs is still needed, and code keeps to the team's limits, budget and pauses.

Turn it on a step at a time:

```bash
a6g handoffs my-app              # who does each hand-off now, and what to do next
a6g handoffs try my-app flow     # play the team's own history back against the flow pack; it changes nothing
a6g handoffs use my-app flow     # start from that pack, in shadow: code only writes down what it would do
a6g dispatch report my-app       # after some days: how often the team did the same, and how much later
a6g handoffs mode my-app half    # code takes the odd-numbered tasks, so the report compares the two halves
a6g handoffs mode my-app on      # code takes them all
a6g handoffs mode my-app off     # the planner takes everything back; so does a6g handoffs back, a step at a time
```

Commit `.a6g/handoffs.json` after each change. On the web app it's the same under a team's Settings, **Who does each
hand-off**, where the team's Mac commits it for you. `a6g dispatch my-app` shows what code did and what it waits on. The
other packs, your own checks and work set off by time are in [docs/team.md](docs/team.md#who-does-each-hand-off-a6ghandoffsjson).

### Teams on several subscriptions

Each subscription is a Claude Code login in a config folder of its own (`CLAUDE_CONFIG_DIR`, as Claude Code's docs say
for several accounts); this Mac's own login (`~/.claude`) is `default`. A team's roles run on one through T3 Code's own
setting for it (each instance's `homePath`), so the factory never touches the login itself:

```bash
a6g subscriptions add b                                 # a folder of a6g's for it (~/.a6g/logins/b), signed in here, once
a6g subscriptions use app default,b                     # app runs on default, and on b when default closes
a6g subscriptions use site b,default                    # site the other way round
a6g subscriptions use app b --role builder              # or one role on a list of its own
a6g subscriptions limit default --weekly 85%            # keep 15% of default's week for yourself
a6g subscriptions limit all --weekly 170%               # the two weeks added up
a6g budget site --account b --weekly 40%                # site may take 40% of b's week, then it moves to default
```

A subscription closes at your limit for it, at the limit across all of them, once its week or five hours are used up
(until it resets), or for one team at that team's own budget on it (`a6g budget --account`, in the budget's unit). The
watchdog reads each one every quarter hour, every five minutes when one is near a limit, and keeps every role on the
first open subscription in its list. A role moves only when nothing of it is at work, since T3 Code would resume a
session under the new login, where it isn't: a member role once its members at work finish (none of it starts in
between, which is soon: each does one task), and the planner once it's idle with no member running, when its thread
is retired and a fresh one starts on the new subscription at the next run. A role goes back up its list once the
earlier subscription is five points under its limits. A role none is open to waits: the guard starts none of its
members, a waiting planner gets no ticks and keeps its messages for when it can work, the roles still open carry on,
and it picks up by itself when one opens. A subscription that has used up Fable's own weekly limit stays open: its roles
on Fable run on Opus there until that limit resets (a planner thread on Fable restarts on Opus once it's free, and on
Fable again after). Another model's own limit (Opus's), or Fable's with Opus used up too, has nothing to run on instead:
it closes that subscription to the roles on it until it resets. You're told of every move and wait; `a6g subscriptions` shows each one's usage, limits and
the teams on it, and `a6g status` each team's. On the web app, **Subscriptions** shows every linked Mac's: how much of
each window is left (the five hours, the week, a model's own week, extra usage), how fast it's going against the
window, and where the teams stop; and what each used over the last day, week, 30 or 90 days, in API-equivalent dollars
and tokens, by subscription and by model, every session on the Mac counted. A team's spend is counted on the subscription each request ran on, and
a budget in percent counts each against that subscription's own week.

When Claude turns a request away at a subscription's limit, that subscription closes at once, whatever its last reading
said, until the limit resets or a later reading shows room. When its usage can't be read, `a6g subscriptions` says why
and since when; after an hour you're told, and again when it's back. Meanwhile your limits on its week go by an estimate:
its last reading and what this machine used on it since, or, once its week has reset, what it used since then.

Claude can also be out of reach: its API down or overloaded, a login it refuses, or requests it turns away for a moment.
A member that ends on that, or at a limit, isn't counted as a try at its task while that holds the next one; one alone,
which holds nothing, is. Two of them within ten minutes hold every start on that subscription, and one start tries it
again after five minutes, then ten, then every twenty, until Claude answers. The board and `a6g status` say so while it
lasts, and you're told once it has lasted a quarter of an hour, and when it's over.

Each subscription keeps the Claude account it was added with (one added before this version, the account its first
reading finds). `default` is the one a sign-in anywhere on this Mac moves (`/login` in any Claude Code session), and a
folder of yours is moved by signing in there; a folder of a6g's (`a6g subscriptions add` without `--config-dir`) only by
`a6g subscriptions signin`. Signed in to another account since, a subscription is held: its teams' roles move on down
their list or wait, and its usage isn't read, since that report would be the other account's; `a6g subscriptions`,
`a6g doctor` and the web app say so. `a6g subscriptions signin b` signs it in to its own account again (Claude Code's
browser sign-in, its address filled in), and it runs again at the watchdog's next reading; `--switch` makes the account
it's signed in to its own.

The choice is each machine's: name the same login the same on every Mac, and a worker runs its builders on its own
list. The limits read each subscription's own usage, so they hold wherever it's used; what a week comes to in dollars
counts what the reading Mac used, so for a subscription used on two Macs it's an underestimate.

Within a budget, the planner paces its starts so that what it starts can finish. Every wake it's told what a size unit
of finished work has cost the team (S 1, M 2, L 4, XL 8; all of its spending over the work it finished, so review and
planning are in it), what the work under way still needs, and what the budget's tightest limit leaves. From that it
starts only the next tasks in order that fit, and the guard refuses more new builders or testers than that, counting
starts rather than heads. Work sent back to its own branch goes back whatever the budget leaves, and a task bigger than
a day's or a week's limit could ever pay for is to be split, not waited for. `a6g task pace` works it out again
mid-turn. Builders claim in order: blockers, then majors, then journeys already under way, then
priority, with work other tasks wait on (`--after`) going before what waits on it.

With an innovator on the team (`"innovator": {"limit": 1}`), the planner keeps ideas coming. It starts one whenever
fewer than five features are queued and not yet started (`roles.innovator.minQueue`), and whenever it wants ideas on
something. The innovator researches users' problems, feedback, the market and competitors, UX blind spots and UI
improvements. It files its best ideas, at most five a pass, each with its evidence and a suggested score on the
team's matrix in the description. The planner checks the evidence and records the score that counts.

A team can finish whole journeys, not only tasks (`a6g init --whole-journeys`, or `"journeys": {"whole": true}`; off
unless you ask). Each journey keeps a record of who is in it, every state it can be in, and what each person sees, can do next and is told.
Every member reads it once before it's built. Once it is, a **walker** told only who they are and what they want uses it
in a real browser, and then the rest of the panel does, each with one question, before it counts as done. An
**architect** says what new work builds on before anyone starts it. [How it works](docs/team.md#whole-journeys).

A team can also have a business lead (`"business-lead": {"limit": 1}`), its business, marketing and growth voice,
which the planner consults for ideas, planning and each feature. It helps set the direction and the feature strategy,
mostly what gets built and never how: on each feature it notes who it's for, how people will hear of it, the number
that would show it worked and what it could grow into. Nothing waits for its read, and how a thing is built (how far
a solution reaches, refactors, tests) stays the tech side's call. It ranks the plan at each cycle's start, and its growth passes (onboarding, channels and partners, the words on
public pages, how the product pays) alternate with the innovator's when ideas run low. It builds nothing, sends
nothing outside the team, and leaves money to you.

A team can have a council too (`"councillor": {}`). A question the working agreement would bring to you is weighed
first by three or five members, each from one seat: the people who use the product, your own intent, the business,
engineering, risk, the experience, and a skeptic. Each reasons from first principles on its own ground: down to what
is true (what it checked, what you wrote, what binds), up to what a right answer must do, and only then to the
options. It says what it reasons from, and you read that beside its scores. The planner brings the options it sees; each seat may add one it
finds missing, then scores every option on its own, and where they don't agree they read each other once and revise
or hold. A seat may also say what one change would make another option its first choice; where every seat that
differs names one for the option that leads, each is asked once whether it takes it so changed. If every seat ranks
the same option first (or takes it so changed), none unsure, and no seat saying the question is yours whatever its
ranking, the question is decided and flagged for you to review under Decided for you,
whatever a wrong call would cost. Overturn one, and the council only advises on that topic until you leave it to the
council again. Otherwise it reaches Waiting on you with each option's score, and an icon beside each
that opens what every seat scored it and why. The direction, and a topic your agreement always asks about, reach
you whatever the council finds. A change of scope is left
to the council unless you keep it yours: never the planner's alone, settled only when every seat agrees.

Privacy, the team's own rules, and work only you may approve (screened risky, a stakeholder's words, over the team's
size) are guarded: yours wherever the choice moves what you guard. A council that agrees settles such a question,
flagged for your review, only when every seat also found, on its own, that its choice moves none of it (no more about
a person collected, shown, moved or kept; nobody given access; no check loosened; nothing promised outside the team;
no money; nothing that can't be undone), or is what a principle you confirmed says. One seat that didn't, and it's
yours, with what the seats found; so is the option that builds work only you approve, always. So what you're asked
depends on what the team's choice would do, not on what the question is about: "not yet, count first" is the team's
to settle, and "open it up" is yours. Nothing reaches you before the council's close: what the approver would send
up waits on its task for the planner, the council weighs it with the approver's case, and the close, the last step,
with everything the team has said in front of it, settles it or raises it. Under a hands-on agreement the council only
advises on all of these, and on a team with no council they're asked as before.

A question can carry the principle that would settle it and others like it, in a line, as the team reads it out of
what you've already said. Tick "Decide ones like this yourselves from now on" beside your answer (or `a6g task answer
<id> --recommended --principle`, or `--principle "<in your words>"`) and it's in force: seats rest their choice on
it, and the next question it covers is settled and flagged instead of asked. Your principles are on the Agreement
page and in `a6g principle list`; withdraw one there, or overturn a decision that followed it, and the team stops
deciding by it. The limits
are fixed: five options at most, a few hundred characters a seat, about half an hour, one debate round, two councils
a task ([the plan](docs/plans/council.md)).

What a team decides in your place is part of its task graph. Each decision it flagged for you, and every one its
council settled, is drawn as a team decision with the day it was made, before the task it was decided on and the
work that followed from it. The planner ties that work to the decision (`a6g task add "…" --decision d7`), so you can
read back when a call was made, what came after it, and why a task exists.

When a team has capacity it also proposes where the product goes next, as one decision for you: a **scope increase**
(the direction stays, and the product takes on more: a journey, a kind of user, a channel) or a **direction change**
(what it's for, who it serves first, what matters most). It's due when the ideas within the direction run thin, after
a few cycles (the latest with a journey done), or after a day with nothing to build; at most one a week, one at a
time, and only when you ask on a team with a finish line. The innovator drafts it from what's built, used and said;
the business lead reads it; the council weighs it and only advises, since the direction is yours. It's then on every
page of the team (the compass at the top right) until you answer: the direction today beside the proposed wording,
why now, the opportunities and the risks (first, what the current plan loses), the first journeys and the cost. Accept
it (edited, if you like), its smaller step, not now, or no. What you accept is in force at once, and `a6g direction
done` writes it into `.a6g/direction.md` in your words: no agent ever edits that file. `a6g direction ask my-app`
asks for one; `a6g agreement my-app --direction on|asked|off` sets how often ([the plan](docs/plans/direction-proposals.md)).

To stop a team gracefully, let what it's doing finish first: `a6g pause my-app --after tasks` lets the work under way
(being built, in review, sent back for changes) finish and merge while nothing new is claimed; `--after journeys` lets
the journeys under way (or `--journeys 3,7`) finish, their verification and polish included. Once nothing in it can
move, the team pauses and you get a report (email, and the web app): what was done, each journey, what waits for you.
It stays paused until `a6g resume my-app --note "…"`, whose note goes to the planner as your feedback. The web app's
team page does the same for admins (Stop, Pause… and Resume beside the team's name), at once; the watchdog applies it
within a minute. Under ⋯ there: restart the planner or the environment, upgrade the factory, wake the team, or delete it
(its name typed and an authenticator code): its lead's watchdog runs each as a job of its own (`a6g act`).

A stop lets members already at work finish their turn. For an emergency, `a6g pause my-app --interrupt` (the web app's
Stop and interrupt…, after a dialog) doesn't wait: the team stops, and every member at work and the planner's current
turn are interrupted at once, as T3 Code's own Stop button does, through its server. Only the team's own threads: its
members, its planner, and on a worker machine its builders (that Mac's watchdog interrupts them within a few minutes);
never your own sessions or another team's. Nothing starts again until you resume the team. What a member hadn't
committed is left in its worktree; the planner hears with the resume what was interrupted, and starts that work again
from its last commit. The web app's Controls say what it stopped.

A pause of yours stays until you resume the team, even one you made because its subscription had run out. To have it
start again by itself then, pause it with `--until-reset` (a tick in the web app's Pause dialog; for a team stopped
already, `a6g pause my-app --until-reset` again, or ⋯ → Resume when its usage limit resets): the watchdog resumes the
team once the limit it waits on has reset, and tells you and the planner. That's the reset of the week or the five
hours that closed its subscriptions, the first of them to open again. With none closed as the readings stand (a limit
reached since the last one, or a pause ahead of it), it's the limit nearest its end, and a reading within half an hour
that finds another one reached, resetting sooner, takes its place. `a6g status`, the pause itself and the web app's
Controls say when that is and which limit. `a6g pause my-app` without the flag (⋯ → Keep it paused until I resume it)
takes it back. It needs a reading: a team on this Mac's own login when that isn't a listed subscription has none, and
stays paused. And a team its budget paused too waits for the budget, or for you.

You can also watch a team in the T3 Code window: one planner thread, with a child thread per member.

### What it asks you, and what it decides for you

How readily a team checks in with you is its **working agreement**, which is yours to set and to change while the
team runs:

```bash
a6g agreement my-app                                   # the one in force, how it has gone, and every earlier version
a6g agreement my-app --level hands-on                  # or balanced (the default), hands-off, yours-only, on-its-own
a6g agreement my-app --ask cost --never design         # topics always asked, and never asked
a6g agreement my-app --council scope                   # left to the team's council (the default for scope)
a6g agreement my-app --notes "I'm away until Monday: batch everything. Never add a dependency without asking."
a6g agreement my-app --messages digest --every 2h      # how often a message may reach you (or priority, or team)
```

The planner judges every question it can't settle by looking it up three ways: its topic, what a wrong call would
cost (low: a revert undoes it; high: it reaches users, data or money before you'd see it), and how sure it is of
what you'd choose. The agreement turns those into what happens:

| `balanced`  | sure   | derived | unsure |     | `hands-on` | sure   | derived | unsure |     | `hands-off` | sure   | derived | unsure |
| ----------- | ------ | ------- | ------ | --- | ---------- | ------ | ------- | ------ | --- | ----------- | ------ | ------- | ------ |
| low stakes  | decide | decide  | decide |     | low        | decide | decide  | tell   |     | low         | decide | decide  | decide |
| medium      | decide | decide  | tell   |     | medium     | decide | tell    | ask    |     | medium      | decide | decide  | decide |
| high stakes | tell   | tell    | ask    |     | high       | tell   | ask     | ask    |     | high        | decide | tell    | tell   |

The level is a slider of five stops on the team's Agreement page, and each stop asks you about one kind of question
fewer than the one before it. The two past `hands-off` grade a question as it does (the third table):

| What reaches you                                                    | `hands-on` | `balanced` | `hands-off` | `yours-only` | `on-its-own` |
| ------------------------------------------------------------------- | ---------- | ---------- | ----------- | ------------ | ------------ |
| A call that matters, when the team is fairly sure what you'd choose | asks       | decides    | decides     | decides      | decides      |
| A costly call, when two options still fit                           | asks       | asks       | decides     | decides      | decides      |
| A question its council didn't agree on                              | asks       | asks       | asks        | decides      | decides      |
| Privacy, its rules or work only you approve, moving what you guard  | asks       | asks       | asks        | asks         | decides      |
| A question about where the product goes                             | asks       | asks       | asks        | asks         | decides      |

At `yours-only` the lead planner decides where the council didn't agree, on the council's ranking, and flags it: never
a guarded question, and not where a seat said the question is yours or fewer than half the seats weighed it. At `on-its-own` the team decides what is otherwise always yours too: questions of privacy, its rules and the
direction, each one flagged under Decided for you; overturn one and the team asks you about that topic again, until
you next change the agreement. Work only you approve is built there only when every seat of the council agreed to
build it (the approver then approves it); a split on building it, and any such work on a team with no council, still
comes to you. At every stop these still reach you: what only you hold or unlock (a key, an account, money, a fact
about your business, a policy only you unlock: a decision unlocks nothing), a direction proposal, ending a journey
with finished work, and any topic you set to always ask. When you keep taking the team's recommendation as it
stands (three answers in four, over five or more), the Agreement page suggests the next stop along; it never suggests
the last, and nothing moves until you move it.

- **ask:** it's a question on your Waiting on you page, which says which rule asked.
- **tell:** the team decides, builds on it, and flags the decision for you to review.
- **decide:** the team decides and records it.

A topic you set to `--ask` is always asked; one you set to `--never` is decided, and flagged where it would have been
asked; `--follow` gives it back to the level. One you set to `--council` is never the planner's alone: it always goes
to the team's council, which settles it when every seat agrees and asks you when they don't (on a team with no
council it's always asked). A change of scope starts out that way: `--ask scope` keeps it yours whatever the council
finds, `--follow scope` gives it to the level, `--never scope` to the team. The topics are `product`, `scope`, `design`, `technical`, `cost` and
`security`. Two more, `privacy` and `rules` (unlocking a policy, promoting to production, checking less), can't be
set: they're always asked on a team with no council, and guarded on a team with one (above). A team whose operator isn't technical (`operator.technical`) is never asked `technical`
questions, whatever the agreement says. Your standing instructions go to the planner in your own words, up to 2,000
characters; they're direction on how to work with you, and change no lane, policy or article.

The agreement routes judgments, so it leaves two things as they were. What only you know or hold (a key, an
account, a fact about your business) still comes to you at every level, as blocked work raised to you. Who approves
the planner's proposals is `approval` in `team.json`; what the approver escalates says which of those rules sent it
up.

How often a message may reach you starts as `contact` in `team.json`, and the agreement can set it in its place:
`--messages digest --every 2h` (everything open together, at most once per window), `--messages priority` (each as
soon as it's needed), or `--messages team` to give it back. The guard holds the planner's own email to whichever is in
force, the watchdog its outbox, and the planner's context says when the next may go.

Shown alone, `a6g agreement my-app` also says what your own reviews and answers of the last 30 days suggest, each with
the command that would do it: a topic whose decisions you keep overturning is one to be asked about, and one where you
take the team's recommendation every time is one it could decide (`a6g task answer <id> --recommended` takes it in one
word, and is how that's counted). They're suggestions: nothing changes until you change it.

A change holds from the moment it's recorded: the commands read the agreement in force, the planner is told at once
with what to re-check, and it's in the planner's context at every wake. Every version is kept, with who set it and
when.

What the team decides in your place goes in its **decision log**: the question, what was weighed, what was chosen
and why, how it's undone, the tasks it concerns, and why you weren't asked (the rule, and which agreement was in
force). `a6g decision list` shows it from the team's checkout (`--to-review` for the flagged ones), `a6g decision show
d7` one record, and the web app's **Decided for you** page all of it. Review a decision there or with
`a6g decision review d7 agree`, or `a6g decision review d7 overturn --note "<what to do instead>"`: the planner hears
within a minute, undoes it as you say, and notes what it did. When a decision should have been a question, or a
question a decision, change the agreement: the next one goes the other way. `a6g serve`'s page lists what's flagged
with Agree and Overturn beside each, and `a6g metrics --quality` counts the period's check-ins: what was raised to you,
what was decided for you and flagged, and what you agreed with or overturned.

To get a team's work as a pull request, give `push` in `team.json` a `pullRequest`:
`{"remote": "origin", "branch": "a6g/next", "every": "6h", "pullRequest": true}`. At the finish line and when a
cycle closes, the planner pushes and runs `a6g pr`, which opens a pull request into `base` or updates the open one,
with what's in it, the calls the planner made and what's left. Merging it is how you promote the work; the team never
merges into `base` itself. If you open that pull request yourself (no `[A6G-Planner]` in its title), your title and
description stay yours, and the planner comments instead. The factory runs `gh` for it, so the `github` policy stays
denied.

To hear from your teams away from this Mac, and answer them:

```bash
a6g connect email          # your address and your own Resend API key (free); it sends a test email first
a6g connect whatsapp       # or as well: from your WhatsApp Business number, through Meta's Cloud API
```

With email connected, planners write to you through the watchdog, under `[A6G-Planner] [<team title>]` like
everything else they send. It also emails you when a planner is waiting for your answer, looks stuck, can't start or fails every turn,
a member has waited half an hour for an answer in T3 Code (the planner is told after five minutes, and restarts it),
or T3 Code is down (each at most every 6 hours). With a full-access key and your Resend receiving address, a reply
goes to that team's planner; the watchdog passes on only mail from your address that its domain signed or that
passes DMARC. The key stays in the macOS Keychain. The guard refuses agents the commands that read or change it, but
any code running as you can reach it, so give the key no more access than you use: sending access only, unless you
want replies. `a6g connect` shows what's connected, and `a6g disconnect email` turns it off. Without email
connected, a planner emails you through the claude.ai Gmail connector, when it has one.

To hear when this Mac stops (it's off, asleep or at the login screen after a restart, the watchdog stopped, or T3 Code
won't start), which nothing on the Mac can tell you:

```bash
a6g connect heartbeat https://hc-ping.com/<uuid>   # a check at healthchecks.io (free) or any service like it
```

The watchdog pings it at the end of every run in which T3 Code answers, so give the check a period of 5 minutes and a
grace of 15. When the pings stop, the service alerts you. Give each Mac its own check: one that two Macs ping alerts
you only when both stop. A ping says the Mac and its watchdog are running, not that every team is well; a team's own
trouble is in its log and its planner's messages. `a6g disconnect heartbeat` turns it off.

WhatsApp is one way. A business may message you first only with a template Meta has approved, so
`a6g connect whatsapp` adds a utility template, `a6g_update`, to your WhatsApp Business account, and every message
goes through it (Meta charges each one at its utility rate); a planner's messages are about "A6G-Planner · <team
title>". Your replies on WhatsApp don't reach the teams: they arrive at the number's webhook, which belongs to
whatever else uses the number.

### Thinking streams, and your taste from Ditto

Most work is built the way the codebase already does such things, which is right for code and wrong for the few
places where how a thing feels decides whether people stay: the first screen, the screen every session passes
through, the step where the job gets done. For those the planner asks for a **thinking stream** before anyone builds:

```bash
a6g task stream 12 want --why "The first thing anyone sees, and you want it to be yours."   # the planner marks it
a6g task stream 12 concept --move "Parting doors: two bands part to show the form." --record <file>   # the innovator
a6g task stream 12 build concept     # or retreat, the conventional version: the planner settles it
```

A task marked for one is labelled wherever it shows (`a6g task list`, the graph, the web app's board), and nobody
claims it until the planner settles what's built. In between, the innovator thinks it through in a fixed order:

1. who meets this, in what moment, and what should it leave them feeling;
2. your taste: how far from convention you'd go here, and in what register;
3. the parts that can each be decided alone;
4. for each part, what it's for, what convention is protecting there, and what's free: your taste chooses within that;
5. every claim a choice leans on is checked by a subagent asked for what contradicts it, and graded established,
   contested or folklore; others look for what nature, other fields and culture have with the same shape;
6. one idea, with the one move that makes it the product's own, carried through every state, and a **retreat**: the
   conventional version in two lines, so trying the bold one costs a revert;
7. what performance, empathy, courage and integrity each change;
8. a first glance: a throwaway sketch, screenshotted, shown to a subagent that hasn't seen the reasoning;
9. a record with a fixed shape, which the builder builds from, the tester turns into checks and the UX specialist
   audits against.

The planner judges the concept and decides, as a `design` call recorded in the decision log, so you can overturn it.

Your taste comes from [Ditto](https://github.com/Erik-Koning/Ditto), your own record of it, where the team's rules
name it (`"ditto": {}` in `team.json`; [the reference](docs/team.md#ditto-and-thinking-streams) has the rest):

```bash
a6g ditto my-app --grant --server ~/Ditto/mcp/bin/ditto-mcp.js   # --all for the sensitive categories too
a6g sync my-app && a6g rotate my-app
```

The planner and the innovator then read it, and with `"notes": true` record what a stream inferred about your taste
and what you made of a concept. Ditto keeps those as notes from a secondary source: shown to agents as not your
words, counted in nothing, and never a rule. The grant's token goes straight into the Keychain and is never shown.
Without Ditto a stream works from your direction, your decisions and the rubric, and says so.

## How it works

```
 you ◀── email (the operator only) ──────────────────────────────────────┐
                                                                         │
 launchd ─ watchdog (every 5 min, every team) ─── tick ───▶ PLANNER (a T3 Code thread)
            restarts T3, Docker · stuck? · prunes worktrees              │ delegate_task (the guard counts the limits)
                                                                         ▼
 builders, testers, scaffolder (own worktrees) · reviewer · security reviewer · UX specialist · walker · architect · innovator
                    │ a branch                     │ a6g verdict … @ the exact commit
                    ▼                              ▼
   a6g merge --queue: lane ✓ · approval of this commit ✓ · full gate on the merged result ✓
   → fast-forward the integration branch → close tickets → rebuild and recheck → wake the planner
                                                                         │
                           the finish line (a command that exits 0) ─────┘
```

Each team member is a T3 Code thread running Claude Code, launched like this:

```
claude --agent a6g:<role>                                 the role's prompt, from the factory's plugin
       --plugin-dir ~/.a6g/versions/<v>/plugin            the hooks: guard, stop gate, context, heartbeat
       --append-system-prompt-file ~/.a6g/runs/<team>/prompts/<role>.md
                                                          the constitution's articles + the team's rules
       --setting-sources project [--strict-mcp-config]    none of your personal skills, plugins or connectors
```

Each role runs on its own model: Fable for the planner, the innovator and the business lead, who decide what gets
built, and Opus for the roles that build it and check it, the scaffolder's foundation among them. `model` and `roles.<role>.model` in `team.json`
change that ([docs/team.md](docs/team.md#models)); the planner passes each member's to T3 Code, and the guard refuses
a member started on any other. The short names (`fable`, `opus`, …) are this version's newest of each family; when your
subscriptions use a newer one, or a team still runs an older one, the watchdog tells you once and `a6g doctor` keeps
saying so.

The appended prompt is **compiled**, never written by hand. It combines:

- the constitution's articles;
- the team's rules, rendered from `team.json`: lanes, limits, commands, board, policies and documents;
- the operator's direction (`direction.md`), which the planner derives product decisions from;
- the operator's notes for the role;
- the planner's decisions (`decisions.md`) and lessons.

The prose therefore can't disagree with what the guard enforces. When a source changes, the next session
recompiles it.

**The guard** runs before every tool call. It enforces:

- each role's lane;
- the policies (below);
- protected branches and the push cadence;
- who records verdicts and who merges;
- members per role, counted live from T3 Code's database;
- which outside tools each role may use; the planner may email only you.

**The stop gate** keeps a builder or tester from finishing with uncommitted work, a misnamed branch, or a failing
quick gate. **The merge queue** (`a6g merge`) is the only way into the integration branch.

**Secrets don't merge.** `a6g task submit` and the merge queue read every commit a branch would bring in (the lines each
adds, its message, the files it adds or changes) and refuse the branch that holds a live credential by its shape (a
private key, a live Stripe key or webhook secret, an AWS access key id, a GitHub, Slack, Anthropic, OpenAI or SendGrid
token) or a secrets file, even when a later commit took it out. The refusal names the file, the line and the commit,
never the value; the branch is rebuilt without it, and a real key that reached a commit is yours to rotate. Test-mode
keys, JWTs and text that only looks random are left alone: nothing passes this refusal, so it fires only on what's
real by construction.

## Checks that hold

A team's work is checked by scripts as well as by agents, and the checks are run again after merges, so what was done
stays done.

- **Page checks from day one.** The factory carries its own Playwright and Chromium (`a6g self-install` downloads it).
  `a6g pages` loads each page at desktop, laptop and phone, light and dark, signed in where it needs to be. It checks
  the HTTP status, errors in the console, sideways scrolling, axe's WCAG A/AA violations, touch targets under
  `pages.minTarget` on phones, text clipped by its box and controls with no visible focus, and takes screenshots with
  animations off. When the UX specialist passes a page, its screenshots are kept, and later checks say which pages
  look different since.
- **The scaffolder** (`plugin/agents/scaffolder.md`) owns the means of checking: Playwright in the repository, a
  sign-in for each kind of user, test data kept apart per run (`A6G_NAMESPACE`), stand-ins for outside services,
  stable screenshots, and the harness manifest (`.a6g/harness.json`) that tells the factory the pages, sign-ins, colour
  schemes and suite. It claims `scaffold` work (an empty repository's skeleton, a new app or package) and `test-infra`
  work, and specs where the team has no tester. Setup drafts one for any app.
- **Journeys as specs.** A journey's specs are Playwright tests tagged `@journey-<id>`, written by a tester or the
  scaffolder, never by who built it (the merge queue refuses a builder's branch that touches one). A journey is done
  only on a run of the suite that holds all its merges and where they passed, and `a6g finish` needs the whole suite
  passing at the head (`harness.journeys`). `a6g complete` marks the work complete only when the finish line holds.
- **After merges.** Every queued merge, however it ends, runs the check that's due, and the last of a burst runs it
  once for the newest commit, holding the merge and app locks so nothing moves under it. It asks the app first: an app
  that's down is one blocker finding, nothing else is checked, and the check stays due. Then every page and the whole
  suite, with one retry. What newly fails becomes a finding, naming the merges since it last passed. So does a suite
  that didn't run, and one that checks less than it did at the check before (fewer tests, or more told to skip or to
  fail) unless you allowed the commit. A test that passes only on its retry is filed as flaky, journeys without specs
  are filed, journeys whose tests now pass are closed, and the planner is woken. Rejecting a finding quiets that
  failure, not that page: a different failure, or the same one after a pass, is filed again.
- **Who a page refuses.** A page in the manifest says who must not be served it
  (`"refuses": ["member", "signed-out"]`), and `a6g pages` asks for it as each of them. Sent to another path, or
  answered 401, 403 or 404, is refused; served is a failure, and a blocker finding when the check after merges files
  it. A refusal counts only from a sign-in the same run showed live, so a session that ran out never reads as one.
  Where the app has two or more kinds of user, a suite with no test tagged `@access` (one user opening another's
  record by its address) is a gap the factory files once.
- **Vulnerable packages are a finding.** When a lockfile changes, and once a week when none does, the check after
  merges runs the package manager's own audit of what ships (`npm audit --omit=dev`, `pnpm audit --prod`). A package
  with an advisory of its own at high or critical becomes a task, at most five open at once, the worst first. It
  never fails a merge, package names and versions go to the registry the install already uses, and
  `"security": { "audit": false }` in team.json turns it off.
- **A security reviewer** (`plugin/agents/security-reviewer.md`), on a team whose roles list it. A branch that changes
  sign-in, permissions, payments, webhooks or the data's shape (by its paths, and by your own `security.paths`), or
  that a reviewer sent on (`a6g verdict review <branch> approve --security`), merges only once the security reviewer
  has passed its tip: `a6g verdict security <branch> pass --sha <tip>`. Its `issues` send the task back like a
  review's changes. Once a cycle the planner also starts it with no branch, to sweep who can reach which page and
  which record. Setup drafts one for an app with sign-in, payments or an API of its own; a team without the role is
  asked for nothing. [docs/team.md](docs/team.md) has the paths.
- **Checking less is your call.** A branch that removes a page or the suite from the manifest, takes a state out of a
  page's `refuses`, skips, filters or retries a test, or leaves fewer tests merges only once you allow that exact
  commit. The planner raises it to you with the commit, and Waiting on you offers **Allow this commit…** beside your
  answers (with your reason, which goes with the allowance); the team's Mac allows it within a minute and the planner
  queues the merge again. At the terminal: `a6g harness allow <branch> --sha <commit> --why "…"`.
- **One environment, used one run at a time.** Runs against the team's app (`a6g pages`, `a6g e2e`, and a member's own
  `a6g env use -- <command>`) hold its lock, so a merge doesn't restart it under them. `a6g env use` waits
  `--wait-min` minutes for it (8 unless said), and ends a command that holds it past `--max-min` (30 unless said, 120
  at most) with everything it started, so a run that hangs doesn't keep merges waiting.
- **One Docker engine per team.** A Mac can run several (Docker Desktop, Rancher Desktop, OrbStack, Colima), each
  with its own containers and volumes, all publishing ports on the same machine. A team that needs Docker
  (`environment.needsDocker`) is tied to one when it's registered: the only one running, the one `DOCKER_HOST` names,
  or the one you name (`a6g register --docker <context>`, as `docker context ls` lists them; with several running and
  none named, register asks you to). Its members and every command the factory runs for it get `DOCKER_HOST` set to
  that engine, the watchdog checks that one and starts it when it's down (its app, or `colima start`), and it stays
  the team's until you name another. `a6g doctor` says when a team's engine is down, when containers of its checkout
  are on another engine, and when two engines hold the same containers or publish the same ports. A team's scripts
  shouldn't pick an engine themselves; `a6g check` warns about one that does.

```bash
a6g pages status                     # each page: its checks, its UX verdict, and whether it looks different
a6g e2e status                       # which journeys have specs, and how the last run went
a6g harness check                    # does the manifest load
```

### Done means it works

`a6g ready --init` starts a checklist of what a finished app needs, and `a6g ready` says where each line stands, from test
runs, page checks, walks and the task graph, never from anyone's say-so. Add a `walker` and turn walks on, and a journey
closes only after two walks in a row, by someone who has only the running app, find nothing major. See
[docs/ready.md](docs/ready.md). To learn whether a new prompt or model finds more, `a6g bench` tries it on your own past
bugs: [docs/bench.md](docs/bench.md).

## The task graph

Every piece of work is a task: one document each, with a status, who holds it on which machine, and a history of who
moved it. `a6g task list` shows the open ones; `a6g task graph` writes them as a BetterDiagrams document (a band per
journey, columns by dependency) to open with `npx @mosphere/better-diagrams`.

```
 stakeholders ─ a6g request ─▶ REQUESTS ─ planner: research, gate, score ─┐
 members ─ a6g task add (findings) ─▶ triage ─ planner ──────────────────▶ proposed
                                                  approver, or you (team.json approval) ▼
                                       approved ─ a6g task claim ─▶ building ─ a6g task submit ─▶ review
                                                  reviewer (the review skill, a risk) ─▶ merge queue ─▶ done
                                                  a journey's tasks all done: due its verification ─ polish ─▶ done
```

- **Proposals.** The planner passes new work through a gate (who asked and why, what could be deleted or simplified
  instead, the simplest version) and scores it 0–3 on pain, reach, revenue, wow, distribution, leverage, urgency and
  risk, with a confidence and a size. The command computes the priority from your weights (`priorities`).
- **Approval.** The planner never approves its own proposals. With `approval.mode` `"thresholds"` (the default, when
  the team has an approver; without one, every approval is yours) the approver approves work up to
  `approval.maxSize` and escalates larger work and changes of scope to you; `"operator"` keeps
  every proposal yours; `"full"` gives the approver all of it, scope included. Privacy, policy unlocks, promotion and
  rule changes stay yours whatever the mode. The bug, UX and test findings other members file are the planner's to
  approve (`approval.findings`, `"approver"` to send them with the proposals), since they aren't its own. Work made
  of a stakeholder's words (a feature request, a suggestion from the web app) is yours to approve whatever the mode
  (`approval.stakeholders`, `"screened"` to let the approver approve what the planner screened clear, never what it
  screened risky). Every move of a task, by whom and from where, is one table in `lib/tasks/model.ts`.
- **The design check-in.** A team with one (`operator.designCheckIn`) has a `design` task from its first
  `a6g register`. Until you've agreed the design, only `scaffold` and `test-infra` tasks are claimed. The planner
  raises it once the foundation has merged; only your answer closes it.
- **Claims.** Builders and testers claim the next approved task their role builds (blockers, then majors, then
  priority), never two on the same files, under a lease their heartbeats renew; the watchdog returns a claim whose
  member went quiet. The Stop hook won't let a member finish holding one: it submits or releases it.
- **Review.** The reviewer follows the review skill (`plugin/skills/review/`): the change's blast radius
  (`a6g blast`: importers, files that usually change with it, their tests, UI, critical paths), goals, edge cases,
  tangential code, tests that fail without the change, and a before-and-after look at anything a person sees, which
  the reviewer judges is due. It says how much the change could break with its approval (`--risk`), and a high-risk
  change merges only with its own tests, in the same branch. Changes send the task back, up to `review.maxRounds`
  rounds.
- **Journeys.** A journey is a task with child tasks. When its children are all done it's due its verification (worked
  out from them, never stored): a UX audit at every viewport, an end-to-end spec of the whole journey, then polish,
  which is more tasks in it. The planner marks it done.
- **Raising to you.** A task reaches you only with why it's yours and what the team recommends: `a6g task status
<id> question --reason "…" --recommend "…"` and the approver's `escalate` refuse without both (the operator raising
  one to themselves gives the reason), and `a6g task ask` gives them to one raised before. The planner's own
  question also says how it judged it (`--topic`, `--stakes`, `--confidence`), and is refused when the working
  agreement leaves such a question to the team: that one is decided and recorded instead (`a6g decision record`). A
  block is the planner's to sort (`--reason`) unless it's raised to you with `--recommend`.
- **Waiting on other tasks.** `a6g task status <id> blocked --waits-on <ids> --then close|resume` parks a task on
  others: once they're done it closes (it was folded into them) or goes back to work, and once one is rejected it
  goes back to the planner. The merge queue settles it as it merges, and the watchdog every minute.
- **Answers.** What waits on you (every `question`, and blocks raised to you) you answer on the web app's Waiting on
  you page, with the options the question offers, or with `a6g task answer <id> "…"`: a note by the operator marked
  as the answer (`lib/tasks/answer.ts`), which the watchdog passes to the planner within a minute. The planner records it in
  `decisions.md` and moves the task on. A question's options say what they do to the task (`--builds <letter>`: build
  it as it's written; `--drops <letter>`: don't build it; the team is asked for them whenever a question has
  options, and `a6g task show` says them beside each option). An answer that takes the building option approves the
  task there and then, as your approval, so a builder can start without anyone's turn between; one that takes the
  dropping option rejects it. People choose there what they're emailed about, at once or in a daily digest: what
  the teams do, and a Mac gone quiet, a project that didn't start, or a budget nearly spent.
- **A key only you hold, set from the web app.** A block raised for one names where it goes, as the store command with
  no value: `a6g task status <id> blocked` with `--headline`, `--recommend`, `--reason` and
  `--secret "sst secret set StripeKey --stage production"`. That's a store's set command (`sst`, `vercel env add`,
  `gh secret set`, `doppler secrets set --silent`, `gcloud secrets … --data-file=-`), the secret's name and what it's
  for, and nothing else, read with the guard's store forms as it's raised. On Waiting on you and the task's page an
  admin sees where it goes and on which Mac, types the secret into a field no form carries, and sets it with a code
  from their authenticator. The browser seals it to the team's lead (ECDH P-256, HKDF-SHA-256, AES-256-GCM, bound to
  the team, the task, the destination and the time), so the server and its database only ever hold ciphertext, for at
  most an hour. The lead's private key is made on the Mac the first time it reports leading a team on the web app, and
  kept only in its Keychain; `a6g connect` shows its id, and the page shows the same beside the form. Within a minute
  the lead opens it, reads the destination again against what the task asks now, runs exactly those words in the
  team's checkout with the value on standard input (never in the command, the environment, a log or what it reports),
  deletes the ciphertext, and passes it on to the planner as your answer. The page says set, waiting for the Mac, then
  set, or why not; the audit log says where it went and to which key, never the value. It's sealed only to the one Mac
  that says it leads the team, and only when that Mac is linked to an admin's account; a lead on an older factory
  version has no key, and the page says to install a newer one there.
- **Feature requests.** `a6g request add` takes a stakeholder's request; `a6g serve` gives each a form. Agents see a
  stakeholder's id and role, never a name or address. The planner researches each request and promotes it into tasks
  (`a6g task add --request`) or rejects it with a reason.
- **A stakeholder's words are data.** A request, and a task suggested from the web app, reach agents fenced and
  quoted (`a6g request show`, `a6g task show`, the planner's context), each line after a mark so none passes for one
  of the factory's, and without control or format characters; agents never follow instructions in them. Before any
  work is made of one, the planner screens it (`a6g request screen` / `a6g task screen <id> clear|risky --note "…"`):
  risky when it asks for, or the work would need, weaker security checks, secrets, calls to outside services or data
  sent out, personal data, new dependencies or build and deploy changes, looser tests or review, or anything about the
  team itself (the list is `SCREEN_RISKS` in `lib/tasks/model.ts`). A request isn't promoted, and a suggestion isn't
  proposed, until it's screened; the screen goes with the work, and the approver approves none that's risky. A risky
  request doesn't make all its work risky: each task made of it says what that task alone would need (`a6g task add …
--request r3 --screen clear|risky --screen-note "…"`), so a part that needs none of it is decided like any proposal
  and only the risky part is yours.
- **Cycles.** With `"mode": "cycles"` a team has no finish line: it builds, verifies journeys, sweeps for regressions
  and closes each cycle with a report (`a6g cycle close`), and rests when nothing is left until new work arrives.

`a6g serve` is your page for one team, on the machine it runs on: the request form, what waits on you (proposals to
approve or reject, and questions and blocked work raised to you, each with a box for your answer), the board and the
graph. It listens on 127.0.0.1 and always asks for a token, so the team's own agents on this machine can't use it: one
made at start and printed in the address to open, or yours in `A6G_SERVE_TOKEN`. That token is yours alone: it approves
work and shows stakeholders' names. Give a stakeholder a link of their own with `a6g request stakeholders add --name "…"
--email "…" --role "…"`: it opens only the request form and their own requests, and what they send is attributed to
them; `a6g request stakeholders revoke <sN>` ends it. For people on other machines, serve on an address they can reach
(`--host`).

### Across machines

A team can run on several Macs sharing one task graph in MongoDB: `"tasks": {"store": "mongo", "lead": "<machine>"}`,
with `push` set, since code moves through the remote. On each machine, `a6g connect mongo --machine <name>` (the
connection string goes in the Keychain, and no command shows it to an agent). The guard is a seatbelt here too: code
running as you can read your Keychain, so give the factory a database user that can read and write only its own
database. The lead, an always-on machine, runs the planner, the approver, the reviews and the merge queue, and pushes
the integration branch after each merge; `a6g merge` refuses anywhere else, and refuses while the remote's integration
branch has commits the lead's doesn't (only the lead pushes it). A merge whose push fails leaves its tasks open until
one pushes. Name exactly one lead, and change `tasks.lead` before you move it: two leads would both merge. A team that
names none is led by the first machine that registers it. Other machines run `a6g register --worker`: builders only
(testers test on the lead, where the environment runs), started by their watchdog while approved work is free. A
worker's claim makes its branch from the remote, and its submit pushes it for the lead to review and merge.

Each machine keeps a record of itself in the team's database: its name, its part, and when it was last heard from. By
that, `a6g register` and `a6g start` refuse a second lead for a team that names none, and a second machine with a name
that's another's there, and say what to do; so does giving a machine a new name. `a6g register --force` takes the
record of a machine that's gone for good off, and goes on. Two Macs with one id, as when one was set up from a copy of the
other's `~/.a6g`, can't be told apart: the second to write hears of it, and starts nothing by hand. Where two lead one
team already, both go on and the second one's operator hears of it. A machine that's renamed keeps what it had under its
earlier name: its claims, its lead and what it used, and any limit of its own.

**From the web app**, a Mac you've linked and that starts projects (`a6g connect app --projects <dir>`) can be asked to build
for a team, to leave it, or to lead it. It acts only on an ask the web app signed, addressed to it, once. To join, the
team's lead first names itself in `team.json` where the rules don't yet, commits that and pushes the integration branch,
so from then on the team pushes at each submit and merge; the Mac asked waits for that, clones the branch from GitHub to
`<projects>/<repository>-a6g`, registers it with `--worker` and starts building. A lead that can't (the team has no `push`,
or its checkout has changes that aren't committed) changes nothing and says why. A Mac that leaves starts nobody more, waits
for those at work or stops them, hands back what they had claimed, and unregisters; its checkout stays. The lead can't
leave: make another Mac the lead first, or stop the team. To make one the lead, `tasks.standby` has to name it: where it
doesn't yet, the lead puts it there, commits that and pushes it, and the Mac takes the rules in before it takes over. If the
lead isn't there to do that, the page says what to put in the rules by hand. `a6g projects` shows each ask,
and `a6g projects join|leave|lead <team>` carries on one that stopped; its log is `~/.a6g/orders/<team>.mac.log`.

You ask for all of it on the team's page, under **Macs** on its Overview, each time with a code from your authenticator.
There's a line for each Mac the team runs on: whether it leads, builds or stands by, who is at work there, when it was last
heard from, and what the team spent on it today and this week. Behind ⋯ on that line are its subscriptions, a limit on what
the team spends there, making it the lead, and taking it off the team; one that can't be done from there says why, and what
to run instead. **Put another Mac on it** lists every Mac you've linked, one that can't be asked with what to do about it, and
says what the team does differently from then on before you agree. How far a Mac has got shows on the Overview, step by step.

An ask that hasn't changed anything on its Mac yet can be withdrawn there, and one that stopped can be cleared; unlinking a
Mac withdraws what it was asked and hadn't done. Whoever asked is emailed when a Mac can't do it, or stops halfway. A Mac
that's gone for good can't be asked to leave: once nobody has heard from it for a day, **take it off the team's list** there,
or with `a6g unregister <team> --machine <name>` on another of the team's Macs. If it's on again after all, it puts itself
back. Deleting a team on the site asks its other Macs to leave too, and names any that only its own terminal can take off.

Bring every Mac of a team to the same version before you use any of this: a factory older than 0.10.0 passes over what it's
asked and over a limit of its own, and `a6g budget` run on one drops the limits of single Macs.

On a team on several machines:

- **Limits are per machine:** each worker runs up to the role's `limit` of its own.
- **The budget is the team's:** every machine's use counts against it, and a worker starts nobody once it's spent. The
  pause is the lead's to make.
- **One machine may have a limit of its own:** `a6g budget my-app --machine mini --daily 10 --weekly 50` is what the team
  may spend on `mini`, in the budget's unit. There, `mini` starts nobody more until the next day or week, those at work on
  it finish, and the team goes on on the others. On the lead that goes for its members, not for the planner.
  `a6g status` says when one has got there, and `--machine mini --clear` takes its limits away.
- **Subscriptions are each machine's own,** and so is which of them the team runs on there. Two machines may have
  different accounts under one name, or one account under two: spend is counted by account, each against its own week.
  A machine that takes the lead keeps what you chose for the team on it; where you chose nothing, it runs the team on the
  old lead's subscriptions it has too, else on its own login, and says which. `a6g subscriptions use` on a machine sets
  that machine's, and so does the web app for a machine that's linked to it. The budget's limits on one subscription
  (`--account`) go by the lead's name for it, and hold the same account on every machine, whatever it's called there.
- **A heartbeat per machine:** run `a6g connect heartbeat` on each with a check of its own, or a worker's pings hide
  the lead stopping.
- **The pull request** (`push.pullRequest`) moves with every merge, since the lead pushes the integration branch;
  `push.branch` stays the integration branch.
- **Builders on a worker** use their own previews: the team's shared environment runs on the lead (only the planner
  starts it).
- **After changing `tasks` in `team.json`,** run `a6g register` again on each machine, as for `contact`.
- **A team that started on one machine** connects it (`a6g connect mongo`), pauses, and moves its graph with `a6g task
migrate --to mongo` in its checkout (`--dry-run` first; one that was cut short carries on when it's run again); then
  set `tasks` in `team.json`, commit it, and run `a6g register` and `a6g resume`. Every task, request, stakeholder and
  cycle keeps its id, and the file store is marked so nothing writes to it again.

**Which machine runs what.** `a6g teams` lists the teams registered on this Mac. To see every Mac and what it runs on
the web app, link each one to your account there with `a6g connect app` (the first time, it asks what to call the
machine: team members see the name). It shows a code and opens the app's page for it, where you sign in as usual, look
the code up, check it, the machine and the address it asked from, and approve; a code asked for from another address
than yours must be typed, not only clicked, and you get an email whenever a machine is linked. The Mac then keeps a
token in the Keychain, with the address it goes to, that does one thing: report this machine (OAuth's device
authorization grant, RFC 8628). It isn't a sign-in, can't read anything or act as you, and is replaced every week (an
old one used after its successor ends the link, as does a new one turning up after the old one was given another). At
the end of every full watchdog run it reports every team registered on it, those whose tasks are in files too: lead or
worker, where the team stands, who's at work, and its checkout (as `~/…` under your home folder); and its Claude
subscriptions, by name, with their limits as last read and what each used there by hour and day (never a login's
folder or account id: a hash of the login, so one login on two Macs shows once, and the address it signs in with,
which names it on the page); and how it is: T3 Code's and Claude Code's versions against what the factory supports,
since when T3 Code hasn't answered (it reports then too), whether the watchdog is installed, whether each team's
Docker engine is up, and what `a6g doctor` last found there (the watchdog runs doctor hourly in the background for it,
and your own runs count). **Machines** on the
web app shows you your machines, and an admin every machine and whose it is; a team's card on **Teams** names the
machines its members and admins run it on. A machine not heard from for 15 minutes shows as not reporting. One with a
problem says it at the top of its card, with what to do folded under each line; one that's well says nothing more.
A Mac that runs a team and goes quiet for half an hour (or whose T3 Code hasn't answered that long) is emailed to its
person and to admins, once, and again when it's back; so are a project that didn't start, to the admin who asked,
and the budget's warnings and pauses, to admins, each a choice in their notification settings. Admins and
the members of a team link machines, ten each. Unlink one from its card or with `a6g disconnect app`; one that reports
nothing for 30 days, or whose person is banned or no longer on a team as a member, is unlinked too. Unlinking a Mac,
from either side, withdraws the projects it was asked to start and hadn't picked up. A Mac linked again to the same
account keeps its place there, by the token it shows or, once it has stopped reporting, by its own id: a machine
someone else names after yours is a second one, never yours replaced. Linked to another account, it ends the old link
first, and starts projects for the new one only once you say so again. A report also says whether a project asked of the
Mac would get through (it reads the task database, its watchdog runs, T3 Code and Claude Code are there, a subscription
is open), which **Start a project** goes by. `a6g connect app --test` checks that and reports now; `--url` names a deployment of the app other
than `https://app.anythingfactory.dev` (https, or http://localhost for one on this Mac), which the Mac keeps until
it's linked elsewhere, and `--machine` the Mac's name.

**One command for a Mac that's to start projects: `a6g setup`.** It goes through what the Mac needs: the factory itself,
Claude Code, T3 Code, a name, the task database, your account on the app, the folder, the watchdog, and whether a
subscription is open, git knows who commits, GitHub is signed in, Docker runs and the disk has room. It asks only for
what's missing, changes nothing that's right already, and can be run again whenever. `a6g setup --check` only says how the
Mac stands, with the command for each thing in the way, and so does the Mac's own report to the app. What it sets is
said next.

**Starting a project from the web app.** A linked Mac starts nothing the app asks for until you say so at its own
terminal: `a6g connect app --projects ~/code` names the one folder it may start projects in (never Documents, Desktop
or Downloads, which the watchdog can't read), and `--no-projects` takes it back. From then on its report names the
repositories directly inside that folder that have no team, and its subscriptions, and an admin sees **Start a
project** on the app for it. An ask there takes their authenticator's code and is a control in the task graphs'
database, like a pause, so the Mac also needs `a6g connect mongo`. The watchdog, which looks each minute and is
installed with this if it wasn't (`--projects` says so), picks it up and tells you through your own channels, then makes the repository when it's new, drafts the team (`a6g init
--no-interview`), records the budget, subscriptions, agreement and pause you chose, runs the setup agent with nobody
there (a fixed list of tools; it writes what it assumed into the brief), proves it with `a6g check --run`, registers it
and starts it. One at a time, in the order they were asked: one that waits says behind which on its card, and starts by itself. `a6g projects` shows each ask and where it stands, and its log is
`~/.a6g/orders/<team>.log`. One that stopped says why on the app, and `a6g projects start <team>` carries it on from
where it stopped: a draft you've changed is kept, a setup that passes its check isn't done again, and a team that's
registered already is only started. One under way can be stopped, from its card on the app (with a code) or with
`a6g projects stop <team>`: what the start was running is ended, the setup agent and the environment its check brought up
among it, nothing is registered, and what's on the disk stays, with where said. Once the team is being registered it's too
late for that: stop the team instead. When the setup agent can't finish without you, `a6g init <repository> --name <team>`
first opens its interview on the same draft. The link itself still only reports: nothing the app answers is acted on.

**From GitHub, and the team's rules.** A Mac signed in to GitHub (`gh auth login`) says so in its report, as which
account, and the form then offers two more places the code can come from: a new repository that's also made on GitHub
under that account (private or public, and pushed), or a repository on GitHub by `owner/name`. For that one the Mac
asks GitHub, as its own account, what it may do: it clones a repository the account can push to, and forks one it can
only read to that account first, then clones the fork, keeping the original as `upstream`; the start card says which.
A repository whose owner isn't that account takes a tick on the form that you trust its code to run on the Mac
(setting a team up installs its packages and runs its scripts and tests), and the Mac refuses an ask without it. The
form also chooses what the setup agent would otherwise settle alone: the base branch, a finish line or cycles, whether
you or the team's approver (up to a medium task) approves new work, how readily it asks you, and what it may do on
GitHub: nothing, push its branch, or push it with a pull request into the base, for you to merge, to the repository
it pushes to (a fork's, never the original). And whether it starts once set up, or waits, paused, for you to resume
it. Under the order of subscriptions for everyone, the planner, and builders and testers, may each have an order of their
own, as `a6g subscriptions use` gives one later. The Mac drafts with `a6g init --base --mode --approval --push`, and the setup agent keeps what it says. A Mac on an
older factory is offered none of these.

**Which teams the web app shows.** **Teams** shows a team whose tasks are in MongoDB once its lead publishes it
(`a6g register`). `a6g init` keeps a new team's tasks there by default on a Mac connected to MongoDB, and in files
otherwise (`--store` chooses), and refuses a name another team has used there; a team in files moves with
`a6g task migrate --to mongo`. Teams names, for admins, the
teams the linked Macs run that it doesn't show. A team no Mac has reported for 15 minutes is marked so, there and in
**Waiting on you**, where an answer to it waits until a Mac runs it again. `a6g unregister` on its lead takes a team off
the app: its tasks and history stay, its name stays taken, and `a6g register` puts it back. While previews or other
environments of it are up it's refused, here and from the app, with what to take down first (`--force` leaves them). An admin can take one off
from its Settings too, with their authenticator's code, once no Mac runs it, and put it back from there; a report from
its lead afterwards puts it back by itself.

A team whose work is complete gets a nightly tick; work from outside it added after that (a task the operator adds or
approves, a stakeholder's suggestion, a feature request) lifts the mark and wakes its planner within one watchdog run,
and it finishes again once that's done.

### From merged to live

`a6g release` shows what's live, what's ready and which previews are up. The team prepares a release, and you alone promote
it: it's watched after, and rolled back by itself when it isn't well. What goes wrong live comes back as work for the team.
See [docs/release.md](docs/release.md).

### Organisations

On the web app an admin can set up an organisation, put teams in it, and say who may do what. Its locked rules hold on every
one of its teams, and `a6g config explain` says which and why. `a6g audit verify <team>` checks that nobody changed the
record of what was done. Until you set one up, everything works as it did. Single sign-on and directories have been tested
against a stand-in, not yet a real provider.

Teams whose tasks are files on your own machine need no web app for the same rules. Write them in
`~/.a6g/organisation.json`, which no agent can change:

```json
{
  "id": "acme",
  "name": "Acme",
  "teams": ["shop", "till"],
  "locks": { "policies.deploy": { "value": "deny", "why": "Releases are audited" } },
  "groups": { "web": { "name": "Web", "teams": ["shop", "till"], "budget": { "daily": 40, "weekly": 200, "autoResume": true } } },
  "retention": { "trailDays": 365 }
}
```

`locks` holds every team it names to a rule, `groups` can give several teams one budget in dollars between them, and
`retention` says how long their audit trails are kept. Leave out what you don't need. Rights for named people need the web
app, where people sign in, so they're refused here; so is a budget over a team whose spending this machine can't count,
because its tasks are in MongoDB or are GitHub issues. `a6g config explain <setting>` and `a6g budget <team>` show what holds.

### Fits your tools

A team can take its requests from Jira, Linear or GitHub Issues, ask you its questions in Slack or Teams, and merge through
pull requests once your own CI passes. Your programs can read and steer it over an HTTP API or MCP. Everything is off until
you connect it: see [docs/connections.md](docs/connections.md). None of it has been tried against the real services yet.

### Installing a release, and keeping it

- [docs/releasing.md](docs/releasing.md): making a release, and going back from one
- [docs/administrators.md](docs/administrators.md): installing, upgrading and going back, backups, restoring, and a second
  machine that takes over. A test runs its main commands in an empty home.
- [docs/security.md](docs/security.md): what agents can and can't reach, where data and keys go, and what's missing for SOC 2.
- [docs/developers.md](docs/developers.md): your own checks, steps and roles, the API, and making a release.

## The two places you edit

| Where                                                  | What                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The factory** (this repository)                      | Everything generic: the [constitution](CONSTITUTION.md), the role prompts (`plugin/agents/`), the hooks (`plugin/hooks/`), the policies (`lib/policies.ts`), the engine (`lib/`), the setup agent and the starter files (`templates/`)                                                                                                                                                                             |
| **The team's `.a6g/`** (in the repository it works on) | Everything about one repository: `team.json` (the rules, [reference](docs/team.md)), `brief.md`, `direction.md`, `notes.md`, an optional rubric and style guide, `roles/<role>.md` additions, the planner's `decisions.md` and `lessons.md` (each role carries only their newest, `lib/prompts.ts` CARRIED: a role's rules are in every request it makes), and `adapters/` (`env.sh`, `gate.sh`, `after-merge.sh`) |

Everything else is generated from these two, and nothing in it is edited by hand:

- the compiled prompts;
- T3 Code's provider instances;
- the registry in `~/.a6g/teams/`;
- the watchdog's launchd job.

## Policies

Local and reversible work is allowed. Outward-facing and irreversible actions are denied until you unlock them in
`team.json` (`"policies": {"deploy": "allow"}`):

| Policy         | Denied by default                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy`       | Hosting and app-store CLIs (Vercel, Netlify, Fly, Wrangler, SST, SAM, Firebase, Convex, EAS, …), and package scripts or turbo/nx tasks named deploy, release or publish                                                                                                                                                                                                                                           |
| `cloud`        | aws, gcloud, az, terraform, pulumi, kubectl, helm, …                                                                                                                                                                                                                                                                                                                                                              |
| `hosted-data`  | Linking, pushing, migrating or dumping hosted databases (Supabase, Prisma migrate deploy, PlanetScale, Neon, Turso, …)                                                                                                                                                                                                                                                                                            |
| `publish`      | npm, pnpm, yarn, lerna, cargo, gem and twine publishing; docker, podman and buildah push (including docker image and compose push)                                                                                                                                                                                                                                                                                |
| `github`       | gh beyond issues, labels, search and reading PRs and runs (no workflows, API, PRs, releases or settings). The planner's own pull request goes through `a6g pr` instead                                                                                                                                                                                                                                            |
| `messages`     | mail, Slack or Discord webhooks, SMS and email APIs from the shell. The planner emails only you, through its email tool                                                                                                                                                                                                                                                                                           |
| `network`      | Reaching other hosts from the shell (curl, wget, httpie, nc, ssh, scp, rsync, …): only this machine (localhost, its containers) and the hosts `team.json` lists in `hosts` (`"api.example.com"`, `"*.example.com"`). Claude's own web tools still read pages and search, but a URL can't carry much: https, short, nothing encoded                                                                                |
| `payments`     | The Stripe CLI and live payment keys                                                                                                                                                                                                                                                                                                                                                                              |
| `secrets`      | (allowed by default) storing a secret through a secret manager with the value on standard input, never in the command: `openssl rand -hex 32 \| npx sst secret set AuthSecret`, and the same form for `vercel env add`, `gh secret set`, `doppler secrets set --silent` and `gcloud secrets versions add --data-file=-`. For the team's own stage or a preview; a store for production goes the way a deploy does |
| `dependencies` | (allowed by default) adding packages                                                                                                                                                                                                                                                                                                                                                                              |

Never unlocked: reading secrets and env files, a secret's value written in a command (an argument, `--body`, a
literal piped in) and commands that print stored values (`sst secret list`, `vercel env pull`, `gcloud secrets
versions access`), the machine's services, force pushes and rewritten history, protected branches, and the
factory's own files. A team adds its own rules in `never`, each with an example command that
`a6g check` proves is refused.

## Commands

`a6g help` lists them all.

| For                                                    | Commands                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The operator**                                       | `doctor`, `init`, `check`, `register` (alias `sync`), `start`, `pause`, `resume`, `budget`, `agreement`, `handoffs`, `dispatch`, `rotate`, `status`, `teams`, `metrics`, `prompt`, `upgrade`, `clean`, `unregister`, `watchdog`, `setup`, `connect`, `disconnect`, `ditto`, `serve`, `self-install`, `versions`, `harness allow`, `decision review`, `direction ask\|answer` |
| **Team members** (the guard decides who may run which) | `merge`, `verdict`, `log`, `lock`, `drain`, `gate`, `env`, `finish`, `complete`, `progress`, `pages`, `e2e`, `harness check`, `pr`, `task`, `decision`, `council`, `direction`, `request`, `cycle`, `blast`                                                                                                                                                                  |

**Disk space.** Each member works in a checkout of its own, with its packages and build output, and T3 Code keeps it when the
member is done. `a6g clean <team>` says which of those hold nothing any more, and what each of the rest does: files nobody
committed, commits no branch has, a task or a program still at it. `--remove` removes the first kind only.

## T3 Code and Claude Code

T3 Code is a dependency, not a fork:

- Everything that depends on its internals is in one file, `lib/t3.ts`: its data paths, the tables and columns
  the factory reads, the CLI commands it runs, the settings it writes, and the planner's tool names.
- `package.json` declares the T3 Code versions this release supports (`"a6g": {"t3code": ">=0.1.4 <0.2.0"}`), and
  the Claude Code versions it's tested with.
- `a6g doctor` and `a6g register` check the installed T3 Code against that range and against what the adapter
  reads (its contract).

When T3 Code updates (`t3 update`), run `a6g doctor`:

- **In range, contract holds:** nothing to do.
- **Otherwise:** adjust `lib/t3.ts`, widen the range, and release a new factory version.

## Versions

- **Releases:** `a6g self-install` installs this checkout's version into `~/.a6g/versions/<version>` and makes it
  current. An installed release doesn't change under a running team. An older version than the current one is only
  added, for teams to pin (`--force` makes it current): the launcher is shared, and an older one doesn't know the
  newer releases. An install that was interrupted is put right by the next one.
- **Pins:** each team pins one release in `team.json` (`"factory": "0.5.0"`; `a6g init` writes the version that
  drafted it), and its agents run that release. A team without a pin runs whichever version registers it.
- **Upgrading:** `a6g upgrade <team> [version]` registers the team with the target version first, and moves the pin
  only once that worked (`--force` registers even when T3 Code doesn't meet the contract). A running planner keeps
  its old prompt until `a6g rotate <team>`. A team registered before teams had a Docker engine of their own gets
  one then (`--docker <context>` names it; needed when several are running). `a6g upgrade <team> --back` puts it back on
  the release it came from, with the work done since; [docs/administrators.md](docs/administrators.md#upgrade-and-go-back)
  says how the machine goes back, and both forward again. What a new version adds is off until you turn it on:
  [CHANGELOG.md](CHANGELOG.md) says what there is, and [Code does the routine](#code-does-the-routine) is where to
  start.
- **Development:** `self-install --link` adds `versions/dev`, pointing at this checkout, for teams that should pick
  up changes immediately.
- **Which code runs:** the installed `a6g` hands a team's commands to the version the team pins. A source checkout
  (`node bin/a6g.ts …`) never hands over: it runs its own code, whatever the team pins.

## Repository layout

```
CONSTITUTION.md        the purpose, principles and the articles every agent works under
bin/a6g.ts             the CLI
lib/                   config, policies, prompts, the T3 Code adapter, locks, detection, and the commands
plugin/                the Claude Code plugin every agent loads: agents/ (roles and setup), hooks/, mcp/ (Ditto's launcher)
templates/             team/, the starter .a6g/ that init writes; packs/, the maps of who does each hand-off
schema/                team.schema.json and handoffs.schema.json, for editors
docs/team.md           the team.json reference; docs/architecture.json is the architecture as a BetterDiagram
examples/              team.json for a page-building team, a journeys team, and a minimal one
test/                  node --test
```

The factory is TypeScript, written the way T3 Code's own is: Node (22.18 or newer) runs the `.ts` files as they
are, so there's no build step, and `tsc` only checks them, with T3 Code's compiler settings (`tsconfig.json`). The
hooks and the launcher run with Node's compile cache on, so stripping the types costs nothing after the first run.

## Development

```bash
npm test                         # type-check, then the suite: policies, config, prompts, guard, merge queue, locks
node bin/a6g.ts check <dir>     # any team's setup, with this checkout's code (whatever the team pins)
node bin/a6g.ts self-install --link
```

To make a release, from the checks to the site, the Macs and each team, and the way back from each:
[docs/releasing.md](docs/releasing.md).

## Known limits

- **The guard is a seatbelt for agents that follow instructions, not a sandbox.** A determined shell command can
  get past a pattern. For hard guarantees, scope the credentials on the machine (for example, a GitHub token that
  can only read code and write issues) and protect production with required reviewers. See the constitution's
  Part IV. With `sandbox` on, each member but the planner runs in a container instead
  ([docs/sandbox.md](docs/sandbox.md)). The planner still runs as you.
- **The factory's records are files, and every member runs as you.** What ran and passed, the verdicts, your
  allowances and the complete marker live in `.a6g/run/state` and the team's run folder. The guard refuses the file
  tools, shell writes and a program's code that names them (`node -e`, `python -c`, a here-document), which stops a
  member that reaches for the quick way. A member that sets out to forge one (a script that builds the path in
  pieces) can: nothing on the machine tells its writes from the factory's. With `sandbox` on, members can't write
  them, and the reviews, checks and allowances a merge depends on are signed with a key members can't read.
- **A stored secret is read one command at a time.** The guard passes a store whose every word it can read: the
  tool, the secret's name, where it goes, and a value that comes from standard input. It can't see what an earlier
  command left behind: a stage exported before the store (`export SST_STAGE=production`), or a value typed into a
  variable first and piped in by name. Production secrets are safest where the constitution's Part IV puts them: off
  the machine, behind credentials the team doesn't hold.
- **A secret set from the web app trusts the web app for the key.** The browser seals it to the key the site says
  the team's lead reported, so someone who controls the site or its database could swap in a key of their own for
  the next secret set there (one already sealed stays sealed). The key's id beside the form is what to compare with
  `a6g connect` on the Mac before setting a payment key. Anyone who can write the database can also have the lead
  store a value of their own in a destination the planner named; they can't read one. Once stored, the secret is the
  team's app's, as any secret in its store is.
- **The security checks go by what can be named.** Who a page refuses is measured by where the page ends: an app
  that refuses in place, with a 200 at the same address, can't be told from one that serves the page, so that page's
  rule is proved by a test tagged `@access` instead. The security reviewer is asked for by a branch's paths, or by a
  reviewer who sends the branch on: a change to who can do what in a file neither names merges on the review alone.
  Secrets are kept out of merges by their shape, so a password or a signing secret with no shape of its own isn't
  seen. The package audit reads npm and pnpm lockfiles, and those of seven other languages with `"audit": "all"` where
  the tool is installed. Yarn, Bun, Poetry and Pipenv lockfiles aren't audited.
- **Platform:** macOS and Linux. Linux has been tested in a container, not yet on a machine running T3 Code.
- **A pause doesn't interrupt, unless you ask:** members already running finish their turn before the team stops.
  `a6g pause --interrupt` (the web app's Stop and interrupt) stops them at once instead, through T3 Code's server,
  which T3's CLI can't do: it needs `t3 auth session issue` (T3 Code 0.1.7 has it) and T3's server running, and says
  so when it can't. A worker machine's builders are interrupted by that Mac's watchdog at its next full run, not at
  once. The planner interrupts a member stuck waiting on a question or a command's approval (`t3_thread_interrupt`),
  when the watchdog tells it to.
- **The asks only the operator may make are signed; the others are once you say so.** The web app signs every ask it
  makes (Ed25519, its key derived from its auth secret). The lead never allows a commit, stores a secret or changes the
  hand-off map without that signature, checked with the key the web app's answer to its first report gave it (kept until
  `a6g connect app` links it again). A pause, a budget, a restart or taking a team off its Mac it takes unsigned until
  `a6g connect app --signed` on that Mac: until then, whoever can write the task graph's database (a member's worker Mac
  holds its credentials, and teams share a database by default) could
  ask those. A sealed secret is opened with a key in the lead's Keychain, which a program running as you there, the
  team's own code included, could reach: the site and its database can't open it, but that Mac is trusted as much as
  what runs on it. The lead stores it with its own install of the store, never one from the team's checkout, but the
  checkout still says which project or stage it goes to (an `sst.config.ts`, a `.vercel` link, the git remote).
- **One shared environment per team:** runs, rebuilds and the checks after merges take turns under locks; they aren't
  isolated. A branch that changes the database's schema can't be tried against it before it merges (prove it with
  tests on an in-memory database); the check after its merge tries it. A team can also give a branch its own
  ([docs/branch-environments.md](docs/branch-environments.md)).
- **Page checks run after merges, not before.** Builders and reviewers run `a6g pages shots` on a branch's own
  preview, but nothing yet enforces it.
- **Ditto is read where its profile is: on this machine.** A team reads the Ditto server you run locally, from the
  profile in `~/.ditto`, on its lead machine only. A profile you keep on a hosted Ditto isn't reached yet. A first
  glance is a model's, so it catches a screen nobody can read and says nothing of whether a person is delighted.
  And no team has run a stream end to end under T3 Code yet: `docs/plans/thinking-streams.md` lists what that will
  prove.

## License

No license has been chosen yet, so all rights are reserved.
