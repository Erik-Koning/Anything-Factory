# Plan: the complete factory

Status (2026-12-23): built, and released in 0.9.0, all of it off until a team turns it on. Milestones
4 to 8 were each reviewed by someone who set out to break them, and what they found is fixed. The whole was then audited
against this plan, for what it promises and for features used together, and what that found is fixed too. A box is ticked where the
code is written and tested here. What the tests can't show is under each milestone as **Left**: no team
has run any of it yet, and it hasn't met a real outside service.

The operator asked (2026-12-22) what it takes to make the factory feature complete, ready for enterprises, customisable
and configurable, with the features that lead to complete application software; and that everything it does today stays
as a subset. This plan covers the whole product. [dispatcher.md](dispatcher.md) is the detail of milestone 1, and
[parity.md](parity.md) lists what must not be lost.

## In short

- **The map becomes the engine.** Today it draws 16 hand-offs. The factory has 48. All of them go in the map, with
  checks, schedules, roles and steps a team can add without changing the factory's code.
- **Today is one configuration of it.** The `classic` pack describes 0.8.37. A team that changes nothing keeps it.
- **"Complete" becomes something the factory computes.** Every app gets a checklist, from sign-in to restoring a backup,
  and each line needs evidence, not a claim.
- **Enterprise readiness is mostly isolation and access,** not more agent features. The largest gaps are that every
  member runs as you on a Mac, one kind of admin can do everything, and there's no single sign-on.
- **Nine milestones, four places to stop.** Milestones 0 to 3 need no new infrastructure and help your own teams first.

## Where it stands

| Strong today                                                                    | Missing today                                                                     |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Separation of duties: the reviewer approves the exact commit that merges        | A branch is only tried in the real app after it merges; one environment is shared |
| A merge queue that runs the full gate on the merged result                      | Nothing after the merge: no preview, release, rollback, monitoring or incident    |
| Budgets, pacing, and a stop for spending that goes nowhere                      | macOS only; members run as you; the guard is "a seatbelt, not a sandbox" (README) |
| A working agreement, decision log, council and principles: how much reaches you | One admin role that can do everything; no organisations, groups or single sign-on |
| Sealed secrets, an audit log, passkeys and second factors on the web app        | The audit log covers the site, not what agents, members and machines did          |
| 45 settings, 10 policies, 11 roles                                              | Roles are fixed in code; no shared defaults or locked rules above a team          |
| 1,077 tests in the factory, and the web app's own                               | They run by hand: the repository has no CI                                        |
| Runs on T3 Code and Claude Code, kept behind one adapter                        | No integrations beyond `gh`, email and WhatsApp; no public API or webhooks        |

Two findings from the history shape the order. "Done" isn't reliable: a week after the busiest team had every journey proven, a
walk through the app as each kind of user led to 86 fixes. And the planner costs as much as all the builders (26% of
spend each), mostly on routine starts and merges and on rereading itself.

## The design

### One engine, five ideas

| Idea         | What it is                                                                            | Today                            | Added                                                    |
| ------------ | ------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------- |
| **Hand-off** | When this happens, this is done, by code or by someone's judgment                     | 16 drawn, none acted on          | All 48, acted on                                         |
| **Check**    | Something that must hold on an exact commit before work moves on                      | Built in: review, security, gate | A team adds its own: accessibility, legal, load, licence |
| **Schedule** | A hand-off set off by time: hourly, nightly, each cycle, after every ten merges       | Fixed in the watchdog            | A team writes its own                                    |
| **Step**     | What a hand-off or check does: start a role, run a command, ask a person, call a tool | Built in                         | Commands and tools a team registers                      |
| **Role**     | Who can do it: its instructions, model, lane, limit and tools                         | 11, fixed                        | A team's own, from a safe base                           |

What stays fixed: the seven stages of a task, and the floors (the exact commit is approved by someone who didn't write
it, security paths get their review, the full gate runs on the merged result, limits and pauses always apply, code
never approves a proposal or answers for a person). Stages stay fixed because the stores, the metrics and the web app
all read them, and a check before a stage gives a team the same control.

### What a team's file could say

```json
{
  "extends": "classic",
  "mode": "on",
  "handoffs": {
    "review": { "by": "code" },
    "merge": { "by": "code", "unless": { "risk": ["high"], "path": ["packages/payments/"] } }
  },
  "checks": {
    "accessibility": { "title": "Accessibility", "before": "merging", "when": { "ui": true }, "do": ["run a11y"] },
    "finance": { "title": "Finance agrees", "before": "approved", "when": { "area": ["billing"] }, "do": ["ask operator"] }
  },
  "schedules": {
    "dependencies": { "title": "File package updates", "every": "week", "do": ["file updates"], "by": "code" }
  },
  "steps": {
    "a11y": { "run": "scripts/a11y.sh", "gives": "check", "timeLimitMin": 10, "network": [] }
  }
}
```

A team's own command runs in a throwaway checkout with no secrets, and no network unless listed. It can report a check,
file a finding or leave a note. It can't merge, approve or start anyone. That gives custom automation without giving a
script the merge queue's rights.

### Layers, and who wins

Factory default → pack → organisation → team → one task held. Each layer holds only what it changes. An organisation can
lock a rule ("payment merges are never code's"), and a team can then only be stricter. `a6g config explain <setting>`
says what's in force and which layer set it. A pack is a shared set of rules, roles and checks, pinned by version and
hash.

| Pack        | For                               | What it sets                                                                                             |
| ----------- | --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `classic`   | Anyone, by default                | Exactly today                                                                                            |
| `flow`      | Your teams, once the trial passes | Code starts members and queues merges, but for high-risk ones; the planner judges, with quiet ticks      |
| `fast`      | Prototypes and internal tools     | `flow`, and code queues high-risk merges and asks for ideas too                                          |
| `regulated` | Health, finance, public sector    | `flow`'s starts; the planner queues every merge, and you agree to a high-risk change before it can merge |
| `upkeep`    | An app that's built and used      | `classic`, and once a week code files the package updates that are due and the files nothing uses        |

A pack is a map and nothing else. Previews, the audit trail and named approvers are settings of their own, listed beside
`fast` and `regulated` in [team.md](../team.md).

### How it runs

- **Work due is worked out from the state, not from messages.** Each run reads the task graph and asks "what's owed?",
  so a crash or a lost message loses nothing. Events are recorded for history, metrics and integrations.
- **Everything done is recorded once,** under its event, task, commit and the map's version. Repeating a run can't
  repeat the action, and any merge can be traced to the rule that queued it.
- **A changed map is tried before it's used.** `a6g handoffs try` replays the last 30 days against the new map and shows
  what would have gone differently. Every version is kept, with one command to go back.
- **Machines and agents sit behind two interfaces.** `Machine` (schedules, secrets, notifications, containers) and
  `Runner` (start, message, interrupt, list, usage). macOS and T3 Code are the first of each.

## What "complete application software" means

`.a6g/app.json` says what kind of app it is and which lines apply. `a6g ready` works out where it stands: each line has
evidence with a date and commit, or it's open and becomes a task. The team can't mark a line done by saying so.

| Group        | Lines, each proven                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Works**    | Every journey walked twice in a row with nothing major found; one test per acceptance criterion; empty, slow, offline and error states; phone Safari     |
| **Safe**     | Sign-in, roles and who can reach which record; secrets; security sweep; rate limits; dependency and licence audit; security headers                      |
| **Fast**     | Page weight and response budgets; a load test at the expected peak; slow queries                                                                         |
| **Usable**   | WCAG 2.2 AA; phone and desktop; words people understand; languages, where it has them; help                                                              |
| **Runs**     | Monitoring and alerts; errors grouped into tasks; backups restored in rehearsal; migrations tried on a copy; a rollback that was tried; its monthly cost |
| **Lawful**   | Privacy notice, export and deletion of a person's data, retention, consent, terms; what needs a lawyer is listed for one                                 |
| **Operable** | An admin view, support tools, an audit trail, documentation, a runbook                                                                                   |
| **Learning** | Usage against each feature's goal, feedback in the app, features nobody uses proposed for removal                                                        |

Three levels: **preview** (safe to show), **launch** (safe for the public) and **enterprise** (a buyer's review would
pass). The finish line can name one.

Three new roles do most of it:

- **Walker.** Gets a persona and a goal, never the code or the specs. Uses the app and compares what each page says with
  the database.
- **Releaser.** Prepares a release, its notes, its checks and its way back. It never promotes to production.
- **Responder.** Turns an error or alert into a reproduced task, and proposes a rollback or a fix.

## Capabilities

M is the milestone that adds it.

### The engine

| Capability                                                                  | Today                                | M    |
| --------------------------------------------------------------------------- | ------------------------------------ | ---- |
| Code starts reviews, builders and merges by rule                            | Planner does it                      | 1    |
| One count of members, whoever started them                                  | The guard sees only the planner's    | 1    |
| Shadow and half modes, to compare before trusting                           | Named, refused as not built          | 1    |
| All 48 hand-offs in the map                                                 | 16                                   | 2    |
| A team's own checks, schedules, steps and roles                             | No                                   | 2    |
| Packs, and layers with locked rules                                         | Default and team only                | 2, 6 |
| Try a map against history; versions; go back                                | No                                   | 2    |
| See and change the map on the web app, confirmed with an authenticator code | Drawn from the terminal              | 2    |
| Another machine takes over when the lead stops                              | One named lead; two would both merge | 8    |

### Building complete applications

| Capability                                                    | Today                                          | M   |
| ------------------------------------------------------------- | ---------------------------------------------- | --- |
| Walkers, and journeys that close only once walked             | A journey closes on its specs                  | 3   |
| The app checklist, `a6g ready`                                | The finish command and its journeys            | 3   |
| Three throwaway versions of a big idea, walked, and you pick  | Debate, then build one                         | 3   |
| Small related findings grouped into one branch and one review | One task, one branch, one review               | 3   |
| A test bench for prompts, models and maps                     | None                                           | 3   |
| An environment and database copy for each branch              | One shared environment                         | 4   |
| Migrations tried on a copy before merge                       | Found after the merge                          | 4   |
| Previews, feature flags, releases, promotion, rollback        | A pull request into your base branch           | 5   |
| Errors, uptime, support and usage come back as work           | You report them                                | 5   |
| Packages, frameworks and dead code kept up to date            | An audit files known holes (npm, pnpm)         | 5   |
| Stacks beyond JavaScript and TypeScript at the same depth     | Detected; impact and audit are JavaScript only | 5   |

### Enterprise

| What a buyer asks                                              | Today                                                  | M   |
| -------------------------------------------------------------- | ------------------------------------------------------ | --- |
| Can agents escape their limits?                                | A script that sets out to can; the README says so      | 4   |
| Can it run in our cloud, on Linux?                             | macOS only                                             | 4   |
| Can it use our Claude contract, or Bedrock or Google Cloud?    | Only Claude Code sign-ins are supported and tested     | 4   |
| Does it use our single sign-on, and drop people who leave?     | Passwords, passkeys, authenticators, magic links       | 6   |
| Who can do what, and can two people be required?               | Admin, member, contributor                             | 6   |
| Can we set rules no team can loosen?                           | Each team's own rules                                  | 6   |
| Show us everything that was done, by whom or what              | The site's audit log, 400 days; tasks keep 200 events  | 6   |
| Where is our data, how long, and can you delete it?            | One database; no retention or deletion by organisation | 6   |
| What does each department spend?                               | By team, member and task                               | 6   |
| Does it work with our repository host, tracker, chat and SIEM? | GitHub through `gh`                                    | 7   |
| Is there an API?                                               | No                                                     | 7   |
| Can we install, upgrade, back up and restore it?               | From a checkout, with `self-install`                   | 8   |
| Has someone independent tested it? What are the terms?         | No outside test; the package is unlicensed             | 8   |

## Milestones

Each is one or more releases, each off by default, each with a way back. The building times are mine, not a person's, and
rough. They assume about 50,000 lines in all at the pace of the map (1,200 lines, with tests and documents, in 9
minutes), tripled for real runs and fixes. They leave out trials, your reviews and other people's work, which will set
the real pace.

| #   | Milestone                                              | What you have at the end                                           | Needs  | My building time |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------ | ------ | ---------------- |
| 0   | Baseline and parity                                    | Proof that later changes lose nothing                              |        | 1 hour           |
| 1   | Code does the routine                                  | Planner at 15% of spend or less                                    | 0      | 1 to 2 hours     |
| 2   | Everything in the map                                  | Your own checks and schedules, edited on the web app; roles, packs | 1      | 2 to 3 hours     |
| 3   | Done means it works                                    | Walkers and the app checklist                                      | 0      | 2 to 3 hours     |
|     | **Stop here: better teams on your own Mac**            |                                                                    |        |                  |
| 4   | Any machine, each member boxed in                      | Linux, containers, an environment per branch                       | 1      | 3 to 4 hours     |
| 5   | Release and run                                        | Previews, releases, rollback, errors that become work              | 3, 4   | 3 to 4 hours     |
|     | **Stop here: finished applications, start to running** |                                                                    |        |                  |
| 6   | Organisations                                          | Single sign-on, roles, locked rules, full audit                    | 2, 4   | 2 to 3 hours     |
| 7   | Fits their tools                                       | GitHub App, GitLab, trackers, chat, API                            | 2      | 3 to 4 hours     |
|     | **Stop here: one pilot customer**                      |                                                                    |        |                  |
| 8   | Ready to buy                                           | Installable, recoverable, independently tested                     | 4 to 7 | 1 to 2 hours     |
|     | **Stop here: general sale**                            |                                                                    |        |                  |

### 0. Baseline and parity

- [ ] Commit the map, and release it with `mode` off. (Committed; releasing it is the operator's call.)
- [x] CI on GitHub for every push: types, format, the factory's tests in parts, the web app's tests, on Linux and macOS.
- [x] `parity.md` as a test: nothing listed disappears, nothing new goes unlisted.
- [x] The four teams' histories as replay fixtures, with people's words removed (Article 8).
- [ ] A trial team runs about 100 merges on the current release, as the number to beat.

**Done when** the replay finds due, by the map's rules, whatever the four histories show was done: each start, first or
sent back or after a conflict, each review, security review and merge, the approver's word on each proposal, council seats
and thinking streams; and on the list a quiet tick goes by, whatever the planner took up from triage, from the approver's
questions or from blocked. It leaves 30 verdicts given twice or after the branch had gone back, and 79 merges of a task that
wasn't in review, which the planner made by hand. `test/replay.test.ts` holds this, and names the other hand-offs with why a
history can't show each. And CI is green on both systems.

**Left:** the trial. (CI has run on every push since 0.9.0; until 0.9.1 it left out the tests that drive a browser or a
container.)

### 1. Code does the routine

[dispatcher.md](dispatcher.md), phases 1 to 5: quiet ticks, one count of members, shadow, half, on, a smaller planner.

**Done when** the planner is at 15% of spend or less, first-time approvals stay within 10 points of 79%, failures found
after merge stay under 0.30 a merge, and nothing ever started twice or past a limit.

**Left:** the trial. On the four histories, code had due 99% of the reviews and every merge the planner started.

### 2. Everything in the map

- [x] The other 32 hand-offs as events and actions. `classic` says who does each today; what the default file marks as
      code's now becomes `flow`. The planner's prompt says only what the map leaves it.
- [x] Schedules, then checks (named results pinned to a commit, which the merge queue requires), then a team's steps.
- [x] Roles of a team's own: `.a6g/roles/<name>.md` on one of three bases (reads, writes in a lane, judges), so the
      guard always knows its limits.
- [x] Layers, packs, `a6g config explain`.
- [x] `a6g handoffs try`, versions and going back.
- [x] The map on the web app: read it, change a rule in a form, see what would have changed, confirm with your code. The
      ask is signed, and the lead checks it again before it writes the file.
- [x] A check and a schedule of the team's own added, changed and taken away there, the same way: from the steps and roles
      the team already has, and asking you. A step's command and a role's instructions stay files in the repository
      (`.a6g/handoffs.json` and `.a6g/roles/<name>.md`), never typed on the site, since they decide what runs on the Mac.

**Done when** the four histories replay on `classic` with nothing the rules can't account for, as milestone 0 says, and
none of it given to code; and a team adds a role, a check and a schedule with no change to the factory.

### 3. Done means it works

- [x] The test bench: about 30 past tasks and the busiest team's 86 known defects, on a copy from before their fixes. Run before
      each release and each change of model or prompt.
- [x] Walkers, on phone and desktop, including when things go wrong. A journey closes after two clean walks in a row.
- [x] The app checklist and `a6g ready`, with the lines that need no hosting first.
- [x] One test per acceptance criterion, phone Safari, page budgets, and tests that assert nothing found.
- [x] Prototypes for big bets; related findings grouped into one branch.

**Done when** walkers find at least 70% of the 86 defects, at no more than 10% of a team's spend.

**Left:** the bench is built, for walkers too on a team that gives branches environments of their own, and has never run with
Claude, so nobody knows how many of the defects walkers find.

### 4. Any machine, each member boxed in

- [x] `Machine` and `Runner`, with macOS and T3 Code moved behind them and nothing else changed.
- [x] Linux: systemd for launchd, a secret store for the Keychain. T3 Code documents running without a screen there.
- [x] Each member in its own container: its worktree, its tools, and only the hosts its team lists. Claude Code's own
      sandbox isn't enough: its docs say it "isn't a security boundary", and it doesn't cover the file tools or hooks.
- [x] The factory's records outside every container, and verdicts signed with a key no member can reach.
- [x] Claude through an API key, Amazon Bedrock, Google Cloud or Microsoft Foundry, with allowed models by team.
- [x] An environment for each branch, with a copy of the database, so tests, walkers and migrations run before the merge.

**Done when** the same team passes the same suite on both systems, and a set of escape attempts (forge a verdict, read a
secret, reach another host, write another member's files) all fail.

**Left:** Claude Code in a container, a Linux machine with T3 Code, and the cloud routes. The members' image needs about 7 GB
of Docker's disk. T3 Code's planner stays outside the containers.

### 5. Release and run

- [x] Previews of a branch or cycle, deployed by code, where you've allowed it for that team.
- [x] Feature flags, release notes, and a release record: what's in it, its evidence, how to undo it.
- [x] Promotion to production by you, with one confirmation. Health is watched, and it rolls back by itself if it fails.
- [x] Errors, uptime, support messages and usage arrive as requests, joined to the release that caused them.
- [x] A backup restored, and a rollback done, in rehearsal, on a schedule.
- [x] Package and framework updates as routine work; other languages at the depth JavaScript has.

**Done when** a team releases every cycle, a planted fault becomes a reproduced task without you, and a rehearsed
rollback works.

**Left:** a real host, tracker, database and audit tool. Previews can't be used with members in containers yet.

### 6. Organisations

- [x] Organisations above teams, with groups, and every query scoped and tested for leaks between them.
- [x] Single sign-on (SAML and OpenID Connect) and automatic joining and leaving (SCIM). Better Auth, which the web app
      uses, has both as add-ons.
- [x] Access roles an organisation defines; approvals by named people, and by two where it says so.
- [x] Each right the Constitution gives "the operator" held by a named person or group.
- [x] Rules an organisation locks, with the reason shown to teams.
- [x] One audit trail for people, code, agents and machines: tamper-evident, exportable, kept as long as they choose.
- [x] Retention, export and deletion by organisation. Every ask to a machine signed, not only the two that are today.
- [x] Budgets and spend by department.

**Done when** no test can read across two organisations, a person removed from the directory loses access within
minutes, and any merge can be traced from request to production.

**Left:** a real identity provider and directory. Naming who may release to production waits until something holds to it.

### 7. Fits their tools

- [x] A GitHub App with its own narrow access, and merging through the host's pull requests and required checks, as an
      alternative to the local queue. Then GitLab.
- [x] Their CI as the gate, or part of it.
- [x] Jira, Linear and GitHub Issues in step both ways; Slack and Teams for questions, approvals and reports.
- [x] Webhooks out, signed events in, a versioned API, and an MCP server for the factory.
- [x] OpenTelemetry out. Claude Code already reports cost and tokens that way.

**Done when** a team works for a week with its board, reviews and questions in the customer's own tools.

**Left:** the real GitHub, GitLab, Jira, Linear, Slack and Teams. Each was written from its published API and tested
against a stand-in. A host's own merge queue isn't supported.

### 8. Ready to buy

- [x] Signed releases, an installer for Linux and Kubernetes, upgrades that can be undone, versioned data.
- [x] A second lead that takes over safely; backups, and a restore that's been timed.
- [x] A support bundle with nothing private in it; health and status pages.
- [x] Documentation for administrators, security teams and developers.
- [ ] A licence, terms and a data agreement: for a lawyer, and only if it's sold.
- [ ] A software bill of materials, a vulnerability policy, an outside penetration test, and the controls a SOC 2 audit
      checks. The test, the audit and the legal documents need outside people, and an audit watches for months.

**Done when** someone who has never seen the factory installs it, runs a team, upgrades it and restores it from the
documentation alone.

**Left:** a script does this from the guide in an empty home on this Mac, against a stand-in for T3 Code; nobody who has never
seen the factory has. Linux, the container image and the chart have never been run. The bill of materials, `SECURITY.md` and
a list of SOC 2's controls exist; the penetration test, the audit and the legal documents don't.

## How parity is kept

1. **The ledger is a test.** All 48 hand-offs, 18 background jobs, 50 commands, 45 settings, 10 policies, 11 roles and
   36 pages are in [parity.md](parity.md).
2. **The replay is a test.** `classic` makes the same decisions on the four teams' histories.
3. **Today's 1,077 tests stay,** and change only where a sentence they check does.
4. **Everything new starts off.** A new release changes no team until its file or its pack does.
5. **One release back always works.** New stored fields are optional.

## What the Constitution would need

| Article         | Today                                                | Change                                                               | M   |
| --------------- | ---------------------------------------------------- | -------------------------------------------------------------------- | --- |
| 2 and 4         | Code may start members and merge, where the map says | Done on this branch                                                  | 0   |
| 1 and 4         | Scripts compute the finish line                      | A journey closes on walks as well as specs                           | 3   |
| Foundation, 12  | Built on T3 Code and macOS                           | T3 Code first, behind an interface                                   | 4   |
| 7               | Never deploys unless unlocked                        | Previews by code once unlocked; production always a person's         | 5   |
| 3, 10, Part III | "The operator" is one person                         | Each right belongs to a named person or group, one person by default | 6   |

## Risks

| Risk                                                                   | What the plan does                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **It's too much.** Four stops exist because any could be the right end | Each milestone has to prove itself on a real team before the next starts                           |
| **Claude's terms**                                                     | See below. Settle before anyone outside uses it                                                    |
| **T3 Code is young** (0.1.x), and the factory reads its database       | `Runner` in milestone 4. A second runner only if isolation or takeover can't be done with T3 Code  |
| **Configuration nobody understands**                                   | Packs first; every rule drawn; `explain`; try before use. A setting needs a team that asked for it |
| **A rule change becomes the way in**                                   | Changes are signed and confirmed with a code; the floors aren't settings; the lead checks again    |
| **More checking costs more than it finds**                             | The bench measures defects found per dollar; walkers have a cap                                    |
| **Quality drops as the planner steps back**                            | Shadow, then half, with limits that turn it off                                                    |

**Claude's terms.** Anthropic doesn't let other companies' products offer Claude.ai sign-in, or send requests through
people's Pro, Max or Ultra plans on their behalf. Customers can't resell Claude usage either. A customer may sign in to
an unmodified Claude Code with their own plan, but plan limits "assume ordinary, individual usage". So a sold version
should run on each customer's own API key or cloud provider.

## Decisions to make

The operator asked on 2026-12-22 for all of it to be built. The code follows each recommendation below; the trial itself is
still theirs to start.

1. **Who is it for first?** Recommended: your own teams through milestone 5, then one pilot customer who hosts it
   themselves, one organisation per installation. Hosting many customers together is a different business, with the most
   risk in keeping them apart.
2. **May a team deploy previews?** Recommended: yes, unlocked per team, with made-up data. Production stays yours.
3. **Where do branch environments run?** Recommended: one Linux machine you control. This Mac is already full: most of
   the 2,981 starts it refused were because it was busy. A cloud service would put code and test data somewhere new.
4. **Which team is the trial?** Recommended: the busiest one. It has the most merges to compare and the 86 known defects. It's
   paused, and running it spends its budget.

None blocks the first code. The fourth is needed for the trials in milestones 0 and 1, and the first decides whether
milestones 6 to 8 are worth building at all.

## Decided while building

Choices made on the way that the operator might have made otherwise. Each is in the code as said here.

- **Done (3).** "Done" is always computed; nobody can tick it. The lawful lines need the operator's signature, good for a
  year. Two clean walks differ in person or device. Walks may take 10% of 30 days' spend. A group holds at most five
  findings. A prototype never merges.
- **Containers (4).** With them on, a team needs `board: tasks`, `isolation: strict` and a year-long token for each
  subscription. Previews and practising a rollback are refused with them for now. With them off, a member can reach
  whatever this machine keeps, production's keys included: `a6g check` says so.
- **Releases (5).** Only the operator, at their own terminal. A release stops a preview that's being made, which is done over
  after. A preview whose script can't be told isn't made. Update chores stop at five open. An advisory with no severity
  counts as high. What comes back from the live app is capped at 20 an hour and 60 a day of each sort.
- **Organisations (6).** Work whose approval doesn't stand is refused at the merge. A signed pause or budget that's deleted
  from the database stays in force. A new `BETTER_AUTH_SECRET` means setting each organisation's sign-in up again. If the
  site can no longer read organisations it once saw, every page stops. Taking someone out asks for no code.
- **Connections (7).** Rules pushed on the host wait for `a6g harness allow`. A tracker may file four requests an issue a day
  and 50 in all. Only GitHub Actions' or the project's own pipelines count as the gate's CI.
- **A second machine, backups, releases of the factory (8).** Taking over is by hand unless `tasks.takeOverAfter` is set. An
  upgrade goes back one release. 14 backups are kept, not encrypted. The operator makes and keeps the key releases are
  signed with. On a team that takes only signed asks, what was approved on the old lead itself is put to the approver
  again.
- **The audit of it all.**
  - A paused team still reads its live app's errors and outages, tells the operator, and takes previews down. It starts
    nobody, and puts off practising a restore or a rollback until it's resumed.
  - The team's checks on a proposal hold a finding the planner may approve too, not only what goes to the approver.
  - A step that couldn't run (no script, not a program, out of time) says nothing of the branch: it's tried again, then
    raised.
  - A change to the map that would never happen is refused, with what to say instead.
  - A pack's quiet ticks start when its code does (`half`, `on`). Asked for in the team's own file, they hold in any mode.
  - A hold (`a6g task hands-off`) also stops a merge that waits to land. One queued by hand after the hold goes through.
  - What another machine put live can be taken back from the new lead (`a6g release rollback --to`), only by scripts trusted
    and secrets kept there ahead of time.
  - After a takeover, webhooks start from the takeover: what happened in the minutes before it, nobody sends.
  - `a6g unregister` refuses while something is up that only this machine takes down, unless it's forced.
  - On the web app, checks and schedules can be added and changed from the steps and roles the team has. A step's command
    and a role's instructions stay files, since they decide what runs on the team's Mac.

## Left out, and what would bring it back

- **Moving the drawing to change the rules.** The form on the diagram does it; a stray drag shouldn't change a merge.
- **Scripts inside the map.** Registered steps cover it without the merge queue's rights.
- **Stages of a team's own.** Checks cover it. Back if a real team can't express its process.
- **Models other than Claude.** Back if a customer needs one; `Runner` leaves room.
- **Low-risk reviews in batches, and fewer proposals, in the `fast` pack.** A review holds for one exact commit, so a batch
  would still be a verdict for each, and groups (`a6g task group`) already share one where the findings are related. How
  many proposals are made is the pace's and the direction's to say. Back if `a6g metrics --spend` on a team running `fast` shows
  low-risk reviews, or deciding on proposals, among its largest costs.
- **Many customers in one installation, a marketplace of packs, a phone app.** Back once there are customers to ask.

## Sources

- The factory at 0.8.37: `README.md` (Known limits, Across machines), `CONSTITUTION.md`, `lib/`, `web/server/access.ts`.
- The four teams' histories: 1,889 merged tasks (see [dispatcher.md](dispatcher.md)).
- [Claude Code: legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
  [sandboxing](https://code.claude.com/docs/en/sandboxing), [monitoring](https://code.claude.com/docs/en/monitoring-usage).
- [T3 Code: remote access](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md).
- [Better Auth: single sign-on](https://better-auth.com/docs/plugins/sso),
  [1.7 release notes](https://better-auth.com/blog/1-7).
