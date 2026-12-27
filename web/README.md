# Anything Factory web app

A small Next.js app, on the same MongoDB as the teams' task graphs, where people beyond the operator's machine send
**requests** to a team and follow its work, members **suggest tasks** for the planner to triage, and the operator
**adds tasks**, **decides on proposals** and **answers what waits on them** from anywhere, switching between the teams
they run, and everyone chooses what they're **emailed** about. The plan is
[docs/plans/web-app.md](../docs/plans/web-app.md).

It has no rules of its own. It imports the factory's task code from `../lib/tasks/` (no copies) and writes only through
it: a request is the factory's `addRequest`, a person's stakeholder record its `stakeholderFor`, a task its `addTask`,
and an admin's decision its `decide`, as the operator, with the team's approval rules from the `teams` document
`a6g register` publishes. An approval from the web is exactly `a6g task approve` by the operator, and a task an admin
adds is exactly `a6g task add` by the operator (`--approved` when they approve it as they add it). A member's
suggestion is a task in `triage` by `stakeholder`. Either way the task records who added it, as their stakeholder id
(`from`, and in its first history event), never their name: the board shows them as "you", by name to an admin and by
role to anyone else.

## Who sees what

| Role                        | Sees and does                                                                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **admin** (the operator)    | everything, on every team; adds tasks; decides proposals; reviews what the team decided for them and sets its working agreement; invites, changes and removes people; sees senders' names and emails |
| **member** (of a team)      | the board, journeys, the graph, recent merges, each task and every request (senders by role, never by name); reads what the team decided for the operator; sends requests; suggests tasks for triage |
| **contributor** (to a team) | the team's overview (status, journeys, progress counts) and their own requests; sends requests                                                                                                       |

Admins and members also see the machines they've linked to their account (`a6g connect app`) and the teams each runs,
and may unlink them; an admin sees and may unlink every machine, and sees whose it is. A team's card names only the
machines of its members and admins that run it: a member of another team may link a machine whose report names any
team, but it says nothing about where this one runs.

Anyone may create an account (below), and a new account is on no team: its Teams page is empty and says an admin adds
them to one. People lists everyone, on a team or not; inviting an address that has an account puts that account on the
team.

Roles are per team (a member of one team can be a contributor to another). The rules are in `server/access.ts`; every
page and server action asks there, and `tests/unit/access.test.ts` proves them. The team's agents still see a request's
stakeholder id and role only: names and emails live in the accounts and the stakeholder records, never in a task or a
request (Article 8).

## Organisations

With none set up, every team is in one place, the admin holds every right, and nothing on the site speaks of
organisations. An admin sets one up at `/organisation`, from a line on People; from then on the header links to it.

- **Its admins may change its name** on its page. Its short name, which addresses and records use, stays. The change is in
  its audit trail.
- **An organisation has teams,** and a team is in one at most. Only the installation's admin says which: it's what one
  organisation may see. A team in none is as it always was. Putting a team in takes its role from whoever has one on it
  and isn't in the organisation; the form names them first (the installation's admins keep theirs). Someone given a role
  on one of its teams since is on the organisation's page, "From outside, on its teams", to take off.
- **People have a role in it, on all its teams:** its admin (everything on its teams and in the organisation, nothing
  outside it), a member, a contributor, or a role it defines. **Groups** are people who belong together, with teams of
  their own and, if you like, a role on those.
- **Nobody gives a role that allows more than they may do themselves,** nor changes, takes out or erases someone who
  may do more. A role that allows more than a member's takes a code to give, and so does each change to a group that has
  such a role or holds a right. Taking someone out takes no code: with it go their groups, their rights and any role on
  the organisation's teams. The last admin can't leave or step down until there's another.
- **The operator's rights can be named people's** (`/organisation/<id>/access`): approving proposals, setting the
  direction, changing the rules, allowing a commit, storing a secret, running the teams. Releasing to production can't
  be named yet: its operator does it at the team's own terminal. Name people or groups for a right, and only they do it
  on the organisation's teams, the installation's admin included. A right may ask for **two different people**: the
  first yes waits under **Approvals** (`/approvals`, in the header while something waits) until a second of them gives
  theirs, with an authenticator code, for a day at most. Those who may agree are emailed when it starts to wait, and whoever
  asked if it's refused or runs out, as each of them chose (`/account/notifications`). How each of the last 30 days'
  ended (done, turned down, run out, or refused by the team's Mac) stays on that page, for whoever asked and whoever could
  have answered. The second is shown all of what it
  would do; if that reads otherwise by the time they agree, it's asked for again. A right nobody is left to hold is held
  by nobody: what would leave it so by hand is refused, and where a directory does it the right stays shut and the
  organisation's admins are emailed. Pausing and stopping are never held back. Who said yes goes with the ask, and the
  team's Mac checks it again (`lib/control-trust.ts`), as every command at the terminal does.
- **It may lock rules** (`/organisation/<id>/rules`), each with a reason its teams read: who approves proposals, what no
  agent may do, which models, which hosts, what code may hand off, what each team may spend a day or a week. A team may
  be stricter, never looser: its Mac holds it to them within a minute (`lib/layers.ts`), and its settings page says
  which hold and why.
- **Its own sign-in** (`/organisation/<id>/sign-on`), with OpenID Connect or SAML, for the **domains it proves** with a
  TXT record. Its people choose "Organisation" on the sign-in page and give their work address; it signs in nobody of
  another domain. It may be **required**: a session begun another way then does nothing until it goes through it. Such a
  session lasts a day. Whoever has an authenticator here is still asked for its code. Only an admin of the organisation
  changes its domains, its provider or its directory, with a code, and every admin is emailed what changed and who
  changed it. It vouches for its own organisation alone: an account with a part elsewhere too (another organisation, a
  team outside this one, the installation) isn't signed in through it until its person allows that, on their account
  page, from a session they opened another way; setting the provider up again asks them again. An API token stops when
  its person's sign-in is due, as their browser does. **A linked Mac goes on running its teams** (it's a machine, and a
  team mustn't stop overnight because nobody signed in), **but stops when its person is removed or turned off.** The
  provider's client secret is kept sealed with `BETTER_AUTH_SECRET`: with a new one, set the provider up again. The
  OpenID Connect request carries PKCE and a state tied to the browser, and no nonce, which `@better-auth/sso` doesn't
  send: with a provider that ignores PKCE, the state alone holds the answer to the browser that asked.
- **Its directory** (SCIM 2.0) can say who the people are: someone it turns off or deletes is signed out everywhere at
  once and can't sign in again until it turns them back on, and their Macs' keys stop. Its groups fill the
  organisation's groups you name for them, which nobody then fills by hand. It shuts out only an address in a domain the
  organisation still has proven; anyone else it just takes out of the organisation. It may change the address of an
  account it made, until that account has a part elsewhere too. Without a directory, someone who has left is out within
  the day their session lasts.
- **The installation's admins are nobody's to sign in, hold up or remove:** no provider or directory reaches their
  accounts, so one that breaks, or is taken over, locks nobody out of the installation. That's the break-glass account.
- The organisation keeps people by their account's id only; names and addresses stay in the accounts, as ever.
- **An audit trail** (`/organisation/<id>/audit`), its own and one for each of its teams: what people did on the site and
  what the team's Macs, code and agents did, each entry carrying the hash of the one before. "Check it now" finds one
  that was changed, taken out, moved or cut off, against the last entry this site saw, which it keeps with the accounts,
  where no Mac's connection reaches; what it found stays on the page. A team that moves starts a new part of its trail:
  what's before stays with the organisation it had, which reads, exports and keeps it by its own days. It can be taken
  away as JSON lines (`a6g audit verify --file` checks them) or CSV.
  Kept for good, or the days you give. Nothing waits for it (`server/trail.ts`): an entry that can't be put in is in the
  app's log, and counted in the trail. What was refused is in the installation's own audit log alone.
- **A copy of everything, and deletion** (`/organisation/<id>/data`): what's kept of the organisation as JSON lines, and
  of a person as JSON: what it holds of them, which is their roles, their groups and what they did there. Their ways of
  signing in, sessions, machines and tokens, and erasing the account, are its admins' only for someone at an address in
  a domain it has proven with no part elsewhere; otherwise they're the installation's admin's. **Erasing a person**
  takes away their account, their ways in, their machines' keys, their part in every team and their name on each team's
  record; what they wrote stays, and the trail, which has their account's id alone, still checks out. **Deleting an
  organisation** is the installation admin's; it takes its teams' records too only when asked, and only when no Mac runs
  them. Its own entry goes last: a deletion that stops half way is finished by asking again, and a new organisation of
  the same name starts with nothing left over. Each takes a code, and says what it couldn't remove
  (`server/records.ts`).
- **What departments spend** (`/organisation/<id>/spend`): each group's teams, today, this week and over 30 days, with a
  budget the group's teams share. At it each team's Mac pauses its team, as it does for the team's own; resuming one
  doesn't get past it, raising the budget does.

Everything is asked in one place, `server/access.ts`. `tests/unit/organisations.test.ts` fails when a page, server
action or API route in the file tree asks nobody, and `tests/e2e/isolation.spec.ts` walks every one of them, and every
Better Auth endpoint, as the admin of another organisation, and finds nothing to read or change.

## Pages

- `/` Teams: the teams you can see, each a row that folds. Shut, it says the team's state and the same four figures
  on every row (what waits on you, who's at work, what it spent today, its last merge). Open, it shows where the work
  stands, the planner, members at work by role, the machines it runs on (for members and admins: its lead first, and
  any not reporting), its subscriptions, aim and last merge, what it spent against its budget (admins), and links to
  its pages. What's open is kept in the browser; **One at a time** shuts the rest when one opens; `/#<team>` opens
  that one. The figure of what waits on you is a link to it. A team whose lead hasn't reported for 15 minutes is marked
  "no Mac runs it" (here and on its pages). For an admin, above the rows: the projects their Macs are starting, each
  with how far it has got (one under way can be stopped, with a code: its Mac ends what it runs for it and registers
  nothing; one that waits says behind which, since a Mac sets up one at a time), and **Start a project**; below them, the teams the linked Macs run that this page doesn't
  show and why (tasks in files on that Mac, with each step that brings them here, or not published yet), and the teams
  taken off the site.
- `/new` Start a project (admins): which of your Macs runs it, what to build, and where the code comes from (a new
  repository, on GitHub too when the Mac is signed in there; one in its folder; or one on GitHub by `owner/name`,
  cloned, or forked to the Mac's account when that can't push to it, with a tick to trust someone else's code), its
  base branch, who chooses the platform and the stack, its aim (a finish line or cycles), who approves new work, how
  readily it asks, what it may do on GitHub, a budget, the subscriptions in order (the planner, and builders and testers, may have an order of their own), whether it starts once set up or
  waits for you, and your authenticator's code. A Mac on an older factory is offered only the choices it reads;
  Machines says which GitHub account a Mac uses. Every Mac linked to your account is listed: one that can't be asked
  yet (not turned on, an older factory, no report yet, or one that would see no ask: no database it can read, or no
  watchdog) says why and what to run on it, and can be chosen by itself once it reports, with what you've typed kept.
  One that sees an ask and would stop at it (T3 Code or Claude Code missing or not answering, no subscription open)
  can be chosen, and says what and what to run (the report's `health.needs`). The form stays on the Mac it shows: when
  the one you came for can be asked after all, it offers it. `?machine=<id>` opens the form with that Mac chosen. It
  records a control of kind `start` under the new team's name (`lib/tasks/start.ts`), which the Mac picks up within a
  minute and answers step by step; the Teams page shows each step, and for one that stopped: why, what the failing
  command said, what to do, and the command to run, until the Mac says the team started (also one its operator
  finished by hand there) or an admin clears it. Asked again, it opens as you left it, on the same repository, which is
  that name's own though the Mac no longer offers it. One whose Mac has said nothing for an hour and a half, longer
  than any step takes, or isn't linked any more, says so and can be cleared or asked again; it's under way again if the
  Mac says another step. With no Mac that starts projects yet, the page lists your Macs the same way in place of the
  form. That's turned on at the Mac's terminal (`a6g connect app --projects <dir>`): it can't
  be turned on from here. The plan is `docs/plans/run-from-the-site.md`.
- `/machines` Machines: your linked machines (an admin's: every one, with its owner), one that needs someone first, then those reporting, each with
  its last report and the address it came from, when it was linked, whether it starts projects (and in which folder),
  and the teams registered on it: lead or worker, state, planner, members at work and checkout (a team whose tasks
  are in files is named, with no pages here); and Unlink. A machine with a problem says it at the top of its card,
  worst first, lit at its left edge (red when its teams can't run, amber otherwise), each line opening on what to do:
  stopped reporting while it runs a team, T3 Code not answering, its watchdog not installed or not running, a team's
  Docker engine down, T3 Code or Claude Code outside the range its factory supports, and what `a6g doctor` found
  (`server/machine-health.ts`, from the report's `health`). A machine that's well, or whose factory doesn't say, shows
  nothing more. `/machines/link`: where `a6g connect app` sends you to look
  up its code, check it, and approve or refuse it.
- `/subscriptions` Subscriptions: the Claude subscriptions on the machines you see (an admin, every linked one's), one
  per login however many Macs report it, named by the address it signs in with (its names in a6g beside it, and said
  to share its limits when two folders sign in to it), as T3 Code's Usage page shows them. **Limits** (the default):
  a card per window (the five-hour session, the week, a model's own week, extra usage by the month) with how much of
  the pool is left, whether it's going faster than the window runs, and a bar with each subscription's part: what's
  left of it, its used part hatched until it resets, where even use would be by now, and a dashed mark where the
  factory's teams stop (`a6g subscriptions limit`); then each subscription's plan, Macs, teams and whether it's closed
  to them.
  **Cost** and **Tokens** over the past 24 hours (by hour) or 7, 30 or 90 days: the total and each subscription's,
  a chart (read with the arrow keys too), processed, cached, uncached and output tokens and what the cache saved,
  dollars and tokens by type and by speed, and a breakdown by model (each opens its own figures) or by day. Narrowed
  to one machine, one subscription, or one of its names in a6g (what that name used, its teams and its limits);
  most used first (of the week, or of the cost or tokens over the window) or A to Z; what's shown is in the address.
  A Mac on a factory before the addresses names its subscriptions as a6g does. Usage is every session on the Mac (the
  operator's own too) at `lib/prices.ts`'s prices: a model with no price there counts its tokens and says so.
- `/t/<team>/add`, as an admin, **Approve it now**: the task goes straight to the builders.
- Beside a team's name on each of its pages, for admins: **Stop** (a pause now), **Pause…** (its choices in a dialog:
  after the work under way, after chosen journeys, or now) and, once either is asked, **Resume**; and **⋯**: Resume
  with a note, restart the planner or the environment, upgrade the factory, wake the team, and delete it (its name
  typed and an authenticator code: paused now and off the site at once, then unregistered by its Mac, its files and
  history kept). Each completes at once and says so in a toast; the actions record a control of kind `action` that
  the lead's watchdog starts within a minute (`a6g act`), whose word on it (`acted`) the overview shows. Every in-place
  button on the site works this way: the page refreshes where it is, and a toast says what happened. Then
  the Settings key (its sliders alone, named in its title), which opens the team's Settings.
- `/t/<team>` Overview: status, progress, journeys (and which are due their verification); for members and admins the
  graph (the factory's own `layout`, as SVG, a team decision a rounded box with its day and lines to what came
  after it) and recent merges. For admins, Status also says how far each subscription
  the team spends on is through its week: how much is used, when it resets, and when, at the week's pace so far, it
  would be used up (once six hours of the week have run), with a way to the budget. Then **Controls**: while it's
  pausing, what's still going and what can't move without you; once paused, the report of where it stands; what came
  of each action; and what was asked lately. Each control goes in the audit log; the lead's watchdog applies it within
  a minute (until then the panel says it's waiting for the team's Mac). Then **Spend**: what its tokens would cost on
  the Claude API today, this week and in all (against the budget, when there is one), each of the last 14 days, and
  the journeys and tasks that cost the most, with a way to **Where it went** and to the budget on Settings. Once the subscription is measured
  (`a6g subscriptions`), every figure also shows its share of a subscription's week, and the panel what the
  subscription's own usage report says. Before it, **Macs**: each Mac the team runs on, with its part, who is at work there and
  on what, when it was last heard from and what was spent on it, and behind ⋯ its subscriptions, a limit on what the
  team spends there, making it the lead and taking it off the team, each with a code. What a Mac was asked shows on its
  line until it's done, step by step, and one that stopped says why and what to run.
- `/t/<team>/macs` Put another Mac on the team (admins, with a code): one of your own linked Macs that starts projects,
  the rest listed with why they can't; whether you trust the team's code there, when the repository isn't its GitHub
  account's own; which of its subscriptions it runs on; and, before you agree, that the team pushes its work to its
  repository from then on. The control is `mac`, signed and addressed to that Mac alone, and its word on it is `mac-said`.
- `/t/<team>/spend` Where it went (admins), from the overview's Spend: every dollar the team spent in the last 7 or 30
  days, or ever, by the member that spent it (its role, with its share and how many members, each a thread, where
  that's known), each folded to the tasks and reasons it was for; the costliest tasks, each with who spent on it; what
  had no task, by reason, in words; and the tasks the watchdog stopped for spending without moving forward.
- `/t/<team>/settings` Settings (admins), from the ⚙ key beside the team's name or its tab: how the team runs, in one
  place. **Budget**: what it has spent today, this week and in all against the budget, how far its subscriptions are
  through their week, and the budget itself (a day, a week, in all, and whether a new day or week resumes a team it
  paused), set with an authenticator code like a pause, in dollars or in percent of a Claude subscription's week (over
  100% for more than one subscription's worth), which holds nothing until the Mac has measured a week. The team's
  limits on single subscriptions (`a6g budget --account`) are listed there and stay whatever the budget becomes; a
  change of what it's in takes them away, and is refused until that's ticked. Then **Subscriptions**: the Claude subscriptions on the team's Mac with
  how much of each one's week is used, the order the team takes them in and whose order it is, what each role runs on
  now, and a form that changes the order for every role or for one, with an authenticator code. It records a control
  the lead's watchdog applies within a minute, as `a6g subscriptions use` does at the terminal; a team whose Mac
  doesn't report its subscriptions (an older factory version) is told where they're chosen instead. Then **Working
  agreement**: its level in force and who set it, and the way to its page (below), where the Settings tab stays marked.
  Then **On the site**: a team no Mac runs can be taken off the site, with an optional note, and put back the same
  way; for one a Mac runs, deleting it (⋯) or the command that unregisters it there, which takes it off too. A team
  that's off isn't on Teams, in Waiting on you, the header's count, the emails, the team switcher or the invitations;
  its pages still open from a link, each saying it's off, with a way back on to its Settings. It records a control of
  kind `retire` or `restore` (and `a6g unregister` and `register` record them too); only the app reads them. Stopping,
  pausing and the rest stay beside the team's name. The machine-wide limit (`a6g subscriptions limit`) is set at the
  Mac's terminal: the Subscriptions page shows where it stops the teams.
- `/t/<team>/map` Hand-offs (admins), from Settings: who does each hand-off, how much code does, and the team's own checks
  and schedules, as its Mac last reported them. A change is tried on the team's history or saved with a code, and its Mac
  checks it again and commits it. A step's command and a role's instructions are files in the repository, not typed here.
- `/t/<team>/inbox` **Waiting on you** (admins), with its count on the tab, in the header on every page (all teams:
  `/inbox`), on the Teams page and at the top of the overview: each question the planner or the approver put to the
  operator, and each block raised to them (a block the team sorts out, or that waits on other tasks, isn't listed).
  Each is a card read from the top down, each line clearer than the last (`components/inbox.tsx`): its title (the
  `ask`'s headline, or the task's title), alone; a grey line of facts, what makes it pressing first, as chips
  (blocked, what it holds up), then which task, the other waiting item it goes with, and how long it has waited; why
  it's theirs, in the one line of the team's reason that says so (`components/ask-text.ts` `whyLead`), with a "more"
  that opens the whole reason in its place (`components/gist.tsx`); then the answer, the team's recommendation said
  once, whole, where it's acted on: on the lettered option it picks (the ask's own options, or ones read out of the
  task's words, "(a) … (b) …"), "Team recommends:" and its reason under the option's name; for a recommendation that
  names no option, under the yes of a yes or no, whole, its verdict in bold; and under a title that isn't a question,
  where the recommendation is the ask, in full under the title as what the team proposes, over Agree or Disagree. None
  is chosen for them. Under the answer, **More detail** opens in layers, the plainest first: how the question as the
  team put it, or the task's brief, opens; the task by its own name, its journey, and who asked; the team's notes,
  newest first, with how the newest opens on their line (but one that only repeats why it's theirs); the rest of the
  brief, a line to open; where the recommendation comes from (said to be missing for one raised before); the rule that
  asked; what it holds up; and skipping the question to approve or reject the task outright, with what that does. On
  `/inbox` a team's name stays in view over its items. Blocked work comes first, in a team and on the page, then what
  has waited longest; what's answered is folded at the foot, past a lighter rule of its own. Where the team's council
  weighed the question first (`lib/tasks/council.ts`: the task's `council`, which its `ask` names), the options keep
  their letters in order, each with its confidence (the council's score for it, 0 to 100), which opens what each seat
  scored it and why; from there, the whole council opens over the page: what came of it, the ranking, each seat's
  reasoning and what it said in the debate, and the lead planner's line. A council still sitting, one too few seats
  sat on, and one nobody sat on (which scores nothing) each say so in a line. An answer is an option, the
  recommendation or the admin's own words, with anything added: the factory's `answer` (`lib/tasks/answer.ts`), a note
  by the operator marked as the answer, which leaves the task where it is. The lead's watchdog passes it to the
  planner within a minute, which records it in its decisions and moves the task on; until then it's under "Answered,
  with the planner" (marked when the planner hasn't acted for 15 minutes), and once it has, under "Settled this week".
  "Or decide it yourself" approves (scored work only, never a research question) or rejects, as on Decisions, and
  comes back here. Under a team no Mac runs (no report for 15 minutes): an answer waits until one does. A block raised
  for a key only the operator holds says where it goes and on which Mac ("Goes to:
  `sst secret set StripeKey --stage production`, on studio"), and offers the secret's field and a code from the
  authenticator (see [Setting a secret](#setting-a-secret)).
- `/t/<team>/board` Board (members and admins): a lane per step of a task's way through the team, left to right:
  Triage, Proposed (escalated and researching marked), Approved (in claim order, with what each waits for), Building
  (which role on which machine, and the lease left or run out), Review (branch, commit, rounds of changes), Blocked
  (only when something is) and Done (the newest eight, with a count of the rest and of what was rejected; "show them"
  opens `?done=all`, every done task and a Rejected lane). Each card says who it came from ("suggested by", "added
  by", "requested by" for work the planner made of a request, or the team role) and links its journey. Journeys aren't
  cards. The lanes run to the window's edge and scroll sideways when they don't fit. A team with no tasks yet gets one
  empty state. The board shows the work; moves stay with the team (claims, review, the merge queue) and the Decisions
  page.
- `/t/<team>/graph` Graph (members and admins): the task graph by level, in BetterDiagrams' own editor
  (`@mosphere/better-diagrams`, read-only), from the factory's `levelDiagram` (`lib/tasks/graph.ts`). The journeys are on
  the top level (C1), with a card for the work in no journey (opened at once when a team has no journeys); double-click
  one, or its ⊞ count, to open its tasks a level down (C2), and a journey inside it a level further (C3, and so on: a
  level for every `parent`). Each level puts a card after the cards beside it that it waits on, a dependency between
  tasks in two journeys showing as one between the journeys. Only approved work is a Task card (done once merged, in
  progress or in review, held by the member's role on its machine), so the editor's own reading of it holds: ready
  when nothing it waits on is open, and the plan's progress. Work waiting for a decision, a question put to the
  operator, blocked work and approved work after something that isn't a task card (a journey, unapproved or blocked
  work, a rejected task: the editor would read it as ready) each have a card that says so, and what a blocked task
  waits on is a dashed line. The editor's checks leave out what doesn't fit a task graph (tasks with no dependencies,
  nobody holding open work); a deadlock still shows. Each card links (↗) to the task's page. The level is in the address (`?at=<id>`), which a task's
  page links to ("In the graph"); the breadcrumbs and Esc come back out. The overview's graph links here.
  For those who may read the decision log, what the team decided in the operator's place is drawn too (`lineage`): a
  decision it flagged, its council's among them, or one that work follows from, is a Team decision card on the level
  of the task it was decided on, in the column that task would have had. It carries the day it was made (by the
  reader's own day: the page dates it in UTC and the browser dates it again), who decided and how it was reviewed, an
  arrow to each task it was decided on ("decided") and each that follows from it ("led to"), and ↗ to its record;
  `?at=<decision id>` opens the level it's on, which the record links to. An overturned one is dimmed.
- `/t/<team>/add`, from the board's button: Add a task (admins: a proposal, or approved as it's added, under a
  journey, after other tasks) or Suggest a task (members: title, kind, how bad it is for a bug or a UX problem, and
  what's needed, at least 20 characters; it goes to triage, and the planner never approves it itself: it makes it its
  own proposal for the approver or the operator).
- `/t/<team>/tasks/<id>` (members and admins): one task, as `a6g task show` prints it: where it stands, its journey and
  dependencies, who holds it, who it came from, its gate and score, notes and history (people in it said as you may
  read them). For an admin, a proposal or a task in triage has a Decide button, and a task blocked on a secret the
  same form as Waiting on you. The board, journeys, merges, the Decisions page and a request's page link here.
- **Switch team**, beside each team's name: the other teams you follow and their state, keeping the page you're on.
- `/t/<team>/requests` and `/t/<team>/requests/<id>`: the form, the list, and each request with its status, the tasks
  it became and theirs, notes and the reason when it's turned down. Contributors see their own.
- `/t/<team>/proposals` Decisions (admins): every proposal that isn't settled, grouped by whose turn it is (`turnOf` in
  `server/views.ts`): "Escalated to you" and "Yours to approve" (by the team's `approval`) are the operator's; "With the
  approver", "Answered, with the planner", "Being researched" and "In triage" are the team's, and can still be decided
  here. When none is the operator's it says so, and Teams counts only theirs beside Decisions. Each proposal comes with
  who it came from, its gate and score; approve with a note, reject with a reason, send back for research, escalate.
  Tasks in triage come last, for when one can't wait for the planner.
- `/t/<team>/decided` (members and admins; the tab reads **Decided for you** to an admin, **Decision log** to a
  member): the decision log, every question the team answered in the operator's place (`a6g decision record`). What's
  flagged and not reviewed comes first, then what stands, then what was overturned. Each says what was chosen, what
  that follows from, what was weighed, how it's undone, its tasks, and why the operator wasn't asked: the rule of the
  working agreement, and the version in force then. An admin agrees with one or overturns it and says what to do
  instead; a review the team's Mac hasn't written onto the record yet says so, and an overturned one shows what the
  planner noted it did. The tab counts what an admin has left to review. The app only reads decisions: a review is a
  control, as a pause is, which the lead's watchdog writes onto the record and, for an overturn, passes to the planner.
  A decision the team's council settled (a question the agreement asks, on which every seat ranked the same option
  first) says so, shows each option weighed with its score, and opens the whole council: each seat's reasoning. Where
  the seats settled on an option only as changed (each seat that differed named its change, and every seat then took
  it), the decision is the option with its changes, and the council's view has the last question: the option, each
  change and whose it was, who would take it and who wouldn't (`lastQuestion`, `server/council-view.ts`). The same
  view shows what each seat reasons from (its first principles) before its reasoning, a seat's word that the question
  is the operator's whatever the ranking (which is why a council that agreed didn't settle), and what the seats
  couldn't check, which a settled decision lists too. A
  task's own page opens the same for the council on that task. Each decision says the day it was made (in the
  reader's own zone), the tasks it was decided on, the work that followed from it (the tasks that name it,
  `Task.decision`) and, where the graph draws it, links to its card there; a task's page says which decision it
  follows from and which were made on it.
- `/t/<team>/agreement` (admins), from Settings: the working agreement, how readily the team brings a question to the
  operator.
  What's in force and who set it; how the last 30 days went (asked, decided, flagged, overturned); what the
  operator's reviews and answers under the agreement in force suggest (since it was last changed, and at most those
  30 days), when they suggest anything: a topic they keep overturning is one to be asked about, and one where they
  take the team's recommendation as it stood every time is one the team could decide. Each hint says what was seen
  and the change it points to, and nothing is changed for them; each level's table of what happens to a question, by
  what a wrong call costs and how sure the team is; the form that changes it (the level, each topic as follows the
  level, always ask, leave it to the council or never ask, how often a message may reach them, and standing
  instructions in the operator's words), at once; and every version, with what it changed and who made it. A topic
  left to the council is settled there when every seat agrees and asked otherwise; the page says so apart on a team
  that has a council (its published roles list `councillor`), and lists it as always asked on one that has none. With
  the last 30 days it gives the council's own numbers (held, settled, left with the operator, sent up by a seat,
  settled then overturned). A topic on which the operator overturned a council's decision says the council only
  advises there, and how to leave it to the council again: the same form, which records the agreement anew even
  where nothing else changed.
  How often a message may reach the operator is the team's own setting (`contact` in its `team.json`) until the
  agreement sets it: a digest with its window in hours, or each message as soon as it's needed. Privacy and the
  team's own rules are always the operator's and aren't offered; nor are the platform and the stack on a team whose
  operator isn't technical. A team published by a factory version from before the agreement (its settings name no
  `operator`) says so on both pages and offers no form. Under a question on **Waiting on you**: why it was asked. One
  the planner raised says which rule of the agreement made it the operator's and how it was judged, with a link here;
  one the approver escalated says the approval rule that sent it up, which is the team's own setting, so it has no
  link. An answer that takes the team's recommendation as it stood (the recommendation, or the option it names, with
  nothing added) is recorded in the recommendation's own words and marked so on the task: those are what the hints
  count, one answer a question.
- `/admin/people` (admins): invite by email with a role on a team (an address that signed up joins the team with the
  account it has), change a role, remove from a team, ban and unban; everyone with an account, on a team or on none.
- `/admin/audit` (admins): the audit log, newest first, filtered by what, how it went, who and IP address.
- `/account/notifications`: what the person is emailed about, for each kind of event they could see in the app
  (questions for them, a second yes where an organisation asks for two, what the team decided for them and flagged, blocked work, journeys done, a team pausing or
  finishing, work merged, their requests, a Mac going quiet, a project that didn't start, the budget's warnings): at once, in a daily digest at the hour and time zone they choose (the
  browser's until they save one), or not at all; the teams they hear about; for admins, whether the digest also
  lists what still waits on them and how many of the team's flagged calls they haven't reviewed. Until they save,
  their role's defaults apply (an admin hears of questions, a Mac gone quiet, a project that didn't start and the
  budget at once, and of blocked work and flagged calls in the digest; a member, of a Mac of theirs gone quiet); a kind of event added after they saved has their role's default until they choose. It shows the last
  email sent and what's waiting to go, and sends a test email (three an hour).
- `/account`: passkeys; the authenticator (on for admins; anyone else turns it on, and once on it stays on) and
  backup codes; where you're signed in, with each session's address, and **Keep this device signed in**; the IP
  addresses you've confirmed, and whether new ones are checked; your recent activity; sign out.
- `/sign-up`: a name, an email address and a password. It states the two protections every new account starts
  with, two-factor authentication and the check of new IP addresses, and offers no way to turn either off.
  `/sign-up/confirmed` is where the emailed link lands when it couldn't sign anyone in (used already, expired).
- `/welcome`: where someone who has just signed up and confirmed their email sets up their authenticator, or puts it
  off, before anything else opens.
- `/second-factor` and `/confirm-sign-in`: where a session waits for its authenticator's code, or for its new IP
  address to be confirmed by email; `/sign-in/confirm` is the email's page (“Was this you?”), no session needed.
- `/forgot-password` and `/reset-password`: asking for a link to set a new password, and the page the link opens
  (the new password, and the authenticator's code for an account that has one); no session needed, and none made.

## Linking a machine

`a6g connect app` (on the operator's Mac, `lib/app.ts`) links the Mac to the account of whoever approves it, with
OAuth's device authorization grant (RFC 8628). The machine never sees the person's sign-in, and the person never
handles the machine's token. Admins and the members of a team link machines, at most ten each; contributors don't.

1. The CLI asks `POST /api/machines/link` (a form, or JSON: `client_id=a6g-cli`, `name`, and `machine_id`, the Mac's
   own id, which an older CLI doesn't send) for a code: a device code (32 random bytes, kept here only as their hash)
   and a user code (eight letters without vowels, shown as `BCDF-GHJK`), for ten minutes. An address asks for at most
   five in 15 minutes. Linking again, the CLI sends its old token (`Authorization: Bearer …`): the new link then takes
   that machine's place, with its id here, so what it was asked to start is still its own. With no token to show (its
   Keychain lost it, or it was unlinked), the Mac's own id says which it is. That id is no secret, so it counts only
   among the machines of the person who approves the code, and never for one that's reporting: that one has its token.
   For another person the machine is always a new one; the CLI ends its old link first, with the token it had.
2. It shows the user code and opens `/machines/link?code=…`, which only fills the form in. The person signs in as
   anywhere else (their second factor, a confirmed address) and looks the code up: a form post, so a link from
   anywhere else can't spend their looks. Every look and every decision counts, right or wrong, and nothing clears the
   count before it expires: ten per person and thirty per address in 15 minutes, so nobody signed in finds someone
   else's code by guessing. The page shows the code, the machine's name, and the address and device it asked from; a
   code asked for from another address than the person's comes with a warning, and must be typed to be approved.
3. Meanwhile the CLI polls `POST /api/machines/token` (`grant_type`, `device_code`, `client_id`) every five seconds,
   five more after a `slow_down`; it gets `authorization_pending`, then `access_denied`, `expired_token` or
   `invalid_grant`, or once the token: `a6gm_` and 32 random bytes, kept here only as its hash, with the account it's
   linked to, masked (`m•••@example.com`). The person is emailed that a machine was linked, from where, and where to
   unlink it.
4. The watchdog reports with it (`POST /api/machines/report`, `Authorization: Bearer …`): the report is rebuilt from
   the fields it may have (`lib/fleet.ts parseReport`: no control or format characters, checkouts as absolute or
   `~/` paths) and refused whole otherwise (400; wrong subscriptions or health only are dropped, the rest kept), over 768 KB
   (413), or sooner than 20 seconds after the last (429). It
   doesn't rename the machine. When the token is a week old, the answer carries the next one (200); the old one keeps
   working for a day, for a CLI that missed it, until the new one is used, and if it's used after that, the link ends
   (RFC 9700's refresh token rotation). An old one that comes back while its successor is unused gets another in the
   successor's place; that successor, if it ever turns up, was someone else's, and the link ends too.
   `DELETE /api/machines/self` unlinks it (`a6g disconnect app`). However a link ends, the projects its Mac was asked
   to start and hadn't picked up are withdrawn.

The token reports its machine and does nothing else: no page or Better Auth endpoint takes it, and these endpoints
take no cookie and set none. It stops working when the machine is unlinked (from its card, or by itself), when its
person is banned or is no longer a member of any team (an admin's change of their role or teams unlinks them at once),
and after 30 days without a report; only an `invalid_token` tells the watchdog to forget it. The endpoints are behind
the CDN like every other request, and their answers are never cached. Links and codes live in the accounts database
(`machine_links`, `machines`), never in the task graphs the agents read. Linking, refusing, a token's issue, unlinking
(a link a token's use ended too: copied, quiet too long, its person no longer allowed), a look past the limit, and a
made-up token (once per address in 15 minutes) go in the audit log.

**What the app asks of a Mac is signed.** The report's answer gives the Mac the public half of a key derived from
`BETTER_AUTH_SECRET`, and every ask the app writes (a pause, a budget, an upgrade, a start, a deletion, whatever it is)
carries its signature over the whole of it (`lib/tasks/signed.ts`). Allowing a commit, storing a secret and changing the
hand-off map are refused without one, always. The rest are taken unsigned until the operator says, at that Mac's
terminal, `a6g connect app --signed`: from then on the teams it leads act on nothing in the database but what this app
signed and what was asked at that terminal, and say so in the team's log when something else turns up. A changed ask, a
copy of an old one and one kept back are refused too, and a pause or a budget someone takes out of the database holds all
the same (`lib/signed-asks.ts`). A new `BETTER_AUTH_SECRET` means a new key: such a Mac takes nothing from the app until
it's linked again. A Mac that only works for a team led elsewhere takes the asks as they are, for its own builders.

**What an organisation asks of its teams holds against the people on the site, always; against a team's own Mac, only with
`--signed`.** A team's Mac has the database's credentials, so whoever has that Mac can write an approval, a holder's yes, or
the organisation's own rules. With `--signed`, the app signs each approval given here and each version of the
organisation's document, and that Mac works on nothing approved, and takes no rules, but those the app signed (an approval
given on that Mac itself counts, as its team's approver gives them there). An answer in words isn't signed: the planner
reads it as it reads the rest of the task graph, and it approves nothing by itself. An older version put back isn't taken, nor one
that's gone: the last one holds, and the team's log and page say so. What was there when `--signed` was turned on is
taken as it stood. Two things it doesn't find: an approval taken back here and then put back by hand on the same words, and
a Mac whose own user takes `--signed` off. If it holds something it shouldn't, `--unsigned` and then `--signed` again
starts from what's there.

## Signing up and signing in: two factors, new IP addresses, and the audit log

Two ways to an account. **Anyone signs up** at `/sign-up`; and an admin **invites** someone by email from People: the
app makes the account (Better Auth's admin plugin), gives it its role on the team and a stakeholder record there, and
emails a sign-in link. An invited account has no password; one that signed up is on no team until an admin adds it.

- **Signing up** takes a name, an email address and a password of 12 characters or more. Nothing opens until the
  address is confirmed: the sign-up emails a link, good for an hour, and opening it confirms the address and signs the
  person in, once (opened again it signs nobody in). Until then the password is refused, and the link is sent again
  (at most one a minute). A sign-up for an address that already has an account answers exactly as a new one does, as
  slowly, changes nothing on that account, and emails its owner that they have one. A sign-up sets a name, an
  address and a password and nothing else: a role in the request is refused, and a ban, a second factor, “confirmed”
  or a protection turned off is dropped. Nobody becomes an admin by signing up, and a confirmation link never signs an
  admin in. From one IP address: three sign-ups and three requests for the link again a minute.
- **Two protections are on for every account that signs up**, whatever its request says (`authenticatorDue`,
  `ipCheck`). Whoever fills in a sign-up hasn't proven the address is theirs, so nothing they send turns either off:
  someone who signs up with another person's address can't leave that account unguarded.
  - **Two-factor authentication**: once the address is confirmed the person lands on `/welcome` and sets up an
    authenticator app before anything else opens: their password, the QR code (or its key), a code to prove it, ten
    backup codes shown once, then on to Teams. In the account's first 7 days **Set it up later** there puts it off for
    that sign-in only (`authenticatorLater`, the session's id; audited): the next sign-in asks again, and after those
    days it's set up before anything opens. Once on, an authenticator stays on: nothing turns it off.
  - **Check new IP addresses**: a sign-in from an address they haven't used asks them by email first (below). Without
    it no address is asked about. Only the person changes it, an admin too, on the account page: turning it off takes
    a code from the authenticator (or, without one yet, a sign-in from the last ten minutes), is audited, and emails
    the person that it was turned off; turning it on confirms the address it's turned on from.
  - Accounts from before these were kept read as: new addresses checked, nothing due. An account that signed up
    while the page still had two boxes keeps what it chose.
- An account whose address is first proven by a sign-in link, not by its confirmation link, loses the password it was
  signed up with (Better Auth's rule: whoever chose it hadn't proven the inbox) and has its IP check on.
- **A forgotten password is set again from a link by email** (`/forgot-password`, from the sign-in page;
  `server/password-reset.ts`). Asking answers the same for every address, as slowly, and emails only an address that
  has an account, never a banned one, once a minute; three asks a minute from one IP address. The link works once,
  for 30 minutes, and opens the app's own page (`/reset-password`): opening it changes nothing, and it signs nobody
  in. Only a digest of its token is stored.
  - **An account with an authenticator gives its code as well**, so an inbox alone never changes a password that a
    second factor guards. That is every admin. Each try counts against the person's five (below); a wrong code
    doesn't use the link up. An admin with no authenticator (made some other way than `create-admin`) can't use the
    link, and is told who can start the account afresh. A backup code isn't taken here: someone without their
    authenticator signs in with their password and a backup code, or is started afresh.
  - Setting it ends every session of the account, emails its address that the password changed and from where, and
    is audited (asked for; set, failed or refused). The old password is refused from then on.
  - An account with no password (an invited one) gets its first this way: the link proves the inbox as a sign-in
    link does. An address nobody had confirmed is confirmed by it, with its IP check on, and the password it was
    signed up with is gone.
  - Better Auth's own endpoints for setting the password (`/api/auth/reset-password`) are refused over HTTP: only
    the app's page sets one, after these checks.
- **Everyone** signs in with a **passkey**, a **magic link** by email (15 minutes, once), or **their password** when
  they have one (they signed up). A link is sent only to an address with an account: no sign-up by link.
- **Admins sign in with two factors, by design.** Better Auth enforces two-factor only on email-and-password sign-in,
  so the app makes that the admins' way in and closes the others:
  - An admin is made by `npm run create-admin` on the operator's machine, which creates the account with a password
    **and enrols its authenticator (TOTP) at once**, printing the setup link and ten backup codes. No admin account
    exists with only a password.
  - An admin signs in with **password + authenticator code** (or a backup code), or with a **passkey whose
    authenticator verified them** (PIN or biometrics: the UV flag of the signed assertion, checked on the server).
  - **No magic link for admins**: none is sent to an admin's address, and a session from one is refused for an admin.
    An admin who asks for one is emailed a note in its place (once a minute): how admins sign in, that a forgotten
    password is set again from the sign-in page with the authenticator's code, and that whoever runs the site starts
    an admin without their authenticator afresh with `npm run create-admin`. The page answers the same as for
    anyone, so without the note nothing would say why no link came.
- **Anyone else may turn on an authenticator**, at `/welcome` once their sign-up is confirmed or from their account
  page (a QR code, a code to prove it, ten backup codes shown once; Better Auth's two-factor plugin). From then on
  every sign-in, by passkey, link or password, also asks for its code, and it stays on: nothing turns it off. An
  account with a password gives it too, to turn the authenticator on and to make new backup codes (Better Auth asks
  it of any account that has one); an invited account has none to give.
- **A session lasts 7 days without use**, renewed as it's used (Better Auth keeps sessions up to 90 days, renewing
  them daily; `server/viewer.ts` ends one unused for a week). **Keep this device signed in**, on the account page,
  marks the session in hand (`session.kept`, audited): it lasts 90 days of use, and a new network doesn't ask about a
  new address, since the device was confirmed when it was kept. Only from a session that owes nothing.
- Each session records **whether it has its second factor** (`session.secondFactor`): set by the server from how the
  session was made, or once a code is entered for it at `/second-factor` (an admin whose passkey didn't verify them,
  anyone with an authenticator after a link). Five wrong codes end the session. The client can't set it.
- **A new IP address is confirmed by email.** Every session records its IP address, and each person has a list of the
  addresses they've confirmed (an IPv4 address whole, an IPv6 address by its /64). A session used from any other
  address, at sign-in or later (a cookie taken elsewhere), can do nothing until its person confirms it: they're
  emailed a link to a page that shows the address, device and time, with **Yes, it was me** (the address joins their
  list) and **It wasn't me** (every session on the account ends). A button answers, not the link, so a mail scanner
  that opens links answers nothing; the link works once, for 30 minutes, and a new one goes out at most every 10
  minutes. Signing in by an email link, or confirming a sign-up's address, confirms the address it's opened from, since
  opening it already proves the inbox. The page waiting for the answer goes on by itself once it's given, wherever
  the email was opened: it asks `/api/sign-in/step` every few seconds and loads the page the session may open next.
  The account page lists your addresses (with Forget) and each session's address. Anyone may turn the check off for
  their own account (above).
- **The audit log** keeps every sign-up, sign-in (by method, or why it failed), sign-out and ended session, second
  factor, new address (asked, confirmed, denied, forgotten), the check of new addresses turned off or on, passkey and
  authenticator change (and one put off at sign-up), invitation, role change, removal,
  ban, request, task and decision, pause, resume and budget, change to a team's working agreement (`team.agreement`)
  and review of what a team decided (`decision.reviewed`): who, when, from which address and device, and how it went. It's in the accounts
  database (`audit`), written once and never changed, kept `AUDIT_RETENTION_DAYS` (400). Admins read and filter it at
  `/admin/audit`; each person sees their own recent activity on their account page. The team's agents never see it.
- Pages and server actions check all of this on the server (`server/viewer.ts`, `server/access.ts`): a session that
  owes its second factor, an address confirmation or the authenticator every sign-up starts with is sent to finish
  that and can do nothing else. Over HTTP a session without its second factor or its address confirmed may only look
  at itself, sign out or sign in again, so it can't enrol a passkey or new backup codes to raise itself.
  Better Auth's own admin endpoints (`/api/auth/admin/*`) and turning the authenticator on or off are never served over
  HTTP; the app calls them from its server actions after its own checks. (`server/auth.ts` has the sign-in rules in
  one place.)
- **The viewer's address comes from the CDN**, never from what a browser says: CloudFront's function sets
  `x-a6g-viewer-ip` (`CLIENT_IP_HEADER`), and the app refuses every request without CloudFront's secret
  (`ORIGIN_SECRET`, sent as `x-a6g-origin`; `proxy.ts`), so nobody reaches it around CloudFront or makes the header up.
  Sessions, rate limits, the new-address check and the audit log all read the same address.
- Sessions are revocable from the account page; a ban ends all of a person's sessions and keeps them out.
- Rate limits: Better Auth's, kept in the database (from one IP address, 3 sign-ups, 3 requests for a confirmation
  link, 3 for a link to set a new password, 5 password sign-ins, 5 link requests and 5 two-factor tries a minute;
  100 auth requests a minute in all),
  plus Better Auth's own lockout after repeated wrong
  codes; and at most 20 requests and task suggestions a day per person.

## Running it locally

You need Node 22.18 or later and a MongoDB **replica set** (Better Auth's Mongo adapter uses transactions): an Atlas
development cluster, or a local one (`mongod --replSet rs0` then `rs.initiate()`). Never point a local run at the
teams' production database by accident: use your own cluster or a local one.

```sh
cd web
npm install
# web/.env.local, with the variables below (BETTER_AUTH_URL=http://localhost:3000)
npm run create-admin -- --email you@example.com --name "Your Name"
npm run dev            # http://localhost:3000
```

Without a mail service, sign-in links, confirmation links and invitations are printed to the dev server's console (`[mail] to=… link=…`):
only while the app's address is this machine (`http://localhost`), never where a log could hand someone a link.
A team shows up once its settings are in the `teams` collection: `a6g register` publishes them for a team whose tasks
are in Mongo (team.json `tasks.store: "mongo"`), and the lead's watchdog keeps its status current.

### Environment variables

| Variable                                                   | Needed                      | What                                                                                                                  |
| ---------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `MONGODB_URI`                                              | yes                         | The connection string (`mongodb+srv://…`), the app's own database user                                                |
| `A6G_DATABASE`                                             | no (`a6g`)                  | The task graphs' database (team.json `tasks.database`)                                                                |
| `AUTH_DATABASE`                                            | no (`a6g_web`)              | The app's accounts (Better Auth's users, sessions, passkeys, two-factor, rate limits; memberships)                    |
| `BETTER_AUTH_SECRET`                                       | yes                         | At least 32 random characters (`openssl rand -base64 32`); signs cookies, encrypts TOTP secrets                       |
| `BETTER_AUTH_URL`                                          | yes                         | The app's address (`https://a6g.example.com`): email links, and the passkeys' relying party and origin                |
| `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY` | served for real (or Resend) | Amazon SES and a key that may only send as the sender (`sst.config.ts` makes both)                                    |
| `RESEND_API_KEY`                                           | served for real (or SES)    | Resend's API key, instead of SES                                                                                      |
| `MAIL_FROM`                                                | served for real             | The sender, verified with the mail service (`Anything Factory <a6g@example.com>`)                                     |
| `MAIL_LOG`                                                 | no                          | `1` prints emails to the console when there's no mail service: only while `BETTER_AUTH_URL` is `http://localhost`     |
| `CLIENT_IP_HEADER`                                         | served for real             | The one header that carries the viewer's IP address (`x-a6g-viewer-ip` behind CloudFront; `x-forwarded-for` if unset) |
| `ORIGIN_SECRET`                                            | served for real             | At least 32 characters, the same as the CDN sends in `x-a6g-origin`; requests without it are refused                  |
| `AUDIT_RETENTION_DAYS`                                     | no (400)                    | How long the audit log keeps each event                                                                               |
| `NOTIFY_EVERY_SECONDS`                                     | no (60)                     | How often the notifier looks for what to email; `0` turns notifications off                                           |
| `SIGN_ON_ORIGINS`                                          | no                          | Origins of organisations' identity providers on a private network, with commas between: others there aren't reached   |
| `NOTIFY_TIME_ZONE`                                         | no (`UTC`)                  | The daily digest's time zone for someone who hasn't chosen theirs (`America/Toronto`)                                 |

`.env.local` is ignored by git. The connection string, the secret and the mail key are the app's, never a team's.
Served anywhere but `http://localhost` with `NODE_ENV=production`, the app refuses to start without `ORIGIN_SECRET`,
`CLIENT_IP_HEADER` and a mail service: without the first two anyone could say what address they come from, and
without the last nobody could sign in.

### Tests

```sh
npm test               # tsc, then node --test: the unit tests (access rules, the UV check, TOTP, views, the origin check, import boundaries,
                       #   the Better Auth pin) and the integration tests (the real server/auth.ts over a throwaway local MongoDB)
npm run test:e2e       # next build, then Playwright against a local MongoDB
                       # (E2E_PATIENCE=3 waits three times as long for everything, on a computer busy with other work)
npm run test:e2e:story # one of the three groups CI runs side by side: story, map, organisations (playwright.config.ts)
npm run looks          # a picture of each page, phone and desk, day and night (tests/looks), into test-results/looks
npm run test:e2e:atlas # the same against a real cluster, from the repository's .env (below)
npm run check:infra    # sst install, then tsc against SST's platform: the deployment (sst.config.ts) type-checks
```

The integration tests (`tests/integration/auth.test.ts`) call `auth().handler` directly, with no server or browser, over
a throwaway replica set from the same cached mongod binary as below: signing up (nothing before the address is
confirmed, the same answer for an address that has an account, what a sign-up can't set, the two protections and
that no request changes them, the limit), magic links, a forgotten password (the link alone for an account without an
authenticator, the link and a code for one with, what the link proves, the limits), an admin's password and
authenticator code, confirming a new IP address by email, backup codes, the HTTP guard, passkeys signed by a software
authenticator (with and without user verification, and from another origin), sessions, bans and `create-admin` run again.

The end-to-end tests start a MongoDB replica set with `mongodb-memory-server` from the mongod binary already on this
machine (`MONGOMS_SYSTEM_BINARY`, by default `~/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6`; nothing is
downloaded), seed it with the factory's own functions (`tests/e2e/seed.ts`), run `next start` against it with
`MAIL_LOG=1`, and read sign-in links from its log. They cover an admin's sign-in with the authenticator and with a
backup code; an invitation; a contributor's magic link, request and what they can and can't see; a member's board,
graph by level and requests (senders by role); approving and rejecting (checked in the task documents); the decision
log as a member reads it and as an admin reviews it (the review a control, applied with the factory's own code), the
working agreement changed (and the same again refused), a digest's window set in it, a question and an
escalation that each say why they were asked, an answer that takes the recommendation marked so, and the hint that
follows from three of them; a contributor and an admin
session without its second factor calling admin server actions directly (refused, nothing changes); passkeys with and
without user verification; the daily limit; phone width; and the sign-in rate limit. Its browsers send a viewer IP
address and the origin secret as CloudFront does (`playwright.config.ts`), and `security.spec.ts` covers the rest of
signing in: a request without the secret refused, an admin's new address confirmed by email (the link once), a session
taken elsewhere and “it wasn't me”, a member's authenticator and every sign-in after it asking for a code, and the
audit log. `sign-up.spec.ts` signs three people up: one through the confirmation email and the authenticator at
`/welcome` to an empty Teams page, one who puts the authenticator off, keeps the device signed in and turns the IP
check off and on from the account page, one whose sign-up asks for both protections off and still starts with both on, whom an admin then
adds to a team. Playwright's Chromium must be installed (`npx playwright install chromium`).

`npm run test:e2e:atlas` runs the same suite against a real cluster: it reads `DB_USER`, `DB_PASSWORD` and `DB_HOST`
from the repository's `.env` (gitignored; or `E2E_MONGODB_URI`), and uses databases of its own, `a6g_e2e` and
`a6g_web_e2e`, which every run empties first (it refuses any name that doesn't end in `_e2e`, so it never touches the
app's own). It leaves them after the run, with that run's admin (the e2e user) in `web/.env.e2e`: its address,
password, authenticator link and unused backup codes, to sign in with `npm run dev` against the same databases. The
tests' sign-ins come from 198.51.100.7, so one from your own address asks for an email confirmation first (printed to
the dev server's console). Against a distant cluster each page waits on several round trips, so the run takes minutes
rather than one.

## The first admin

```sh
cd web
npm run create-admin -- --email you@example.com --name "Your Name"
```

Run it on your own machine with `web/.env.local` pointing at the production database (or the variables in the
environment). It prints, once: the password, an `otpauth://` link for your authenticator app (paste it in, or make a
QR code of it locally), and ten backup codes. Keep the backup codes apart from the password.

Run it again for the same address to start that admin afresh: a new password, authenticator and backup codes, and every
earlier session and passkey ended (a lost authenticator; or to make an existing person an admin). There's no way to
make an admin from the web.

The admin's first sign-in comes from an address they haven't confirmed, so it asks them to confirm it by email: the
app's email (SES or Resend) must reach them before the first admin can get in.

## Deploying: Lightsail, behind CloudFront, by SST

The operator deploys the app; teams never do (Article 7). `sst.config.ts` (SST 4) makes all of it in one AWS account:

```
 viewer ──https──▶ CloudFront ──https + x-a6g-origin──▶ Lightsail container service ──▶ the app (Dockerfile)
                    │ its function sets x-a6g-viewer-ip and x-forwarded-host; /_next/static/* cached
```

- **The image** (`Dockerfile`, built from the repository's root since the app compiles `../lib/tasks`): Next's
  standalone server on Node 24 Alpine, as an unprivileged user, for `linux/amd64`, built into the local Docker engine
  and pushed into the container service's own registry (AWS's `lightsailctl` plugin). Not ECR: the organization's
  resource control policy refuses Lightsail's puller role, which belongs to AWS's account.
- **Lightsail**: a container service (`micro`, one container, by default) and a deployment of the newest image with the
  app's environment. Its health check calls `/api/health`, the one path open without the origin secret.
- **CloudFront** (SST's `Cdn`): everything passed through uncached with every viewer header but Host, except Next's
  hashed static files; HTTPS only; a viewer-request function that sets the viewer's address and the public host; the
  origin secret (made by SST, kept in its state) on every request to Lightsail. With `A6G_WEB_DOMAIN`, a certificate and
  DNS records for that domain in the account's Route 53 zone.

### Before the first deploy

1. **AWS**: credentials for the account (`aws configure` or SSO), AWS's `lightsailctl` plugin
   (`brew install aws/tap/lightsailctl`), and Docker running (SST builds the image). On an
   Apple-silicon Mac, run `scripts/rosetta-builder.sh` once and deploy with `BUILDX_BUILDER=a6g-rosetta`: the default
   builder emulates amd64 with QEMU, where `next build` hangs.
2. **MongoDB Atlas**: a database user for the app alone (below), and its `mongodb+srv://` connection string. Put the
   cluster in the same place as the app (an AWS cluster in `A6G_WEB_REGION`): every page waits on several round trips
   to it, a millisecond each next door and tens of milliseconds across a continent or between clouds.
3. **Email (Amazon SES)**: once per domain, not per stage, make the sender's domain an SES sender: with its Route 53
   zone in the account, `AWS_REGION=us-east-2 scripts/ses-domain.sh anythingfactory.dev` adds the SES identity with DKIM,
   its own MAIL FROM (`mail.<domain>`, for SPF) and a DMARC policy, so mail from it is signed, authorised and not spam.
   Each stage then sends from `A6G_WEB_SENDER` (`no-reply@anythingfactory.dev`) with an IAM user's key that may send from
   that address alone. Until the account has SES production access (asked for in the SES console), SES sends only to
   verified addresses, 200 a day: verify each person's address in SES meanwhile. Sign-in links, invitations and
   new-address confirmations all go by email; the first admin can't get in without them.
4. **The domain**: pick it now (`A6G_WEB_DOMAIN`, in a Route 53 hosted zone of the account). Passkeys belong to the
   domain they were made on, so moving later means everyone adds theirs again. Without one the app is on CloudFront's
   `*.cloudfront.net` address. A domain the app moved off is retired with
   `AWS_REGION=us-east-2 scripts/retire-domain.sh a6gfactory.dev anythingfactory.dev`: each of its names redirects to
   the same name on the new one, and once no stage serves on it (run it again after the last `sst remove`) its SES
   identity goes and its DNS says it sends no mail, so nobody can send as it. Keep it registered while anything may
   still point at it.
5. **The secrets**, per stage (SST keeps them encrypted in the account; never in the repository):

   ```sh
   cd web
   npx sst secret set MongodbUri --stage production < connection-string.txt   # or the value as an argument
   openssl rand -base64 32 | npx sst secret set BetterAuthSecret --stage production
   ```

6. **The indexes**, made once with an operator's database user (the app's own may not make any on the audit log):
   `npm run create-indexes` with that user's `MONGODB_URI` and the stage's `AUTH_DATABASE` in the environment. Run it
   again after an upgrade that adds one: what's there already stays as it is.

### Deploying

```sh
cd web
export A6G_WEB_SENDER=no-reply@anythingfactory.dev A6G_WEB_DOMAIN=app.anythingfactory.dev
export A6G_WEB_ALERTS=<who hears when it stops answering>
npm run deploy -- production            # --look only says what would stop it
```

`scripts/deploy.ts` looks before it deploys (what's committed and pushed, the AWS account and the addresses its sites have,
Docker) and asks the site after. **Production without `A6G_WEB_ALERTS` or `A6G_WEB_DOMAIN` is refused:** SST takes away what
a deploy no longer asks for, so one that left them out would remove the alarm, or the site's address. Each stage has an
address of its own. A stage that shares a cluster with another names databases of its own
(`A6G_WEB_DATABASE`, `A6G_WEB_AUTH_DATABASE`). [docs/releasing.md](../docs/releasing.md) has the whole release.

It prints the app's `url` and Lightsail's `origin`. Then make the first admin (above) against the production database
and sign in. A later deploy builds the image again and moves Lightsail to the new digest; the origin secret, the
certificate and the distribution stay. `A6G_WEB_REGION` (`us-east-2`, where the account's organization allows Lightsail, SSM and ECR), `A6G_WEB_POWER` (`micro`) and
`A6G_WEB_SCALE` (1) change where and how big it runs. The production stage is protected and retained: removing it
takes an explicit change.

**Before you deploy over an app from 0.8.37 or earlier,** give its database user what's new under Atlas below. It works
without (`tests/integration/older-grants.test.ts`, and `E2E_OLDER_GRANTS=1 npm run test:e2e`): teams, tasks and sign-in
go on as they were, and Account → API tokens says which grant is missing. But an organisation takes all the rest,
whether or not it has its own sign-in, since every page then asks who must come in through theirs: without them the site
refuses to set one up. Then `npm run create-indexes`, again, as the operator.

Things to know:

- **Lightsail keeps a deployment's environment in the deployment**, readable by anyone with Lightsail access to the
  account: the connection string, the auth secret and the mailer's key included. Give that access to the operators only.
- **Lightsail's own address** (`*.cs.amazonlightsail.com`) answers anyone, but the app refuses every request there
  without CloudFront's secret, except `/api/health` (which says `ok` and nothing else).
- **Look at the site after each deploy**: `/sign-in`, `/api/health/deep`, and the container's log. Lightsail switches to
  the new version once `/api/health` answers, which reads no database, so a page that fails for want of a grant shows
  only then. The image it replaced is deleted once the new one is live: to go back, deploy the older commit.
- **Server actions** compare the browser's Origin with the public host CloudFront passes in `x-forwarded-host`. If a
  setup in front ever drops that header, list the public host in `SERVER_ACTIONS_ORIGINS` at build (the image build
  sets it to `A6G_WEB_DOMAIN`).

### Atlas

1. **A database user for the app alone**, with a custom role that gives only what it needs (Database Access → Custom
   Roles). On the task graphs' database (`a6g`):
   - `find` on the whole database;
   - `insert` on `requests` (the app only adds them; the planner changes them, through the factory's commands);
   - `insert` and `update` on `stakeholders` (linking a person's account) and `counters` (new ids come from them);
   - `insert` and `update` on `tasks` (an admin's tasks and members' suggestions, through the factory's `addTask`, and
     decisions; the app's code changes only a task's status, approval and notes, through the factory's move table).
     MongoDB can't scope a role to fields, so whoever holds this user's password can add and rewrite any team's tasks,
     which agents then act on: keep it only in the deployment's environment, and rotate it if it leaks;
   - `insert` on `controls` (an admin's pause, resume or budget, a change to the working agreement, taking a team off
     the site or putting it back, and a review of
     what the team decided: the app only adds them, never changes one, so they're also the record; the watchdog
     applies them). An agreement's standing instructions reach the planner as the operator's words, so, as with
     tasks, whoever holds this user's password could write some: the same care. The decision log needs no grant of
     its own: the app reads `decisions` under the database's `find`, and never writes there (the planner records a
     decision, and the watchdog writes a review onto it);
   - `remove` on `machines` (a Mac that's gone for good, taken off a team's list: a Mac that runs puts its record back
     itself). Without it that one thing is refused, with the command that does it at a terminal;
   - `insert` on `sealed` (a secret set for a blocked task, as ciphertext for the team's Mac: "Setting a secret" below);
   - `createIndex` on `tasks`, `requests`, `stakeholders`, `cycles`, `controls` and `sealed` (the store asks for its
     index; refused, it carries on);
   - for organisations, `insert`, `update` and `createIndex` on `organisations` (its index keeps a team in one of them;
     refused, `npm run create-indexes` makes it). Without `insert` and `update` nothing else changes: setting one up is
     refused. Once this user has seen one, it must go on reading them: pages say so and stop rather than show a team by
     the rules of none. For its audit trail, `insert`, `update` and `createIndex` on `trail` and `trail_heads`, and `remove` on
     `trail` if it's kept for a number of days only. Without them the site's part of the trail is missing, and the app's
     log says so each time. To delete an organisation from the site, `remove` on `organisations`, `trail` and
     `trail_heads`; to delete its teams' records with it, `remove` on each collection a team has here (`teams`, `tasks`,
     `requests`, `stakeholders`, `counters`, `cycles`, `controls`, `decisions`, `usage`, `machines`, `sealed`, `leads`, `data`). Whatever it may not
     remove, the page says is still there. Give those for the day you need them.

   On the accounts database (`a6g_web`): `find`, `insert`, `update` and `remove` on each of Better Auth's collections
   and the app's own (`user`, `session`, `account`, `verification`, `twoFactor`, `passkey`, `rateLimit`, `memberships`,
   `approvals`, `api_tokens`, `request_counts`, `magic_link_sends`, `known_ips`, `ip_challenges`, `code_attempts`, the linked machines'
   `machine_links` and `machines`, and the notifier's `notification_prefs`, `notification_queue`, `notification_tests`
   and `notifier`; the audit trail's `trail_seen`, `trail_let_go` and `trail_parts` (moving a team writes that and `organisations` in one
   transaction); and for an organisation's own sign-in, `sign_on`, `sign_on_people`, `ssoProvider` and the directory's
   `scimConnectionBinding`, `scimIdentityTombstone`, `scimSubject`, `scimUser`, `scimProjectionGrant`, `scimGroup` and
   `scimGroupMember`), and only `find` and `insert` on `audit`, so the app can't change or delete what it recorded (an erased
   person's address stays there until its events expire, unless you give `update` too), nor add
   an index that would expire it early (MongoDB's own expiry still removes old events). The indexes are an operator's to
   make (`npm run create-indexes`, again once an organisation has set up its own sign-in); the app tries its own too and carries on when refused. Nothing else: no other `remove` on
   `a6g`, nothing on other databases, no admin roles. Give it a long random password.

2. **Network access**: Lightsail containers have no fixed outbound address, so allow `0.0.0.0/0`, and let the narrow
   role, the long password and TLS (always on with Atlas) carry the protection.
3. The connection string is the cluster's `mongodb+srv://` one with this user: the `MongodbUri` secret.

`next.config.ts` sets `turbopack.root` and `outputFileTracingRoot` to the repository, so the factory's files compile
and nothing outside `web/` is traced into the standalone server. Passkeys are bound to `BETTER_AUTH_URL`'s host:
changing the domain means adding passkeys again.

## Setting a secret

When a team is blocked on a key only the operator holds, the planner raises the block with where it goes, as the
store command with no value (`a6g task status <id> blocked … --secret "sst secret set StripeKey --stage production"`,
read with `lib/policies.ts secretDestination` as it's raised: a store's set verb, the name, what it's for, no value,
no shell). An admin sets it here, and this server never holds the value:

1. **The key.** The team's lead makes an ECDH P-256 key pair the first time it reports leading a team whose tasks are
   in MongoDB (`lib/seal-key.ts`): its private half only in the Mac's Keychain, its public half in every report
   (`lib/fleet.ts`, checked as strictly as the rest: exactly a P-256 public key, or dropped). The page seals only to
   the one machine whose report says it leads the team, and only when that machine is linked to an admin's account
   (`server/secrets.ts`): a member's Mac can say it leads a team, and a member of a team on several machines can read
   its database. Two Macs that both say so, a lead linked to a member, and a lead on a factory version without a key
   (it says to run `a6g self-install` there) each say why and offer no form. Beside the form, folded, is the key's id
   (its JWK thumbprint's first ten bytes), which `a6g connect` on the Mac shows too.
2. **The browser seals it** (`components/secret-form.tsx`, `lib/tasks/sealed.ts`, WebCrypto): the field has no name,
   so no form carries it, not even one posted without scripts. On Set the page makes a one-off key pair, derives a key
   with the lead's (ECDH, then HKDF-SHA-256 salted with the one-off public key), and encrypts with AES-256-GCM, the
   team, the task, the destination, the moment and the lead's key id as its associated data: moved onto another task
   or destination, or opened with another key, it doesn't open. Only that, the key id, the moment and the code are
   posted (`app/t/[team]/secret-actions.ts`), as an admin (`team:control`) with a code from the authenticator.
3. **The server keeps ciphertext.** It checks the task still waits on that destination, the lead and its key are the
   ones the page sealed to, the moment is within a quarter of an hour, and no earlier ask for the task still waits.
   It records the ask in the team's controls (kind `secret`: the task, the destination, the Mac and its key id) and
   the ciphertext beside it in `sealed`, which MongoDB drops after an hour (`expiresAt`, and the lead drops any it
   finds past it). When the database won't keep the ciphertext, the ask is called off at once (an `acted` control that
   says why, naming the grant when that's what's missing), so the form is offered again. The audit log (`secret.set`) says where it goes and to which key, never the value.
4. **The Mac applies it** (`lib/secret-set.ts`). Its watchdog starts a job for the ask within a minute (`a6g act`),
   which opens it with the Keychain's key, checks what it's bound to and reads the destination again against what
   the task asks now, runs exactly those words in the team's checkout with no shell and the value on standard input,
   and deletes the ciphertext, whatever came of it. It says what came of it as an `acted` control: done, or why not
   (a store's own words, a line or two with every stretch of the value taken out). Once it's stored the planner hears
   so as the operator's answer on the task.

The page says set, waiting for the Mac; then the Mac storing it; then set, or why not, with the form to set it again;
and expired, if no Mac took it within the hour. Never the value: once it's sent the field is emptied.

What it doesn't cover: the page trusts this site for the lead's key, so whoever controls the site or the database
could swap in a key of their own for the next secret set here (compare the key's id with `a6g connect` on the Mac
before setting one that matters); whoever can write the database can have the lead store a value of their own in a
destination the planner named (never read one); and a secret, once stored, is the team's app's, as any in its store.

## The code

- `server/access.ts`: who may see and do what (pure).
- `server/auth.ts`: Better Auth: plugins, the second-factor rule, the HTTP guard, emails.
- `server/viewer.ts`: the signed-in person, their roles and second factor, for pages and actions.
- `server/factory.ts`: the bridge to `../lib/tasks` (`storeOver` over the app's MongoClient, `addRequest`,
  `stakeholderFor`, `addTask`, `decide`); `server/views.ts`: what the pages work out from a graph (progress, journeys,
  merges, proposals, the board's lanes).
- `server/inbox.ts`: what waits on the operator, from a team's graph: the questions and blocked work, the options and
  recommendation read out of each (with a council's score and order, where one weighed the question), what's answered
  and what was settled (pure). `server/council-view.ts`: a council as the pages show it, from the task's or the
  decision's record: one option seat by seat, each seat's reasoning, what came of it in words (pure; the ranking itself
  is the factory's, `../lib/tasks/council.ts`). `components/council.tsx` draws both: under an option, and the whole
  council in a dialog.
- `server/decided.ts`: what the Decided for you and Agreement pages show, from a team's decision log and the
  operator's controls: what's to review, what stands, what was overturned, each topic as the agreement has it, the
  agreement's versions, a hint in the form's words, and the form's fields for how often a message may go (pure). The
  rules themselves (the levels' tables, what a review may follow, what makes a hint) are the factory's, in
  `../lib/tasks/agreement.ts` and `decisions.ts`.
- `server/events.ts`, `server/notifications.ts`, `server/notifier.ts`, `instrumentation.ts`: notifications. The events
  are worked out from each team's history, its decision log and its controls (the budget's warnings, pauses and new
  starts, which the lead's watchdog records), the asks to start a project, and the linked machines' latest reports,
  never stored (pure); a person's settings and the emails' words; and the
  notifier, which the server starts (`instrumentation.ts`) and which runs every `NOTIFY_EVERY_SECONDS` under a lease in
  the accounts database, so one container sends. It queues an email per person and event (`notification_queue`, its id
  the person and the event, so each goes once, kept 30 days), sends what goes at once in one email per person a run,
  and each digest once its hour has come. A team or a machine it sees for the first time has no news; a person hears
  only of what they could open in the app (`access.ts`), of a request only when it's theirs, of a project's start only
  when they asked for it, and of a machine only when they see it on Machines. As nothing comes from a machine that's
  off, the notifier is also what notices one gone quiet (`server/machine-health.ts` `QUIET_MIN`, 30 minutes): it keeps
  each machine's state in `notifier`, so a silence is emailed once and its end once.
- `server/origin.ts`: who a task came from, as the person looking may read it, the same on every page.
- `server/auth-indexes.ts`: the indexes Better Auth's MongoDB adapter doesn't make (sessions by token, people by
  address, passkeys by credential, rate limits by key) and expiry for old sessions and verifications.
- `server/code-attempts.ts`: five authenticator or backup codes per person in 15 minutes, counted before each is
  checked; `scripts/create-indexes.ts`: the app's indexes, made by an operator.
- `server/audit.ts`: the audit log; `server/known-ips.ts`: confirmed addresses and the emails that confirm new ones;
  `server/origin-check.ts`: the CDN's secret; `server/device.ts`: a browser's name from its user agent.
- `server/mail.ts`: sending, and how an email looks. The text part is whole. The HTML part is a heading, a line or
  two, one button on the email's link and a line of small print where the sender gives them (sign-up, sign-in,
  invitations, new addresses); no address is spelled out, so nobody is shown a link hundreds of characters long.
  Other emails show their text, each address a link under a short name.
- `server/people.ts`: memberships, stakeholder links, the daily limit on requests and suggestions. `server/bootstrap.ts`: create-admin.
- `server/account-choices.ts`: the two protections every sign-up starts with, turned off or on only by the app's
  own server actions, and whether an account has a password.
- `server/password-reset.ts`: a new password from an emailed link, and the authenticator's code it takes for an
  account that has one; `server/totp.ts`: an authenticator's codes, made and checked.
- `components/level-graph.tsx`: the graph by level in BetterDiagrams' editor, in the browser only, with the journey and
  no-journey kinds registered and the level kept in the address.
- `server/secrets.ts`: the Mac a team's secrets are sealed to, where each ask stands, and the ask itself;
  `components/secret-panel.tsx` and `components/secret-form.tsx` draw it, and seal the value in the browser.
- `server/machines.ts`: linked machines, their codes and reports; `server/machine-api.ts`: what the machines'
  endpoints (`app/api/machines/`) share: no caching, OAuth's errors, bodies read up to a size, the bearer's machine.
- `app/`: the pages; `app/t/[team]/actions.ts`, `app/admin/people/actions.ts`, `app/account/actions.ts`,
  `app/welcome/actions.ts`, `app/machines/actions.ts`: every write a person makes.
- `proxy.ts`: requests without the CDN's secret refused, a nonce-based Content Security Policy, and anyone without a
  session cookie off to sign in.
- `sst.config.ts`, `Dockerfile`: the deployment (Lightsail behind CloudFront); `tsconfig.infra.json` checks it.

The app imports only `model`, `store` (for `update`), `mongo`, `requests`, `decide`, `answer`, `add`, `teams`, `graph`,
`controls` and `sealed` from `lib/tasks`, and `lib/fleet.ts` (machines' reports and the link's protocol); never the file store,
the Keychain, migrations or `lib/tasks/machines.ts`, and it never calls `openStore`
(`tests/unit/boundaries.test.ts` keeps it so).
