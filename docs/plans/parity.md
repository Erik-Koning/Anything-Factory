# Parity ledger: what the factory does today, and where each thing goes

Companion to [complete-factory.md](complete-factory.md). It lists what 0.8.37 does, so the complete factory can be shown
to do all of it. The rule: **a team that changes nothing sees nothing change.** Its map is the `classic` pack, which
describes today, and every row below works as before.

`test/parity.test.ts` holds this file to the code: it fails when a command, setting, policy, role, page or hand-off
exists in the code and not here, or is here and gone from the code.

## Hand-offs

"Today" is who sets the step off now. "Classic" is how the map says the same thing (`templates/packs/classic.json`). "May
move to" is who a team can give it to; `judgment` means never to code, and "stays code" is the factory's own, which no map
changes. The test holds the last two columns to the map.

### Coming in

| #   | What happens                                    | Today                | Classic                                    | May move to |
| --- | ----------------------------------------------- | -------------------- | ------------------------------------------ | ----------- |
| H1  | A stakeholder's request arrives                 | Planner screens it   | `request.added` → decide, planner          | judgment    |
| H2  | A person suggests a task on the web app         | Planner screens it   | `task.suggested` → decide, planner         | judgment    |
| H3  | A finding or an idea lands in triage            | Planner              | `task.added` → decide, planner             | judgment    |
| H4  | Approved research needs someone                 | Planner routes it    | `research.ready` → decide, planner         | judgment    |
| H5  | Fewer ideas wait than the minimum               | Planner starts it    | `ideas.low` → start innovator, planner     | code        |
| H6  | Work arrives while the team is idle or finished | Watchdog wakes it    | `work.arrived` → wake planner, code        | stays code  |
| H7  | A direction pass is due                         | Planner              | `direction.due` → start innovator, planner | judgment    |
| H8  | The operator accepts a direction                | Code writes the file | `direction.answered` → write it, code      | stays code  |

### Deciding

| #   | What happens                                            | Today                    | Classic                                           | May move to  |
| --- | ------------------------------------------------------- | ------------------------ | ------------------------------------------------- | ------------ |
| H9  | A feature is proposed and the business lead hasn't read | Planner starts it        | `feature.unread` → start business-lead, planner   | code         |
| H10 | Proposals wait for the approver                         | Planner starts it        | `proposals.waiting` → start approver, planner     | code         |
| H11 | A proposal is decided                                   | Approver or operator     | `task.proposed` → decide, approver                | named people |
| H12 | The approver sends one back for research                | Planner                  | `task.researching` → decide, planner              | judgment     |
| H13 | The approver escalates, or a question needs a council   | Planner opens it         | `council.wanted` → decide, planner                | judgment     |
| H14 | A council opens                                         | Planner starts each seat | `council.opened` → start councillors, planner     | code         |
| H15 | Every seat has scored, or one is late                   | Planner closes it        | `council.scored` → decide, planner                | judgment     |
| H16 | A question is raised                                    | Agreement routes it      | `question.raised` → decide, operator              | named people |
| H17 | The operator answers                                    | Code moves the task      | `question.answered` → move it, tell planner, code | stays code   |
| H18 | The operator overturns a decision                       | Planner                  | `decision.overturned` → decide, planner           | judgment     |
| H19 | A thinking stream is wanted on approved work            | Planner starts it        | `stream.wanted` → start innovator, planner        | code         |
| H20 | A concept is in                                         | Planner settles it       | `stream.concept` → decide, planner                | judgment     |
| H21 | A new project's foundation is ready to agree            | Planner asks             | `design.ready` → decide, operator                 | named people |

### Building

| #   | What happens                              | Today                        | Classic                                | May move to |
| --- | ----------------------------------------- | ---------------------------- | -------------------------------------- | ----------- |
| H22 | Approved work is free and a place is open | Planner; code on worker Macs | `task.ready` → start claimant, planner | code        |
| H23 | A claim's lease runs out                  | Code returns the task        | `lease.expired` → release, code        | stays code  |
| H24 | A member stops without handing in         | Planner                      | `member.stopped` → decide, planner     | judgment    |
| H25 | A member waits on a person                | Code tells planner, then you | `member.waiting` → tell planner, code  | stays code  |
| H26 | A member goes quiet                       | Code notifies you            | `member.quiet` → notify, code          | stays code  |

### Review

| #   | What happens                                            | Today                                          | Classic                                     | May move to |
| --- | ------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------- | ----------- |
| H27 | A task is handed in                                     | Planner starts reviewers                       | `task.submitted` → start reviewers, planner | code        |
| H28 | It changes a security path, or the reviewer sends it on | Planner starts one                             | `security.needed` → start reviewer, planner | code        |
| H29 | A test branch removes no assertion                      | Planner queues it unreviewed                   | `verdicts.passed`, since none is required   | code        |
| H30 | A review asks for changes                               | Code sends it back; planner starts the builder | `review.changes` → start claimant, planner  | code        |
| H31 | A task reaches its limit of rounds                      | Code blocks it; planner                        | `rounds.spent` → decide, planner            | judgment    |

### Merging

| #   | What happens                            | Today                                              | Classic                                    | May move to  |
| --- | --------------------------------------- | -------------------------------------------------- | ------------------------------------------ | ------------ |
| H32 | Every approval holds                    | Planner queues it                                  | `verdicts.passed` → queue merge, planner   | code         |
| H33 | A merge conflicts                       | Code sends it back; planner starts the builder     | `merge.conflict` → start claimant, planner | code         |
| H34 | A rebased branch is handed in           | Planner queues it                                  | `task.rebased` → queue merge, planner      | code         |
| H35 | A merge times out behind others         | Planner queues it again                            | `merge.timedout` → queue merge, planner    | code         |
| H36 | A merge is refused                      | Planner                                            | `merge.refused` → decide, planner          | judgment     |
| H37 | A branch checks less than before        | Planner raises it                                  | `merge.weaker` → decide, operator          | named people |
| H38 | A merge lands                           | Code closes tasks, runs `afterMerge`; planner logs | `merge.landed` → log, planner              | code         |
| H39 | The checks after a merge find something | Code files it                                      | `checks.failed` → file finding, code       | stays code   |
| H40 | A test passes only on its retry         | Code files it                                      | `test.flaky` → file finding, code          | stays code   |
| H41 | Tasks waiting on others can move        | Code settles them                                  | `wait.over` → move it, code                | stays code   |

### Finishing

| #   | What happens                             | Today                                         | Classic                                                  | May move to |
| --- | ---------------------------------------- | --------------------------------------------- | -------------------------------------------------------- | ----------- |
| H42 | A journey's tasks are done               | Planner starts the audit and its spec         | `journey.due` → start ux-specialist and tester, planner  | code        |
| H43 | A journey's specs pass in a recorded run | Code closes it                                | `journey.proven` → close it, code                        | stays code  |
| H44 | A cycle's sweep for who can reach what   | Planner starts it                             | schedule `each cycle` → start security-reviewer, planner | code        |
| H45 | A cycle's work is done                   | Planner closes and reports                    | `cycle.due` → decide, planner                            | judgment    |
| H46 | The finish line holds                    | Planner: pull request, report, `a6g complete` | `finish.holds` → decide, planner                         | judgment    |
| H47 | Decisions and lessons need tidying       | Planner, once a cycle                         | schedule `each cycle` → decide, planner                  | judgment    |
| H48 | Nothing has happened for a while         | Code ticks the planner                        | schedule `watchdog.tickEvery` → wake planner, code       | stays code  |

## What runs in the background

These aren't hand-offs. They keep their own code and stay outside the map, so no map can turn one off.

| #   | What it does                                                                                    | Where                                       |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------- |
| S1  | Starts the planner, adopts one a slow start left, retires an old one, says when it's stuck      | `lib/commands/watchdog.ts`                  |
| S2  | Applies pauses, resumes, budgets and agreements within a minute; pauses after tasks or journeys | `lib/holds.ts`, `lib/tasks/controls.ts`     |
| S3  | Tracks spend, warns at 80%, pauses at 100%, resumes when a limit resets                         | `lib/budget.ts`, `lib/usage.ts`             |
| S4  | Stops a task, or pauses a team, that spends with nothing moving                                 | `lib/loops.ts`                              |
| S5  | Keeps each role on an open subscription, or makes it wait                                       | `lib/steer.ts`, `lib/subscriptions.ts`      |
| S6  | Works out how much work the budget can finish                                                   | `lib/pace.ts`                               |
| S7  | Starts nobody while the machine is too busy                                                     | `lib/load.ts`                               |
| S8  | Checks the environment is up, and starts the Docker engine                                      | `lib/docker.ts`, the watchdog               |
| S9  | Refuses what a role may not do, on every tool call                                              | `lib/guard.ts`, `lib/policies.ts`           |
| S10 | Merges one at a time: lane, approvals, secrets, harness, the full gate on the merged result     | `lib/commands/merge.ts`                     |
| S11 | Re-runs pages, end-to-end specs and the package audit after merges                              | `lib/verify.ts`, `lib/suite.ts`             |
| S12 | Sends messages and alerts by email, WhatsApp and Mac notification; passes replies on            | `lib/channels.ts`, `lib/contact.ts`         |
| S13 | Reports machines and teams to the web app, runs doctor hourly, pings the outside heartbeat      | `lib/fleet.ts`, `lib/machine-health.ts`     |
| S14 | Starts projects the web app asks for, from nothing or from GitHub                               | `lib/orders.ts`, `lib/commands/projects.ts` |
| S15 | Carries out the web app's restart, upgrade, wake and delete                                     | `lib/actions.ts`, `lib/commands/act.ts`     |
| S16 | Stores secrets sealed in the browser for the team's lead                                        | `lib/tasks/sealed.ts`, `lib/secret-set.ts`  |
| S17 | Starts builders on worker Macs, and stops them when asked                                       | `lib/commands/watchdog.ts`                  |
| S18 | Clears finished worktrees that hold nothing to lose                                             | `lib/commands/watchdog.ts`                  |

## Commands

All 50 keep their names, options, output and exit codes:

`doctor` `init` `check` `register` `sync` `unregister` `start` `pause` `resume` `budget` `agreement` `subscriptions`
`handoffs` `rotate` `act` `status` `teams` `prompt` `upgrade` `metrics` `watchdog` `projects` `connect` `disconnect`
`ditto` `self-install` `versions` `merge` `verdict` `log` `lock` `gate` `env` `finish` `complete` `e2e` `harness`
`progress` `drain` `pages` `pr` `task` `decision` `council` `principle` `direction` `request` `cycle` `blast` `serve`

## Settings, policies and roles

- **`team.json`, 45 top-level keys, each with today's meaning and default:** `$schema` `name` `title` `owner` `factory`
  `branch` `base` `protectedBranches` `push` `board` `mode` `tasks` `priorities` `approval` `operator` `ditto` `hosts`
  `critical` `branchPrefix` `model` `roles` `review` `gate` `environment` `vars` `afterMerge` `finish` `progress`
  `pages` `harness` `security` `policies` `never` `commandOwners` `context` `docs` `polishRounds` `worktreeSetup`
  `watchdog` `contact` `protect` `isolation` `startPrompt` `t3ProjectId` `legacyInstances`
- **The other files in `.a6g/`:** the brief, the direction, decisions, lessons, notes, the rubric, the adapters
  (`gate.sh`, `env.sh`, `after-merge.sh`), `harness.json` and `handoffs.json`.
- **Policies, 10:** `deploy` `cloud` `hosted-data` `publish` `github` `messages` `network` `payments` `secrets`
  `dependencies`, and the 13 core rules no team can turn off.
- **Roles, 11:** `planner` `builder` `tester` `scaffolder` `reviewer` `security-reviewer` `ux-specialist` `innovator`
  `business-lead` `approver` `councillor`, and the setup agent.

## The web app

All 36 pages keep their addresses and what each person may do on them:

- **A team's:** `t/[team]` and under it `add` `agreement` `board` `decided` `direction` `direction/[id]` `graph` `inbox`
  `proposals` `requests` `requests/[id]` `settings` `spend` `tasks/[id]`
- **Yours:** the front page, `inbox` `new` `machines` `machines/link` `subscriptions` `account` `account/notifications`
- **An admin's:** `admin/audit` `admin/people`
- **Signing in:** `sign-in` `sign-in/confirm` `sign-in/confirm/done` `sign-up` `sign-up/confirmed` `welcome`
  `second-factor` `confirm-sign-in` `forgot-password` `reset-password` `reset-password/done`

## Stored data

Tasks, requests, stakeholders, cycles, controls, decisions, usage and sealed secrets keep their ids and shapes. New
fields are added and optional, so a team can go back one release without converting anything.

## Added since

What came with the complete factory, each off, or unused, until a team asks for it.

- **Commands:** `config` (what a setting is and which layer set it), `dispatch` (what code does of the hand-offs, and its evidence). `handoffs` gains `use`, `mode`, `try`, `history`
  and `back`; `task` gains `hands-off`, `hands-on`, `note --for` and `edit --role`; `verdict` gains `check`;
  `subscriptions` gains `token`, `models` and `add --route` (Claude by an API key or a cloud: [other-routes.md](../other-routes.md));
  `env` gains `up --branch` and `down --branch`.
- **Settings:** `sandbox` (each member but the planner in a container of its own: [sandbox.md](../sandbox.md)) and
  `environment.perBranch` (an environment of a branch's own: [branch-environments.md](../branch-environments.md)).
- **Connections** (`docs/connections.md`), each off until you make it: `connect` and `disconnect` gain `webhooks`,
  `events`, `github`, `gitlab`, `jira`, `linear`, `issues`, `slack`, `teams` and `otel`, with `--team`. `mcp` serves the factory to your own assistant.
  `a6g connect events --port` alone moves this machine's listener. One that fails for ten minutes is told of once, and is
  `connection` in `a6g status --json`; how each does is `connections/<team>/health.json` in `~/.a6g`. A token's scope
  `trail` is off unless chosen: `/api/v1/teams/{team}/trail` and the MCP tool `factory_trail`.
- **`team.json`:** `merge` (`through`, `repo`, `wait`) lands work through GitHub's or GitLab's pull requests, `gate.ci`
  names the checks there that must pass first, and `gate.ciFiles` the files they're made of.
- **`team.json`:** `gate.timeLimit` is how long a gate may take before it's ended (2 hours unless said; it had no end before).
- **What a map says that's never so is refused** (`lib/handoffs.ts` idleProblems), and a step that couldn't run gives no
  verdict. `a6g handoffs check` and `a6g check` say when a step's script isn't there.
- **Every version of a map** is kept as it's first seen (`run/handoffs-history.json`), by the watchdog and the dispatcher,
  only on a team that has or had a file.
- **In `a6g status`, `a6g dispatch` and `a6g task show`:** what waits for the operator's own word, with the command. The
  dispatcher's state (`run/dispatch.json`) has it as `yours`.
- **In `a6g status`, and on the site's overview and board:** why ready work has started nobody for a quarter of an hour, and
  what to do (`lib/stuck.ts`, `lib/tasks/stuck.ts`). The team's published state has it as `stuck`, and the dispatcher's
  `waiting` gains `role` and `by`.
- **In `a6g metrics`:** the planner's turns that changed nothing, and `planner` in its `--json`.
- **Page:** `account/tokens`, for programs that use the HTTP API (`/api/v1/openapi.json`).
- **Files:** `.a6g/briefs/` (the planner's to write, only on a team whose code starts members), and `.a6g/handoffs.json` takes packs, checks,
  schedules and steps.
- **Roles:** a team's own, on one of three bases (`roles.<name>.base`).
- **On the web app:** the page `t/[team]/map`, reached from a team's Settings by whoever sees its rules; the action `map`
  (change who does each hand-off, or try a change on the team's history), which the lead checks like `allow`; and a
  team's `map` in the state its lead reports. The same page and action add, change and take away a check or a schedule of
  the team's own (`checks` and `schedules` on the ask, `own` in the team's `map`), from the steps and roles it has. The action `check` gives one of the team's own checks where it's the
  operator's, from Waiting on you; the task carries what waits as `yourChecks`, and a notice goes out for it as for a
  question. A task held with `hands-off` is marked on the board, the graph and its own page.
- **Events:** `journey.unwalked`, only on a team with a walker and walks on.
- **Commands:** `ready` (the app checklist) and `walk` (`start`, `look`, `data`, `record`, `status`), and
  `a6g verdict sweep app` on a team with a checklist.
- **The test bench:** `bench` (`import`, `run`, `show`, `compare`), the operator's. A run takes `--spend`. With `--role walker`
  each case's app runs in an environment of its own, only on a team with `environment.perBranch`: meanwhile there's a branch
  `a6g-bench/<run>-<case>` in the checkout.
- **Role:** `walker`, optional, off unless a team's roles name it. It reads no file of the repository (`lib/walker.ts`).
- **Files in `.a6g/`:** `app.json`, the app checklist (`docs/ready.md`), and `bench.json`, the bench's cases
  (`docs/bench.md`). The operator's, like `team.json`.
- **State:** `.a6g/run/state/evidence/<line>.json`, `.a6g/run/state/sweeps/app.json`, `.a6g/run/state/walks/w<n>.json` and
  `.a6g/run/state/bench/r<n>.json`,
  written by the factory's commands.
- **Options and checks:** `a6g task add` and `edit` take `--criterion`. With an `app.json`, `a6g harness check` also looks for
  criteria without a test, tests that assert nothing and Safari on a phone, and the page checks measure weight and answers.
- **Task verbs:** `a6g task prototype` (`want`, `start`, `done`, `pick`, `off`) and `a6g task group`. The merge queue and
  `a6g verdict` refuse a prototype's branch, and the merge closes a group's tasks with their lead.
- **Stored data:** a task's optional `line` (the checklist line it was filed for), `criteria`, `prototype` and `group`; a page result's `speed`; a
  suite run's `phoneSafari`.
- **Web pages:** `organisation` `organisation/[org]` `organisation/[org]/access` `organisation/[org]/rules`
  `organisation/[org]/sign-on` `organisation/[org]/audit` `organisation/[org]/data`
  `organisation/[org]/spend`
  `approvals` `sign-on`. Until there's an organisation, something waits for a second person, or an organisation requires
  its own sign-in, nothing links to them but one line on an admin's People.
- **An email a person chooses:** "A second yes" in `account/notifications`, only for those who may give one: an ask that
  waits for a second person, and to whoever asked, one that was refused or ran out.
- **Signing in:** "Organisation" beside the other ways, once an organisation has set up its own sign-in.
- **Stored data:** `organisations` in the task graphs' database, one document each. A team no organisation names is in
  none, as every team was. Who said yes to something, where two must or named people do: `approvals` on a control,
  `people` on a task's approval and an answer; absent everywhere else. On a team's Mac, `run/organisation.json` (the
  organisation as last read), `run/organisation-stale.json` (why that isn't the database's latest; `rulesStale` in the
  team's state) and `run/controls-refused.json` (asks refused for want of a right).
  In the accounts' database, once an organisation sets up its own sign-in: `sign_on`, `sign_on_people` (who let it open
  an account that has a part elsewhere, and who came through it and when), Better Auth's `ssoProvider` (its client secret
  sealed) and the directory's `scim…` collections, and `signOn` on a session that came that way. An organisation deleted
  while its teams go on leaves a note in `organisations` that it's gone.
- **Settings of the web app:** `SIGN_ON_ORIGINS`, for an identity provider on a private network.
- **The audit trail** (`lib/tasks/trail.ts`): `audit` (`show`, `verify`, `export`), the operator's. Kept for a team in an
  organisation, or one whose team.json sets `tasks.trail`; nothing of it is written for any other. Stored as
  `run/trail.jsonl` or the collections `trail` and `trail_heads`; on each machine, `run/trail-notes/` until they're in it,
  `run/trail-state.json` and `run/trail-missed.json`. Who queued a merge is in it as `merge.queued` or `merge.asked`. In the accounts' database, `trail_seen` (the last entry the site saw
  of each, what a check found, and how far it was let go of), `trail_let_go`, and `trail_parts` (whose each part of a
  moved team's trail is).
- **Rules an organisation locks** (`lib/layers.ts`): a team may be stricter than one, never looser. A team in no
  organisation, or in one that locks nothing, reads its file as it always did. For a team whose tasks are files, the
  operator's own `~/.a6g/organisation.json`, a group's budget in it too. A team's `status` says which hold on it (`held`).
- **Signed asks** (`lib/signed-asks.ts`): `a6g connect app --signed` and `--unsigned`. Every ask from the web app carries
  its signature (`proof` on a control); a Mac asks for it only once its operator says so, in `~/.a6g/signed-asks.json`,
  and then keeps `run/controls-trusted.jsonl`, `run/controls-made.jsonl`, `run/controls-looked.json`,
  `run/controls-gone.json`, `run/approvals-trusted.jsonl`, `run/approvals-made.jsonl` and `run/organisations-seen.json`.
  `signedOnly` in a team's state says it does. An approval on the site, for a team in an organisation or one led by such a
  Mac, carries a `proof`, and so does each version of an organisation's document.
- **Work whose approval doesn't stand** (`lib/tasks/model.ts` isApproved): in an organisation that says who
  approves, or on a Mac that takes only signed asks, a task approved some other way isn't claimed, listed as ready,
  counted, queued or merged, and `a6g task next` says why. Any other team is asked nothing.
- **A department's budget** (`lib/budget.ts` groupCaps): one over all of a group's teams, held by each one's lead. Off
  until an organisation gives a group one.
- **Rights:** each of the operator's rights stays theirs until an organisation names who holds it. What two people settled in
  the last 30 days is on `approvals` too. An organisation's admins may rename it: `organisation.renamed` in its trail.
- **Options:** `a6g harness allow --control <id>`: the ask from the site it answers, passed by `a6g act`.
- **Outside the checkout, only with the sandbox on:** `~/.a6g/boxes/<team>/` (each container's own git folder and
  conversations), and in the run folder `member` (what T3 Code starts) and `sandbox.json` (the image).
- **In the repository's git settings, only with the sandbox on and hooks or a file watcher kept among its files:** `extensions.worktreeConfig`,
  and in a member's worktree `core.hooksPath` and `core.fsmonitor` off.
- **Outside the checkout, only on a machine with another route:** `claude-by-route` in the run folder (what T3 Code starts).
- **Outside the checkout, only with branches' environments:** `envs/` in the run folder, and `~/.a6g/ports/`.

### Release and run (milestone 5)

- **Policy:** `previews`, denied by default and never spoken of until a team's file names it.
- **Files in `.a6g/`:** `release.json` (`schema/release.schema.json`), how the app reaches people; the operator's, like `team.json`.
- **Command:** `release`: what's live, the releases and the previews; the team's `prepare`, `ready` and `drop`; the operator's `promote`, `rollback`,
  `down` and `secret`; the factory's own `watch`.
- **Role:** `releaser`, optional: words and checks a release, and never puts one live.
- **Role:** `responder`, optional: makes a live fault happen again in a test (`a6g release fault`), and never fixes it.
- **Intake:** what comes back from the live app (`lib/release/intake.ts`): the operator's `collect` command, and Sentry's signed webhooks (`a6g connect events --from sentry`).
- **File in `.a6g/`:** `flags.json` (`schema/flags.schema.json`), what's merged and not shown yet: the operator starts it, whoever builds keeps it. Its action, once a day: `file flags`.
- **Pack:** `upkeep`, classic with two schedules. Their actions: `file updates` and `file dead code` (`lib/updates.ts`, `lib/dead-code.ts`).
- **Setting:** `security.audit` takes `"all"`: the lockfiles of Python, Go, Ruby, Java, Rust, PHP and C# too (`lib/packages-languages.ts`).
- **Setting:** `blast` takes `"all"`: `a6g blast` finds importers in those languages too (`lib/blast-languages.ts`). `a6g init` writes both for a repository that has them, and reads their manifests (`lib/detect-languages.ts`).
- **Background job:** a release whose job died is minded every minute (`mindReleases`): a watch goes on, a deploy that was cut off is said to be.
- **Hand-offs, only on a team with a release.json** (`lib/release/layer.ts`; no pack has them, so every other map is what it was): `preview.wanted`,
  `preview.over`, `fault.new`. Their actions: `make preview`, `remove preview`, and on a schedule `collect`, `rehearse restore`, `rehearse rollback`.
- **Commands, the operator's:** `a6g release preview <task>`, `a6g release rehearse restore|rollback` and `a6g release collect` (what code does by
  itself, now), `a6g release rollback --to <commit>` (on the lead, what another machine put live), `a6g release down rehearsal-…`.
- **On a paused team, only with a release.json:** `collect` and `remove preview` go on (`WHILE_PAUSED`, `lib/handoffs.ts`); nobody is started.
- **Background job, on every machine that has one to remove:** a place a rehearsal left is taken away (`mindRehearsals`).
- **`a6g status`:** `release` and `faults` in `wrong` (`lib/release/standing.ts`), and `live app:` lines in its words.
- **Stored data, only with a release.json:** `releases` in the lead's report, and the Releases panel on the web app's team page.
- **Setting:** `environment.perBranch.timeLimitMin`. **Option, the operator's:** `a6g env down --branch <b> --gone`.
- **Changed for a team with something still up:** `a6g unregister` refuses, and so does Delete on the web app, which puts the team back there;
  `--force` goes through. With nothing up, both are as they were.
- **Settings in `release.json`:** `ports` (of `preview`, `backup` and `collect`), and `production.watch.online`.
- **Members:** a walk may be made on a preview (`a6g walk start … --preview`), and a task shows where its branch is up.

### Whole journeys

Each off until a team's `team.json` says `"journeys": { "whole": true }` ([whole-journeys.md](whole-journeys.md)).

- **Settings:** `journeys` (`whole`) and `release` (`maxTasks`, how many merged tasks may wait to be promoted before no new
  idea is started; left out, any number).
- **Commands:** `journey` (`record`, `show`, `read`, `settle`, `verdict`, `status`) and `benchmark` (what a panel found of
  the defects known in one version). `walk` gains `start <journey> --as <person>` and the words of a walk under way;
  `task` gains `structure` and `bet`; `release` gains `status` and `settings`, which need no `release.json`.
- **Roles:** `architect`, optional. The `walker` of such a team walks as one of the people in a journey's record, and by
  the checklist's walks (`.a6g/app.json`) on any other: `a6g check` refuses both on one team, and whole journeys with `sandbox`.
- **Hand-offs:** a whole journey's `journey.due` is the planner's whatever the map gives code: its panel's order is in its record.
- **Stored data:** a task's optional `journey`, `structure` and `bet`; `whole` in a team's state on the web app.
- **State:** `.a6g/run/state/walks/<n>/` and `.a6g/run/state/production-names.json`.

### Ready to buy (milestone 8)

- **Settings:** `tasks.standby` (the machines that may lead when `tasks.lead` stops) and `tasks.takeOverAfter` (after how
  long one does so on its own). `a6g start` gains `--take-over`. A team that never named one has no lease. With a
  `tasks.lead` it's asked for one all the same: one small read of the store with each look at who leads, and a store that
  can't answer, or a database user that may not read it, is a team without one.
- **Stored data, only on such a team:** a `leads` collection, one document per team, which has the turns taken of the
  team's schedules too; `lease.json` and `release-elsewhere.json` in the run folder; `release` in the lead's report, and
  `own`: the names of its connections and its releases' secrets, for a machine that stands by to say what it lacks.
- **Background job, only on such a team:** the watchdog renews the lead's lease each minute, and a machine that stands by
  watches it (`lib/takeover.ts`).
- **Commands:** `backup` (a team in one checked file) and `restore` (one put back where there's nothing of it, or
  rehearsed). Both are the operator's.
- **Settings:** `backup` (`every`, `keep`, `to`): the watchdog makes one on a schedule. Left out, only by hand.
- **Command:** `support` (versions, checks, errors and settings in a file, with nothing in it of whose factory it is): the
  operator's.
- **Options:** `a6g status` gains `--json` (what's wrong, for a program, and exit 1 when something is).
- **Web:** the page `/status`, and `/api/v1/status` for a token with the `read` scope.
- **Options:** `a6g upgrade` gains `--back`, and `a6g versions` the verb `use`: both the operator's.
- **Audit trail, only where there's one:** `lead.taken`, `lead.let-go`, `backup.restored`, `factory.upgraded`,
  `factory.went-back` and `factory.current`.
- **Stored data, only once a release changes the form of a team's data:** the form it's in (`data.json` in the run folder,
  or a `data` collection, one document per team). `upgrade.json` in the run folder says what the last upgrade came from.
- **Stored data:** `backup.json` in the run folder of a team that was backed up; the files in `~/.a6g/backups/<team>`.
- **Command:** `setup` (makes a machine ready to run projects from the web app, and says how it stands: `--check`): the
  operator's. A machine's report says the same list (`health.needs`).
- **Command:** `clean` (a team's finished worktrees: which can go, what the rest hold, and `--remove`): the operator's.
- **Calling off a start** from the web app: the control `stop-start` (`of` says which ask), given with a code, on the start's
  card; `a6g projects` gains `stop`. A Mac that reads it says so in its report (`projects.reads`), and the app asks no other.
- **Subscriptions by role** on the form that starts a project: `start.roles` on the ask (`planner`, `builder`, `tester`), sent
  only to a Mac whose report says it reads them (`projects.reads`).
- **More than one Mac on a team**, from the web app: the control `mac` asks one linked Mac to join a team, leave it or lead it,
  and `mac-said` is that Mac's word on it, or the lead's (`lib/tasks/mac.ts`). Always signed and addressed to the Mac by the
  web app's id for it, and taken only by a Mac that starts projects for the web app; a Mac that reads it says so
  (`projects.reads`), and an older factory passes over both. `a6g projects` gains `join`, `leave` and `lead`: the operator's.
  `mac-withdrawn` takes back an ask that has changed nothing yet, or clears one that stopped. What a Mac has done with each ask
  is also kept on the Mac (`~/.a6g/orders/asks-taken.json`, and `asks-led.json` for what its lead saw to), so none is carried
  out twice whatever the team's store says. `rules-pushing.json` in the run folder is there while a change of the team's rules
  is on its way to the remote.
- **Taking a machine that's gone for good off a team's list:** `a6g unregister` takes `--machine`, the operator's, as the web
  app does with a code. Refused for the lead, and for one heard from within a day.
- **Web page:** `t/[team]/macs` puts another Mac on a team, and the team's Overview shows those it has, to who runs it. What the site
  needs to know of the team's rules for that is in its published state (`status.machines`: its lead, whether the rules name it,
  who may lead, and whether the team pushes); a team whose lead doesn't say so has the factory to update there first.
- **What a team may spend on one of its machines:** `a6g budget` takes `--machine`, and a `budget` control's limits hold them by
  the machine's name (`machines`). Once there, that machine starts nobody more until the next day or week.
- **Each machine's own subscriptions, from the web app:** the control `subscriptions` may name the machine it's for
  (`machine`, by the web app's id for it), and only that one applies it. Each machine's record in `machines` says which
  subscriptions it has and what the team runs on there. A lead that leaves such asks to the others says so in its state
  (`machines`).
- **In a machine's report:** a subscription's `unread`, since when its limits couldn't be read and why.
