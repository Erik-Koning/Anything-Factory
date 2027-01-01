# Changelog

## 0.10.3: The merge line moves

- **A merge keeps its place while the line moves.** One that had waited two hours was dropped and had to be queued again, at
  the back. On a team with thirty waiting and twenty minutes a merge, that was everything past the seventh place: in one
  morning a hundred were dropped for thirty that merged. The two hours now count from when the lock last changed hands, so only
  a merge that holds it that long ends the wait.
  - The check after merges waits the same way. It had given up each time for most of a day, so nothing looked at the merged
    result.
  - What takes a second goes before the merges that wait: the operator's words into the direction, and a hand-off, a rule or
    a setting changed on the web app. `a6g lock <name> --first -- <command>` does the same by hand.
- **A test that fails by chance doesn't send the branch back** (`gate.again`, off until you set it). What failed runs once
  more by itself, and then without the branch. Only a test that fails with the branch and passes without it refuses the merge,
  and the refusal names it. The others are filed: as flaky, or as already broken. On that same team, about half of the failed
  gates passed the next time with nothing changed.
- **One gate for several branches** (`gate.together`, one at a time until you set it). The merge whose turn it is takes along
  the ones that wait behind it. If the gate passes, each lands at its own turn with every other check it always had. If it
  fails, the branch at fault is left out and the rest go again.
- Both settings are in `docs/team.md`, under A merge's gate, with what the gate's script has to write.
- **A branch's own change is what its end-to-end tests try.** `a6g e2e try` tests the address in `PLAYWRIGHT_BASE_URL` when
  `--base` names none. It used to pass over that one without a word and test the team's app, which runs the integration
  branch, so a pass read as if the branch had been tested. Where the team's app is what it tested, it now says that no change
  to the app in this checkout was. Builders are told to give their own preview's address.

## 0.10.2: Work keeps moving

- **A hold can end by itself.** `a6g task hands-off <id> --reason "…" --until <ids>` gives the task back to code once those
  tasks are done. A hold used to last until somebody remembered it: ten of one team's stood for hours after what they
  waited for had merged. If one of those tasks is rejected, the hold stays and says it's lifted by hand.
- **A branch that conflicts hears of it at once.** A queued merge tries its branch again each time the team's branch moves.
  One that conflicts by now goes to the front of the line, so its task is back with a builder in minutes. It used to wait its
  turn, up to two hours, to be told.
- **The planner can put a merge first:** `a6g merge <branch> --next "<why>"`, for a blocker or a branch that much else waits
  for. It works on one that's queued already, and the merge log keeps the reason.
- **Work closed and filed again keeps those who wait on it.** `a6g task status <id> rejected --as <new id>` moves them to the
  new number. Closing one without it says who is left waiting, and the planner is told at each wake of tasks that wait on
  closed work, which never start.
- **Work goes to the role that may change all of it.** A task went to a tester when a single one of its files was the
  tester's to write, who could then only stop. Where another role takes that kind of work and may change every file it
  names, it's theirs.
- **A branch hears at hand-in what the merge would refuse it for:** a file outside its role's lane, or a journey's test
  changed by whoever built the journey. Both were first said at the merge, after the reviews and the wait in line.
- **Thinking doesn't wait for the computer.** Approvers, innovators and business leads start whatever the load, as
  councillors do: they build and test nothing.
- **A Mac that signs out doesn't refuse the whole merge line.** A program whose login session ended can't read the Keychain
  again, and with it the team's connection to Mongo. Each queued merge was refused in turn, and told that the machine isn't
  connected, which it was: one team lost over a hundred merges to it in two days, for its planner to queue again. They now
  go back in the line by themselves within a minute or two of somebody signing in, in the order they were in. So does one
  whose gate the sign-out cut off, which used to count as a failed gate. What can't be read now says so.
- **Nothing runs on from a worktree that's gone.** Programs that a finished member left running are ended once its worktree
  has been removed. One test server had kept a processor core busy for nine hours.

## 0.10.1: Finished work goes first

- **Decisions says whose turn it is.** A question you had answered stayed under "Escalated to you" until the planner acted
  on it, and every other proposal looked like it waited on you, while Waiting on you rightly said nothing did. Each is now
  under who has the next move: "Escalated to you" and "Yours to approve" are yours, "With the approver" and "Answered, with
  the planner" are the team's. When none is yours the page says so, and you can still decide any of them.
  - Teams counts only yours beside **Decisions**, where it counted every proposal as "To decide". That step of the work is
    called Proposed there and on a team's overview, as on its board.

- **Finished work goes first, and in order.** Whoever waits for a team's lock now stands in line: the longest wait ends
  first. The slot used to go to whoever looked at the right moment, and a branch of a few words could wait hours to merge
  while later ones went by. A merge, and the check after one, also go before the members' own gates: with every gate slot
  held by a builder's check, one merge used to wait for them while holding the merge lock, and every finished branch
  behind it waited too.
  - The check after merges looks for queued merges before it begins and before each part. It looked only once the suite was
    under way: started in a moment with nothing queued, it held the merge lock through its wait for a gate slot and every
    page, then gave way with nothing to show.

## 0.10.0: Several Macs on a team, and projects that start from the site

- **Start a project says which Mac, first.** The web app's form now opens with a choice of Mac. It used to show only the
  Macs that start projects, and no choice at all when there was one, so your others were missing without a word. Now
  every Mac linked to your account is there, and one that can't be asked yet (not turned on, an older factory, no report
  yet) says why and what to run on it. It can be chosen by itself once it reports, with what you've typed kept.
  - A Mac is still turned on only at its own terminal. The command the site gives makes the folder first, since `a6g`
    refuses one that isn't there, and reports at once.
  - **Start one** on a Mac's card opens the form with that Mac chosen. When the Mac you wanted can't be asked, the form says
    which one it's set to instead.
  - Changing the Mac no longer carries over the last one's repository, subscriptions, or your word that you trust the code.
- **One command makes a Mac ready: `a6g setup`.** It goes through the thirteen things a Mac needs to start projects, asks
  only for what's missing, and ends by saying how the Mac stands. `a6g setup --check` only says it, and changes nothing.
  The Mac's report to the site carries the same list.
- **A start checks first.** Before it makes or clones anything, the Mac goes through all a project needs of it: T3 Code
  and Claude Code, a subscription that's open, git, GitHub where the team is to open pull requests, room on its disk. It says
  everything that's in the way at once, with one command that puts right what it can and carries on. A project that runs
  on Docker has it started when it isn't running. The form says the same beforehand, from the Mac's last report.
- **One command to set a Mac up, and what each one lacks.** Start a project and Machines say `a6g setup` where they gave
  three or four commands in turn (a Mac on an older factory is still given those). A Mac's card says when a start on it
  would stop now, why, and what to run.
- **A start that stops can be carried on, with all you chose.** One command, `a6g projects start <team>`, goes on from
  where it stopped, also when the team was registered already; its budget, its working agreement, its subscriptions and
  "wait for me" used to be lost on the way. Asking again keeps the repository the first try had. A start whose Mac has
  said nothing for 90 minutes is over, and its name is free again.
- **A start under way can be stopped, from its card, with a code.** The Mac ends what it runs for it (the setup agent, its
  checks, what they brought up) and registers nothing. What it made stays, and the card says where. At the Mac it's
  `a6g projects stop <team>`.
- **A start can give the planner, and builders and testers, subscriptions of their own,** under the order for everyone.
- **A start that waits says behind which.** A Mac takes its asks one at a time, in the order they were made; it used to go by
  their names.
- **A Mac that couldn't do it is shown that way.** One that can't see an ask, or couldn't carry it out, says so with the
  command that puts it right. Turning a Mac on for projects installs the watchdog that picks them up, and linking one asks
  what to call it before its database is connected.
- **Linking a Mac again keeps its place on the site,** with what it was asked. Unlinking one withdraws what it hadn't begun.
- **Budgets on the site say what they do.** The form shows the limits on single subscriptions, and no longer drops them
  without a word when the unit changes or the budget is cleared. Start a project says that a percent budget holds nothing until
  the subscription's week has been measured.
- **What went wrong on a Mac is labelled as that Mac's error,** on a start's card, on a team's line for a Mac and in the email:
  the reason, what to do and the command, with what was printed there under Details.
- **Teams lists every step that brings a team's tasks to the site.** Two were missing.
- **A secret that couldn't be saved can be sent again at once,** and the site names the database permission it lacks.
- **A team goes on where it used to stand still.**
  - A task whose tries are used up gives its place to the one behind it, and one that names only files a role may not change
    isn't given to that role.
  - A merge refused for something only the branch can put right sends its task back to be changed. It used to stay in review,
    with nobody told.
  - Claude being out of reach, or refusing a login, no longer counts as a failed try at a task. Starts on that subscription
    wait, one at a time finds out whether it answers again, and you hear when it lasts a quarter of an hour and when it's over.
  - You're told when every turn the planner takes fails, with what the error said.
  - Allowing a commit from the web app ends when it's done. Its job used to stay on the Mac for good, on a team whose tasks are
    in MongoDB.
  - Several members started in one minute no longer count on the same spare room, and a start that waits for this Mac, a
    subscription or the budget isn't handed to the planner as if it had failed.
  - `a6g env` says so when another program is on the app's port, where members used to test yesterday's app.
  - When work is ready and nothing has started for a quarter of an hour, `a6g status`, the overview and the board say why in
    one line (an outage, a subscription, the budget, tries used up, a busy Mac, places taken, or the planner), and what to do.
- **A Mac keeps its place under a new name.** Its claimed tasks, its lead and what it used stay with it when you rename it.
  They used to be lost, and the day's spend was counted twice.
- **More than one Mac on a team, from the site.** A team's overview has a line for each of its Macs: its part, who's at work
  there, when it was last heard from and what was spent on it. From there, with a code each time:
  - **Put another Mac on it.** One of your own that starts projects clones the team's code from GitHub, registers and
    builds beside the others. The first time, the lead puts its own name in the team's rules and pushes that; the page says
    what the team does differently from then on, before you agree.
  - **Take one off it,** once those at work there have finished or at once, **or make another the lead.** Where the team's
    rules don't let that Mac lead yet, the lead puts it in them and pushes that first.
  - **Take back what you asked,** until the Mac has begun to change anything, and clear what stopped. You're emailed when a Mac
    can't do it or stops halfway. Unlinking a Mac, or deleting the team, withdraws what was still asked.
  - **Take a Mac that's gone for good off the list,** here or with `a6g unregister <team> --machine <name>`. Here, the site's
    database user needs `remove` on `machines` in the task graphs' database (web/README.md, Atlas).
  - **Give each Mac its own subscriptions, and a limit of its own.** At the limit that Mac starts nobody more until the next
    day or week, and the others go on. At a terminal it's `a6g budget <team> --machine <name>`.
  - Each Mac needs this version, and carries out only what's signed and addressed to it, once. One that's asked says each
    step. Update every Mac of a team before you give one a limit: `a6g budget` on an older one drops it.
- **A team knows which Macs run it.** A second lead, or a second Mac with the same name, is refused with what to do instead;
  `a6g register --force` goes on when the other Mac is gone for good. A team that named no lead used to be led by every Mac it
  was registered on. When no Mac answers to the name in `tasks.lead`, `a6g status` and `a6g doctor` say so, with what to do.
- **Budgets hold on every Mac.** One that only builds starts nobody once the team's budget is spent, also while the lead is
  off, and looks at its own load before each start. Two Claude accounts with the same name on two Macs aren't counted as
  one any more.
- **A Mac that takes the lead keeps the subscriptions you chose on it,** or finds the old lead's by account, and says which.
- **When Claude turns a request away at a subscription's limit, the team moves on or waits at once,** instead of
  failing on it until the next reading. When a subscription's usage can't be read, you're told why after an hour and again
  when it's back, and your limits hold by an estimate meanwhile.
- **`a6g task migrate` asks for the MongoDB connection before it asks for a pause,** and carries on a copy that was cut short.
- **`a6g clean <team>` says which finished worktrees can go.** Each is a whole checkout with its own packages and build
  output. It lists those that hold nothing, and says what each of the rest does: files nobody committed, commits no branch
  has, a task or a program still at it. Alone it changes nothing; `--remove` removes the first kind, looking at each again
  just before.
- **Opus and Sonnet are 5.6.** A role set to `opus` or `sonnet` runs on the newer model, at the same price. A team that
  named one of them in full already had it counted at nothing in its budget; it's counted now.
- **The guard refuses less of what's harmless, and more of what isn't.** `pnpm exec playwright test -g '…'` isn't a global
  install, `wrangler d1 … --local` isn't a deploy, and a member may close the preview it opened. An address on this machine
  may have its port in a variable (`localhost:$PORT`) when the command gives that its digits, or `team.json` does.
  Cloudflare's own `cf`, which deploys and sets secrets, is held to the deploy rule; and a variable that could carry an
  address somewhere else is refused, with how to write it.
- **The site's type and layouts are on one scale.** Seven sizes of type where there were 27, and four widths at which a page
  changes where there were 20. `docs/design.md` says what the look is for, and a test keeps to it.
- **For whoever runs the site: `npm run deploy -- <stage>` looks first.** It says everything that would stop the deploy
  before it starts one, and asks the site after. Production without its address, or without one for its alarm, is refused: a
  deploy without one used to take it away without a word. So is a stage given another stage's address, and an AWS account
  that has no production site. `docs/releasing.md` is the one procedure, backups included.
- **A gate ends after two hours.** One that hangs used to hold every merge until somebody noticed. If yours takes longer than
  that, set `gate.timeLimit` in `team.json` before you upgrade, or it can't merge.
- **CI leaves nothing out.** It used to skip every test that drives a browser or a container, and never built the web app.
- **Cloned this repository before 26 December 2026? Clone it again.** Its history was written anew, so a `git pull` there can't
  go on from what it had.

## 0.9.0: The complete factory, and whole journeys

- **Code can do the routine, and the planner decides (`a6g handoffs`, `a6g dispatch`).** Two thirds of what the planner
  cost went on what a rule already settles: starting a reviewer, queueing an approved merge, starting the next builder.
  A team's map (`.a6g/handoffs.json`) now says who does each of 48 hand-offs, and the factory's code does the ones it's
  given. **A team with no map works exactly as before.**
  - Five packs to start from: `classic` (as before), `flow`, `fast`, `regulated` and `upkeep`. `a6g handoffs try` plays a team's
    own history back against one before it's used.
  - It turns on a step at a time (`a6g handoffs mode <team> shadow|half|on|off`): `shadow` writes down what
    code would do, `half` gives it the odd-numbered tasks, `on` gives it all. `a6g dispatch report` compares them.
  - What's due is worked out from the graph each time, so a crash or a lost message loses nothing, and everything done is
    recorded once. Code holds to the same limits, pace, pauses and approvals as the planner.
  - What a map asks for that would never happen is refused, with what to say instead. Every version of it is kept,
    whoever changed the file, and `a6g handoffs back` goes to the one before.
  - With `"ticks": "quiet"` the planner is woken only for what waits for it, and once a day while everything waits for
    you. `a6g metrics` counts its turns that changed nothing.
  - On the web app, a team's Settings lead to who does each hand-off, stage by stage. Change it there with a code, or try the
    change on the team's own history first.
- **A team's own checks, schedules, steps and roles.** Something more that must hold before a merge, given by a
  command, a role or you; work set off by time; your own commands, run on a throwaway copy with no network and nothing of
  yours in reach; and roles you write, on one of three bases, so the guard always knows what they can do. A check that's
  yours waits on the web app under Waiting on you, where it passes with a code or goes back with what's wrong;
  `a6g status` and `a6g task show` say so too, with the command. A command that couldn't run is never held against the
  branch: it's run again, then the planner hears why. Checks and schedules are added, changed and taken away on the web
  app too, from the steps and roles the team's repository already has.
- **Members are counted once, whoever started them.** The limits, the pace and the stuck-member checks used to see only
  what the planner started.
- **Is the app finished? (`a6g ready`)** It's worked out from evidence, against a checklist you start with
  `a6g ready --init`: works, safe, fast, usable, runs, lawful, operable, learning. Nobody marks a line done.
- **Walkers.** An optional role that has only the running app. With walks on, a journey closes after two clean walks in a
  row, by different people or on different devices. Code can start the walks a journey needs, if your map gives it that:
  not while what the last one found is open, nor while the app is behind the branch.
- **Acceptance criteria.** `a6g task add --criterion "…"`; each is matched to the test that proves it. With a checklist,
  the harness check also finds tests that assert nothing, and pages can have weight and response budgets.
- **Prototypes and groups.** `a6g task prototype` holds a big bet while throwaway versions are made; you pick one, and none
  of them ever merges. `a6g task group` builds small related findings on one branch with one review; each closes on its
  own, when a commit names it.
- **The test bench (`a6g bench`).** It tries a role, a prompt or a model on code whose defects are known, and compares two
  runs by what they found and what they cost. It starts Claude sessions, so it needs `--spend`. A walker is tried on the app
  itself, brought up as it was before each fix, where the team gives branches environments of their own.
- **Why is it set that way? (`a6g config explain <setting>`)** What a setting is on this team, which layer set it, and what
  else it can be. `a6g config` shows them all.
- **Linux.** The watchdog, notifications and stored secrets work on Linux as well as macOS.
- **Each member in a container of its own** (`sandbox` in team.json, off by default). It reaches only the hosts you list
  and the model, and can't read your files or secrets. Reviews, checks and allowances are then signed, and the merge
  queue takes no others. The team's own steps and a branch's migrations run in containers too, and previews don't go
  with it. See docs/sandbox.md.
- **An environment for each branch** (`environment.perBranch`, off by default). `a6g env up --branch <b>` gives a branch
  its own ports and a copy of the database, with its migrations run on the copy. A command that hangs is stopped, and
  you're told. See docs/branch-environments.md.
- **Claude by an API key, Amazon Bedrock, Google Cloud or Microsoft Foundry**, beside your subscriptions, with the models
  each team may use. See docs/other-routes.md.
- **From merged to live (`a6g release`).** `.a6g/release.json` says how your app reaches people, in your own commands. The
  team prepares a release; only you, at your own terminal, put it live or take it back, and what you agreed to is read again
  before anything runs. It's watched, and taken back by itself if it isn't well, though not because your own connection
  dropped. If the machine that put it live is gone, the one that leads can take it back. The team's page on the web app
  shows what's live, the previews and what goes wrong.
- **Previews**, off until you unlock them: code puts each branch in review up with made-up data, and takes it down again.
  A preview's code never runs while production's keys are in use, and reaches nothing already listening on your machine
  except the ports you name.
- **What goes wrong live comes back as work.** Errors, from a command of yours or Sentry's signed webhooks, are grouped, tied
  to their release, stripped of the personal details it can recognise, and become a task once a test shows them. Whatever
  isn't taken in is counted and said. It goes on while the team is paused; nobody is started for it.
- **Practice.** A backup is restored and a preview rolled back on a schedule, or when you ask, and the app checklist reads the
  evidence.
- **`a6g unregister` lists what's still up** (previews, branch environments, a release being watched) and refuses, so nothing is
  left running by nobody. `--force` leaves it. Deleting a team on the web app does the same.
- **Feature flags** with a day they must be gone by (`.a6g/flags.json`).
- **Upkeep.** The `upkeep` pack files package updates, with what they break, and files nothing uses, once a week.
- **More languages.** `a6g init` knows Python, Go, Ruby, Java, Kotlin, C#, PHP and Rust. With `"blast": "all"`, `a6g blast`
  follows their imports, and `"security": { "audit": "all" }` audits their lockfiles with each one's own tool, or
  osv-scanner for Maven and Gradle.
- **Organisations.** Teams can belong to one, with groups of people, roles you define, and each of your rights held by the
  people you name, two of them where you say so. With none set up, nothing changes. The second of two sees all of what they
  agree to, and it runs once; they're emailed when it waits, and whoever asked if it's refused or runs out. Leaving an organisation, or moving a team, takes the roles that went with it, and a right
  nobody is left to hold is held by nobody.
- **Your own sign-in.** OpenID Connect or SAML for the domains you prove, and a directory (SCIM) that signs people out as
  they leave. Only an organisation's admin changes it, with a code, and every admin is told. It opens an account that has a
  part elsewhere only once that person allows it. API tokens stop when their person's sign-in is due; a linked Mac goes on.
- **Rules an organisation locks**, with the reason. A team may be stricter, never looser.
- **An audit trail (`a6g audit`)** of what people, code, agents and machines did, which shows if it was changed. Export it
  as JSON lines or CSV, or let your SIEM fetch what's new with a token of its own. A team that moves leaves its past with
  the organisation it had.
- **A copy of what's kept** of a person or an organisation, and deleting it.
- **Signed asks (`a6g connect app --signed`).** This machine's teams act only on what the web app signed, or what's asked at
  its terminal: pauses, budgets, approvals and the organisation's own rules too. A machine that takes over holds to the
  same, so work approved on the old lead itself is put to the approver again.
- **What departments spend**, and a budget their teams share: on the web app, or in `~/.a6g/organisation.json` for teams
  whose tasks are files on one machine.
- **Connect a team to your own tools**, each off until you set it up: signed webhooks and events, an HTTP API and an MCP
  server with scoped tokens, merging through GitHub or GitLab pull requests with their CI as the gate, requests from
  Jira, Linear and GitHub Issues, questions and answers in Slack and Microsoft Teams, and OpenTelemetry. You're told once
  when one stops working, and when it works again. New in team.json: `merge` and `gate.ci`. See docs/connections.md.
- **A second machine can take over.** `tasks.standby` names it, `tasks.takeOverAfter` lets it do so by itself, and
  `a6g start <team> --take-over` does it by hand. Only one machine ever leads: a lead that wakes up late can't merge. The
  new one loses no commit, does no scheduled turn twice, takes only signed asks if the old one did, and says which release
  is live and where to take it back. Ahead of time, `a6g status` on it names the connections and secrets it would be without.
- **Backup and restore.** `a6g backup`, `a6g restore`, and `--rehearse`, which tries a backup and times it. `backup` in
  team.json does it on a schedule, and you're told when one fails. The audit trail goes with it, and it says what it
  leaves out.
- **Upgrades you can undo.** `a6g upgrade <team> --back` keeps the work done since, and `a6g versions use` moves the
  machine. An upgrade that changes stored data backs it up first.
- **What's wrong, for a program or a helper.** Nobody leading, merges that can't be pushed, a planner that failed, a backup
  that never worked: `a6g status --json`, `/status` and `/api/v1/status` on the web app, and
  `a6g support`: a file with no name, path, key or task's words in it.
- **Signed releases.** A tarball with digests, a signature and a bill of materials, and an installer that refuses anything
  else. A Helm chart and an image for a lead are included; neither has been built or run yet.
- **Guides** for administrators, security reviews and developers, and `SECURITY.md`.
- **A merge that was cut off is finished.** One that was stopped (the Mac restarted, say) after its branch landed and
  before its task closed used to leave that task in review for good, since queueing it again found nothing to merge. Queue
  it again now and it closes the task, and the check after merges still runs. Tasks that couldn't be reached to close are
  closed by the next merge, or by `a6g merge --push`.
- **The Constitution allows for it.** Articles 2 and 4 let the factory's own code start members and queue merges, where
  your map gives it that and every approval the branch needs holds.
- **A journey is finished for everyone in it, or it isn't finished** (`"journeys": { "whole": true }` in `team.json`, or
  `a6g init --whole-journeys`; no team has it until you turn it on). The planner writes a journey's record:
  who is in it, every state it can be in, what each person sees, can do next and is told, and what varies from one time
  to the next (how many, the least and the most, a second try). Each member with a seat
  reads it once before its features can be claimed, every state asks for a test, and it closes once its panel has used
  the finished thing (`a6g journey`). A finished journey whose record changes, or whose tasks are built again, is open
  until its panel has seen it as it is. Turned off again, or a role taken away, it holds nothing up.
- **Walkers in a whole journey.** The walker there knows only who it is and what it wants, uses the product in the factory's own browser
  (`a6g walk`), and is kept from the code, the plan and the task graph by the guard. Its pass quotes a screen its walk
  came to. A control keeps its number while it stays the same one, so an old number never presses something else, and the
  browser opens the app and nothing else on the machine.
- **An architect.** A new role that says what work extending the product builds on before anyone claims it. A branch that
  drops or renames stored data merges only once its task says how that's undone.
- **An order of work, and bets.** What's begun, then what people asked for, then the rest, then new ideas; a new idea
  names its number, its goal and the day the team looks (`a6g task bet`).
- **What waits for you.** `a6g release status` says what waits to be promoted and what stops it, production's missing settings by
  name among them, and says where it can't tell; `release.maxTasks` holds new ideas until you promote, a squashed
  promotion counted.
- **`a6g benchmark`** scores what a panel found against the defects known to have been in a version.
- **One walker, two ways.** A team's walker walks as one of the people in a journey's record where journeys are whole, and
  by the app checklist (`.a6g/app.json` `walks`) anywhere else. `a6g check` refuses a team that turns both on.
  Where journeys are whole, their panels and the tests of their states show the checklist's lines on walks; code leaves
  the panels to the planner, and starts no ideas while such a journey is unfinished or past `release.maxTasks`. Members
  in containers (`sandbox`) aren't for such a team yet.
- **Upgrading.** Nothing here turns itself on: a team whose files you leave alone works as it did.
  - `a6g upgrade <team>` for each team. It gives the planner and the roles their new instructions, and the team all of the
    above: its map, checks, releases, walks and connections, and its organisation's rules, which a Mac on an earlier
    version doesn't hold it to (the site says which teams those are). No stored data changes form, and
    `a6g upgrade <team> --back` undoes it, once you take out of team.json what the earlier version doesn't know.
  - The web app needs a deploy, before the Macs or after: either works with the other's earlier version. Its database user
    needs more than it had, for API tokens and for organisations: web/README.md says what, under Deploying and Atlas, and
    `npm run create-indexes` once more as the operator. Without that the site works as before, and says what's missing
    where it's needed.
  - Whole journeys are off too, until a team turns them on. The site shows a journey's record and panel, and a proposal's
    bet, once it's deployed.
  - Then `a6g handoffs` in a team's checkout says what its code could take over. README.md, "Code does the routine", has
    the way to turn it on and off.

## 0.8.38: A factory file spelled another way is refused

- **A branch can't replace a factory file by spelling its path another way.** A Mac's disk takes `.A6G/team.json` for
  `.a6g/team.json`, and Git keeps the two apart: a member's branch that added the one passed the lane rules, and the
  checkout wrote it over the team's own settings, who approves its work included. Now a path is judged as the disk
  takes it, whatever its case and however its letters are written:
  - The merge queue refuses such a file in any member's branch, and any file or folder added beside one that's the same
    name there ("adds src/App.ts beside src/app.ts: on a Mac's disk they're one name").
  - The guard refuses writing one, and reads the names of secret files (`.ENV`), git's own configuration
    (`.GIT/config`) and the run folder's records the same way.
- **Upgrading.** The factory's alone: no web deploy. `a6g upgrade <team>` for each team.

## 0.8.37: A sign-in's end is read from Claude Code itself, a week ahead

- **When a subscription's sign-in ends is read from Claude Code (`claude auth status`),** not from a warning its usage
  report doesn't print: you're told a week ahead, once, here and through your channels, what signs it in again. And
  `a6g subscriptions` says a subscription it holds is signed out, where it said it was signed in to another account.
- **Upgrading.** The factory's alone: no web deploy. The watchdog reads it from its next quarter-hour reading;
  `a6g upgrade <team>` for nothing else.

## 0.8.36: What every member carries stays short, a busy machine says so, and a signed-out subscription reaches you

- **What every member carries on every request stays short.** A role's rules are in its context on every request it
  makes, and they carried the team's whole decision log and lessons, which grow as long as it works: on the busiest
  team, a month in, they were three quarters of every role's rules, its members began each session at 137,000 tokens
  (49,000 on a team with short ones), and the planner's context filled within a few turns of being summarised
  ("Autocompact is thrashing", 16 times in a month). Now:
  - Those who make or weigh the product calls (the planner, the approver, the council, the innovator, the business
    lead) carry the newest decisions, up to 12,000 characters, and are told to search `.a6g/decisions.md` for the rest.
    The others carry none once the log passes 6,000: their tasks' briefs and notes carry the ones that bear on them.
  - Every member carries the newest lessons, up to 12,000 characters; past that the planner is asked, each wake, to
    condense `.a6g/lessons.md`.
  - The repository's `CLAUDE.md` is in every member's context whole. Every role is told to keep it to commands and
    conventions, with each area's documentation in `docs/`; past 25,000 characters the planner is asked to file a chore
    that moves it there. `a6g doctor`'s word on a planner with too little room says so.
  - On the busiest team, the builders', reviewers' and testers' rules go from 171,000 characters to 34,000, the
    planner's from 196,000 to 72,000.
- **A machine too busy to start members says so before the planner tries.** The guard starts no member while this Mac's
  load is past twice its cores, and the planner went on trying role after role, tick after tick: on the busiest team
  about 3,500 refusals in a month, each a planner request. Now the tick says the Mac is busy and to start none this
  wake, no routine tick is sent while the team's own members are at work (their reports wake the planner), and the
  guard's refusal says to start no member of any role this wake.
- **A subscription signed out, or whose sign-in ends within the week, reaches you.** The watchdog said only that it
  couldn't read the subscription's usage. Now one that's signed out holds its teams, which couldn't run on it anyway,
  and you're told once, here and through your channels, with what signs it in (`a6g subscriptions signin <name>`);
  and when Claude Code warns that a sign-in ends soon (it can't be renewed in place), you're told before then.
- **The innovator and the business lead read pages the way Claude Code does now,** through its `web-fetch` agent:
  their rules named a `WebFetch` of their own, which Claude Code no longer gives them.
- **Upgrading.** The factory's alone: no web deploy. `a6g upgrade <team>`: each role's rules are compiled again at
  its next session, shorter where the team's decisions, lessons or CLAUDE.md are long, and a planner whose lessons or
  CLAUDE.md are past their limits is asked to condense or move them. The planner's window is fitted again to what it
  now carries (`a6g doctor` says when it's too small). A subscription that's signed out is held from the watchdog's
  next reading, and you're told what signs it in.

## 0.8.35: Where every dollar goes, spending that goes nowhere stopped, and the operator's asks from the web app

- **Every dollar a team spends says what it was for.** Each is a member's (its role) and a task's or, with none, a
  reason's. Reviewers, security reviewers and the approver work on the integration branch, so before this their spend
  had no task: on a busy team, about three quarters of it. Now the message that opened each turn says (a reviewer's
  "Review task 142", a member's report, the merge queue's word) and, for the planner and the approver, the task each
  turns to with a command. Spend with no task has a reason in words: routine check-ins, catching up after a context
  filled, idea passes, page audits and the rest. On the team that ran most in the last month, 78% now lands on a task
  and all but a few dollars of the rest on a named reason.
  - **`a6g metrics --spend`** and the web app's **Where it went** page (from the overview's Spend): by member, each
    member's dollars by task and reason; the costliest tasks, each with who spent on it; what had no task, by reason.
  - Each day's rows also keep the members they came from and their dollars hour by hour.
  - **Cost per merged task** in `a6g metrics --quality` counts the reviews and the planner's turns on a task too, not
    only its branch: closer to what it cost.
- **Spending that goes nowhere is stopped.** The watchdog stops approved work that has spent $25 since it last moved
  forward while its history shows a loop (sent back, let go and taken up again, handed in again at the same commit,
  notes going back and forth), or $50 with nothing in its history at all, and raises it to you as a question: try it
  again, or drop it. It pauses the team after $60 with nothing moving anywhere. Work that costs and moves is never stopped.
  `a6g budget <team> --loop-task <$|off> --loop-team <$|off>`, or the budget on Settings, changes the limits.
- **Stop and interrupt, for an emergency.** `a6g pause <team> --interrupt`, and Stop and interrupt… beside the team's
  name on the web app (first under ⋯ on a phone; after a dialog that says what it does), stop the team and interrupt
  every member at work and the planner's current turn at once, instead of letting them finish. It's T3 Code's own Stop,
  sent to its server, for the team's threads only: never your own sessions or another team's. Nothing starts again until
  you resume it; then the planner hears what was interrupted and which tasks those members held, and starts that work
  again from its last commit (what a member hadn't committed stays in its worktree). The Controls panel says what was
  stopped. On a team stopped already, Interrupt… stops what's still finishing its turn; a worker machine's builders are
  interrupted by its own watchdog within a few minutes.
- **Allow a commit that checks less from Waiting on you.** When the merge queue holds a branch because it checks less
  than the team's tests did (a test skipped or removed, the suite's listing broken), the planner raises it to you on its
  task with that commit, and the item offers Allow this commit… beside your answers, with your reason (started from the
  team's, where it recommends allowing); an answer alone doesn't let it merge. The team's Mac allows it within a minute
  as `a6g harness allow` does, answers the question with it, and the planner queues the merge again; the task's page
  offers it too. Only an admin can, and it's in the audit log. `a6g harness allow` at the terminal works as before, and
  `a6g task show` names the commit.
- **The asks only you may make are signed by the web app.** Allowing a commit that checks less and storing a secret
  are acted on by the team's lead only with the web app's signature, checked with the key its answer to the Mac's
  first report gave (kept until `a6g connect app` links the Mac again), and the lead checks again that the question
  still carries that commit. The signature covers a secret's sealed value too, and each signed ask is acted on once.
  Whoever else can write the task graph's database can't ask either, or swap in a value of their own. Allowing a commit asks
  for a code from your authenticator, as the budget and secrets do; an ask to allow one expires after an hour unread.
- **Set a key the team is blocked on from the web app, sealed so the site never can read it.** When the planner raises a block
  for a key only you hold, it now says where it goes, as the store command with no value
  (`--secret "sst secret set StripeKey --stage production"`), read with the guard's store forms as it's raised: a
  store's set command, the secret's name and what it's for, never a value, an option that could carry one, or shell.
  Waiting on you and the task's page show it ("Goes to: …, on studio"), with a field no form carries and a code from
  your authenticator. Your browser seals the value to the team's lead, so the site and its database only ever hold
  ciphertext, kept at most an hour and deleted once it's stored; the lead stores it within a minute, with the value on
  standard input and never in a command line, a log or what it says back, and the planner hears it's set as your
  answer. The page says set, waiting for the Mac, then set, or why not; the audit log says where it went, never the
  value.
- **A secret is stored with the Mac's own install of its store**, never one from the team's checkout: a destination
  names the store itself (no `npx`, `pnpm`, `yarn` in front, which would run the team's own script or
  `node_modules/.bin` first), and a lead without one says what to install. A sealed value is stored once: put back in
  the database later, it's refused.
- **Each lead keeps a key for that, in its Keychain.** It's made the first time a Mac reports leading a team on the web
  app; its public half goes with every report, and `a6g connect` shows its id, as the page does beside the form. A
  secret is sealed only to the one Mac that says it leads the team, and only when it's linked to an admin's account;
  a lead on an older factory version says to install a newer one there.
- **Machines says when a Mac is unwell, and what to do.** Each Mac's report now says how it is: T3 Code's and Claude
  Code's versions against what this factory supports, whether T3 Code answers, whether the watchdog is installed and
  when it last ran, whether each team's Docker engine is up, and what `a6g doctor` last found there. A Mac that's well
  looks as it did. One with a problem says it at the top of its card, a line each, the worst first, lit red when its
  teams can't run and amber otherwise; each line opens on what to do (the command to run on the Mac, or doctor's own
  lines). A Mac that stops reporting while it runs a team says that first, rather than only "not reporting". The
  watchdog has doctor look the Mac over once an hour, in the background, and every run of `a6g doctor` at the
  terminal counts too. While T3 Code isn't answering, the watchdog still reports, so the page says why nothing runs.
  A report from an older factory, or one whose word on its health can't be read, still counts; it just says nothing
  of how the Mac is.
- **Three new emails, each in your notification settings like the others.** **A Mac goes quiet:** a linked Mac that
  runs a team has sent nothing for half an hour, or its T3 Code hasn't answered for that long, emailed once per
  silence with what its last report said, and once more when it's back. Its person hears of it, and admins, as they
  see it on Machines; at once by default. **A project doesn't start:** one you asked a Mac to start stopped, was
  refused, or wasn't picked up within a day, with why and what to do; to the admin who asked. **Budget warnings:** a
  team has spent four fifths of a limit, or its budget paused it or started it again, as the watchdog already told
  you on the Mac; to admins. The watchdog records the warning beside the team's pauses, so the web app sees it.
- **The planner can't wake a member while the team is stopped:** a message to one is refused, so a member your stop
  interrupted stays stopped until you resume.
- **The sign-up page says what you can turn off.** It said either protection could be turned off from the account
  page; since 0.8.14 two-factor authentication stays on, and only the new-IP check can be.
- **Upgrading.** The web app needs a deploy: Where it went, Machines' health, the new emails, Allow this commit, Stop
  and interrupt, and the secret field are its. It signs the operator's asks with a key derived from its auth secret, so
  nothing new is set; each Mac keeps that key from its next report. `a6g upgrade <team>` for the planner's
  instructions (where a key goes, as the store itself; allowing a commit; tasks the watchdog stops) and the watchdog's:
  on each Mac's first run after it, what it counted is counted again from the transcripts for the last 27 days (about
  half a minute on a busy team), so those days say what each dollar was for; older days keep what they said. A lead
  that's to store secrets set on the web app needs its own install of the store, outside any project: `brew install
sst/tap/sst` (or `npm install --global sst`), `npm install --global vercel`, `brew install gh`.

## 0.8.34: Waiting on you reads from the top down, and the console takes the Ano trim

- **Waiting on you reads from the top down, clearer with each line.** Each item is a card that opens with its title
  (the question, where the team gave one), alone; then a grey line of facts, what makes it pressing first, as chips
  (blocked, what it holds up), then which task (major work in darker type), the other waiting item it goes with (said
  on both), and how long it has waited; then why it's yours, in the one line of the team's reason that says so, with a
  "more" that opens the whole reason in its place, the sentence you'd read marked; then the answer. More detail, under
  the answer, says what it holds before it's opened and opens in layers, the plainest first: how the task's brief (or
  the question as the team put it) opens; the task by its own name, and who asked; the team's notes, newest first,
  with how the newest opens on their line (one that only repeats why it's yours left out); the rest of the brief, its
  points set apart; the rule that asked; what it holds up; and skipping the question to approve or reject the task
  outright, with what that does.
- **Answer early, and nothing said twice.** The team's recommendation is said once, whole, where you act on it. On a
  lettered option: "Team recommends:" and the team's reason, under the option's name. For a question with only a
  recommendation: a Yes or a No, the recommendation under the yes, its verdict in bold ("Approve, on conditions").
  Under a title that only names the work (one asked before questions carried their own line), the recommendation is
  the ask, so it's said under the title as what the team proposes, over Agree or Disagree. None is chosen for you, and
  a note is offered once one is. Beside lettered options the way out is "Something else: I'll say what"; a
  recommendation that names an option the item doesn't offer reads without the letter. Under a council the options
  keep their letters in order, and an option's score (the council's confidence, the recommended one's bar the solid
  one) opens how each seat scored it. The key just says Send.
- **The page reads in teams.** A line of each team with its count at the top; a team's name over a rule, heavier than
  any title, which stays in view while you're among its items; blocked work first, in a team and on the page, then
  what has waited longest. What you've answered and the planner hasn't acted on yet is folded at the foot, past a
  lighter rule of its own and not as a card, apart from what still waits; the teams with nothing waiting and How this
  works are at the foot too.
- **A phone fits.** Nothing runs off its right edge any more: a journey's long name, an option's identifiers, what
  More detail opens keeps to its width, a council's score sits inside its option's card, and the line of facts leaves
  out who asked.
- **The team writes for it.** The planner's and the approver's instructions now have a reason open with one plain
  sentence that says why the decision is yours and what rides on it, without file, variable or command names (the page
  shows it as "Why you"); and a recommendation give its reason without repeating the option, open with its verdict
  where the question has no options, recommend one course (two ways to go are two options), and say who acts on a yes
  when it isn't the team.
- **The look leans toward the new Roadster, the Blackbird and Wet Nellie, a little.** Surfaces are flush and flat in
  cool anodised greys by day and graphite by night, with tight corners and no lit faces or shadows but on what floats.
  A state is one straight 2px line of light along an edge, square at its ends (never bent round a corner), and its
  word stencilled in mono capitals; every chip is such a word. A picked option lights the same way, in cobalt, which
  is kept for the commit and the header's count of what waits on you; other counts are graphite plates cut at one
  corner. What isn't needed to act waits behind a key or a line: the item another goes with is a link's mark and its
  number, Decisions' scores fold to one line that opens the bars, a task's brief shows its opening with the rest a
  line away, and an answered item's state is a word on its quote. The folds that read in layers slide open (not with
  reduced motion).
- **Said once, and only when it's news.** A team at work no longer says "active", and its row on Teams no longer says
  spend isn't counted. Discard on a waiting row shows when you point at the row (always on a touch screen). The
  Overview's graph folds its waiting list to a line, as the banner above already says it, and its progress counts use
  the Teams page's words. Decisions and a task's page give each item its title alone, with its marks and facts in one
  grey line under it, as Waiting on you does. On Decisions the scores are stencilled beside "Show the case", which
  opens the bars with the rest of the case. A task waiting on you says what it asks over the key that answers it. An
  empty case is one line in Where it stands, and a long approval note opens from a line.
- **Finer trim.** At night the count plates are a step back and amber sits under red. The team's rule under its name
  is 1px. The council's meters are graphite, so cobalt marks only the option you picked and Send. Ids are one quiet
  mono, and the team's Settings key is a set of sliders. The logo's corner is tighter, and chevrons have square ends.
  The answered and settled folds lie on a flat panel, off the ruled sheet. On a phone each waiting item runs edge to
  edge, with its light on the screen's edge, and on a touch screen its options and Send are a thumb's height.
- **The trim reaches every page.**
  - **The agreement (how much the team asks you):**
    - A picked choice is lit by the same 2px bar as on Waiting on you, and so is the level in force. Set it stays
      plain until the slider moves.
    - The level's name is said once. How a question is graded is folded under the comparison.
    - The step-back interval sits under "When it has capacity", the only choice it goes with, and shows only while
      that choice is picked; a digest's window likewise.
    - The comparison fades at its cut edge on a phone, and a quiet month is one line.
  - **Board:** lane names no longer break. Every count is a graphite plate, and an empty lane shows none. Cards in
    Blocked no longer light their lane's state again.
  - **Graph:** the drawing takes the cool greys and 4px corners. "You" is a graphite plate, and the Queued link's
    count is said once, in the line under it.
  - **Everywhere else:**
    - The team's own Waiting on you reads in one column.
    - Empty pages are flush and left-aligned.
    - The Direction key marks its own page.
    - The audit log marks only what didn't go through.
- **Upgrading.** The pages and the look are the web app's: they need a deploy, and nothing stored changes shape.
  `a6g upgrade <team>` for the planner's and the approver's instructions, which their next session reads; what
  already waits keeps its words, and the page reads them as they are.

## 0.8.33: The graph shows the work under way and where the queue picks up, and the innovator weighs its bets in one unit

- **Work someone is on now, at work.** A task wears Claude's asterisk in the clay orange a team at work shows while
  someone is on it: built under a lease its builder's heartbeat keeps renewing (on any Mac), or in review while the
  team reports a reviewer at work. It plays before its title in the Graph tab and before where it stands in the
  Overview's drawing and the phone's list, and so does a journey with such work in it; the key says "at work now".
  Work under way that nobody is on (a team stopped, a lease run out, a review not yet taken up) is still in progress,
  without it, and its card says the builder holds it rather than that they're on it. With less motion asked for, the
  asterisk stands still.
- **How long they've been on it.** A task being built says how long its builder has been on it, since they claimed
  it ("the builder has been on it 12 min"), in the Graph tab and the phone's list: work a member has sat on for hours
  shows.
- **A page follows the work it marks.** A team's pages read themselves again each minute while a task is someone's,
  not only while its lead's Mac reports the team at work: a build on a worker Mac is followed too, and the asterisk
  goes within a minute of its lease running out.
- **The Queued view draws the work under way beside the queue.** Each journey says how many of its tasks are queued
  and how many are in progress, and the note over the drawing counts both.
- **Where the queue picks up from.** Where a run of queued or under-way work comes after work that's done, the task
  done last before it is drawn too, faded, saying how long ago it was done and what it leads into.
- **The innovator weighs its bets in one unit.** Every idea's upside is given in the outcome the product exists for, a
  month, at month twelve, so "in order of upside" ranks something; one that can't be put in that unit says so. The
  income bet asks a named payer what they'd pay the product, not what they spend today. While organisations joining
  is the constraint, one bet brings the next organisation: through whom, how many and by when. Getting a ruling's
  effect another way reopens it as surely as undoing it. A change of under a day with nothing to test is a chore, not
  a bet, and a test already on the board is added to, not filed again.
- **Upgrading.** The graph is the web app's alone: it needs a deploy. `a6g upgrade <team>` for the innovator's
  rules, which its next pass reads. Nothing stored changes shape.

## 0.8.32: How much a team asks you is a slider, with two stops past hands-off

An operator who had taken their team's recommendation on most of what it asked wanted to be asked less, and to set
that for each team in one place. The agreement's level is now a slider of five stops on the team's Agreement page.
Each stop asks you about one kind of question fewer than the one before it; the first three are the levels there
were, and the two new ones hand the team more.

- **The slider.** First on the Agreement page, with its own button: a dotted track with five stops, from "Ask
  first" to "On its own", that the keyboard, a drag or a tap on a stop's name moves. Under it, what the chosen stop
  asks you and what it leaves to the team, kind by kind, before you set it. Setting it changes the level alone, at
  once; topics, messages and standing instructions keep their own form below. The page shows the level in force as
  five dots, and all five levels beside each other in one table. It posts without scripts too.
- **Only where it will be read.** A factory version from before the two new stops reads an agreement set to one of
  them as its default level, which asks more, not less. So a team says how many levels its version reads
  (`a6g register` publishes it), and the slider shows the last two locked, with the upgrade command, until it does.
- **Only what's yours** (`yours-only`). Where the council didn't agree, the lead planner decides at the close on the
  option the council's ranking puts first. It's recorded and flagged like any settlement, with every seat's
  reasoning. Never a guarded question: privacy, the team's rules and work only you approve are still settled by
  seats that agree, or by you. And it still reaches you where a seat said the question is yours, or fewer than half
  the seats weighed it.
- **On its own** (`on-its-own`). The team also decides what is otherwise always yours: questions of privacy, its
  rules and the direction. Each still goes to the council where there is one (the planner decides on a team with
  none), and each is flagged under Decided for you. Overturn one and the team asks you about that topic again, until
  you next change the agreement. Article 3 says so: this level is yours to choose, and the team never acts as if it
  were set.
- **Work only you approve, at that stop.** Screened risky, a stakeholder's words, or over the team's size: the
  council may settle on building it, and then the approver approves it, but only when every seat that sat agreed to
  build it. The lead planner never decides that alone: a split, a tie or a council nobody came to still reaches you,
  and your yes approves it there and then. The approval holds only while the decision stands (not overturned, the
  slider not moved back) and the task is as the council read it (not screened, scored or edited since). On a team
  with no council such work is yours as before.
- **What no stop moves.** What only you hold or unlock (a key, an account, money, a policy only you unlock,
  production) still comes to you: a decision unlocks nothing. A direction proposal is yours to answer at every stop,
  and so is ending a journey with finished work. A topic you set to always ask stays asked.
- **The Agreement page suggests the next stop along** when you keep taking the team's recommendation as it stands:
  three answers in four, over five or more, with nothing overturned, at any level (before: only from hands-on, and
  only when every answer had). It never suggests the last stop, and nothing moves until you move it.
- `a6g agreement <team> --level yours-only|on-its-own` sets the same from the terminal. Teams keep the level they
  have: nothing changes until you move the slider.

## 0.8.31: What you're asked depends on what the team's choice would do, and it's decided last

Three questions reached an operator in one evening that their team had already worked out: every seat of its council
agreed each time, and the operator took the recommendation. Each was asked because a gate read a label ("risky",
"privacy") before anything the team had found. Now the gates read what the chosen option does, and they're read at
the planner's last step, with everything the team has said in front of it.

- **A screen for each task.** A request screened risky used to make every task made of it yours to approve, the part
  the screen itself called harmless included. Each task now says what it alone would need (`a6g task add …
--request r3 --screen clear|risky --screen-note "…"`): a part that needs none of it is the approver's to decide
  like any proposal, and only the risky part is yours. A clear request still passes its screen on.
- **Privacy and the team's rules are guarded, not always asked.** On a team with a council, such a question is yours
  wherever the choice moves what you guard: more about a person collected, shown, moved or kept, access given, a
  check loosened, a promise made outside the team, money spent, or anything that can't be undone. A council that
  agrees settles one, flagged for your review, only when every seat also found, on its own, that its choice moves
  none of that (`--keeps`), or is what a principle you confirmed says (`--follows`). One seat that didn't, and it
  reaches you with the reason on it. The direction stays yours always; under a hands-on agreement, and on a team
  with no council, privacy and rules are asked as before. Article 3 says so.
- **The same for work only you may approve.** What the approver sends up because it's screened risky, a
  stakeholder's words, or over the team's size can be settled by the council only on a choice the approver put that
  doesn't build it ("not yet", "count first"). The option that builds it always reaches you, and your yes approves
  it there and then; so does an option a seat added, which may be the same work in another shape. Where the approver
  marked no option as the proposal as written, the council only advises. A stakeholder's work the approver sends up
  on its own call, though the planner screened it clear, is held the same way.
- **Nothing reaches you before the council's close.** On a team with a council the approver's escalation used to
  land in Waiting on you at once, and the council weighed it after. Now it waits on its task for the planner
  (`a6g task show` says "sent up by the approver, for the council first"), the council weighs it with the approver's
  case, under the approver's topic and options, and the close settles it or raises it. That close is the one place
  where what's asked of you is decided. The planner can't move a sent-up task before it, nor decide it alone: the
  approver is the check on the planner's proposals. `a6g task escalate` asks for `--topic` on such a team.
- **Principles: you correct the rule once, not each case.** A question can carry the principle that would settle it
  and others like it, in a line. Tick "Decide ones like this yourselves from now on" beside your answer (or `a6g
task answer <id> --recommended --principle`, or `--principle "<in your words>"`), and it's in force: the planner
  and every seat read it, and the next question it covers is settled and flagged instead of asked. They're on the
  Agreement page and in `a6g principle list`. Withdraw one (`a6g principle withdraw p41`, or the page), or overturn
  a decision that followed it, and the team stops deciding by it.
- **Every one of these is flagged, with each seat's words, under Decided for you.** Overturn one and the council
  stops settling that topic until you set the agreement again, as before.
- **Fixed with it:** a council that advised on a question already with you dropped which option builds the task and
  which drops it, so your answer no longer approved it by itself; they're kept now wherever the council weighed the
  question's own options. A council opened on a task doesn't settle or ask over an approval, a rejection or a
  send-back you made while it sat.
- **Upgrading.** `a6g upgrade <team>`: the planner, approver and councillor rules change, so the planner restarts.
  Nothing stored changes shape. Questions already with you stay as they are.

## 0.8.30: A decision leaves the page the moment you send it, and a member that waits on a person is cleared

- **No waiting on the server.** Approving, rejecting, researching or escalating a proposal on Decisions, answering or
  deciding a question or blocked work in Waiting on you, and agreeing with or overturning a decision on Decided for
  you each take the item off the page as you press the key, while the server does the work behind it: the next one
  is there to read at once, and a toast says when it's done. Before, the item stayed on the page, its key turning,
  until the team's graph had been written, which on a hosted database took seconds.
- **A refusal brings it back.** If the server refuses (the team changed the item since the page was loaded, or the
  move table says no) or the send never reaches it, the item comes back as you left it, what you chose and typed
  still there and the key you pressed in focus, with the reason in a toast. One that's still on the page after it's
  done, such as a proposal sent for research, comes back showing where it is now.
- **You keep your place.** The keyboard goes to the heading of the next item still in sight (the one before, when it
  was the last), never back to the top of the page; a refusal puts it back on the key you pressed, unless you've gone
  on to something else since. When the last item of a list leaves, its section goes with it, heading and count too,
  and the keyboard to the next heading down the page.
- **Which one failed.** Several can be on their way at once, so a refusal's toast names the item ("#12: That didn't
  reach the server.") where its words don't already.
- **Elsewhere as before.** Adding to an answer you've sent, and a direction proposal's own page, keep their turning key.
- **A member that waits on a person.** A member's Claude Code can stop to ask a person before running a command, and
  nobody answers a member's request in T3 Code, so its turn never ended and it held its role's place: two did, for
  seven hours and four. The watchdog now names such a member in its log and `a6g status` with how long it has waited
  ("members waiting on a person: b12 (7 min)") instead of calling it quiet, tells the planner after five minutes and
  every thirty while it lasts, and alerts you at thirty. The planner interrupts it and starts its task again, saying
  what to do differently (its rules say so). You can still answer the request in T3 Code yourself.
- **The command that made it ask is refused first.** Both were commands with two dollar signs straight before a
  bracket in their text (`$${`, also `$$(` and `$$[`), quoted or in a heredoc: a script carried in the command whose
  template string printed a dollar amount. Claude Code 2.1.326 asks a person about those whatever the permission mode
  ("can't be sure it read this command the way the shell will"). The guard now refuses one before Claude Code gets to
  ask, and tells the member to put that text in a file and run the file, so its turn goes on at once. Not in setup,
  where you're at the keyboard to answer.
- **A limit that's reset early gives the model back.** When Claude turns a request away at Fable's own limit, its roles
  run on Opus until the date the refusal gave. If the limit was reset or raised before that date, they stayed on Opus
  until it. Now a usage reading that names the limit with more than ten points of room, taken at least fifteen
  minutes after the last refusal, ends the move, and the watchdog's next run says "runs on Fable again". A reading
  that doesn't name the limit, or one near it, still changes nothing.
- **Upgrading.** `a6g upgrade <team> 0.8.30` for the guard, the watchdog's note and the planner's rule; the web app
  needs a deploy for the Decisions pages.

## 0.8.29: The team proposes where the product goes next, and the graph shows its queue

- **Direction proposals.** When a team has capacity, it proposes where the product goes next, as one decision for you:
  a scope increase (more journeys, a new kind of user or channel, the direction as it is) or a direction change (what
  the product is for, who it serves first, what matters most). It's due when the ideas within the direction run thin
  (the queue under its minimum and the last pass brought fewer than two the planner kept, or most of two weeks' ideas
  rejected), after a few cycles with a journey done, or after a day with nothing to build. One at a time, at most one
  a week, never while the budget has room only for the work under way. `a6g direction ask|draft|read|raise|answer|done|due|show|list`.
- **Drafted, read and weighed.** The innovator's direction pass drafts it: the move in a sentence, the part of the
  direction it changes (quoted) and its new wording, why now with sources, the opportunities and the risks (the first
  always what the current plan loses), the first journeys, the cost, and a smaller step where there is one. The
  business lead reads it; the council weighs it on a new topic, `direction`, which is always yours (Article 3), so it
  only advises.
- **Hard to miss.** A compass at the top right of every page of the team stands out while one waits on you, and its
  card leads the Overview, Waiting on you and the graph's corner. Its review page shows the direction today beside the
  proposed wording, the words that change marked, and the council's scores. Accept it (edited first, if you like), its
  smaller step, not now (a week, a month or three), or no with why. Being signed in is enough: no authenticator code.
- **What you accept is in force at once.** The planner's context says it from that turn; `a6g direction done` writes
  it into `.a6g/direction.md` in your words and commits it under the merge lock (Article 12: no agent edits that file),
  and the planner files its first journeys as proposals.
- **How often** is yours, in the working agreement (`a6g agreement <team> --direction on|asked|off|default
[--direction-every <cycles>]`, or the Agreement form): by default on for a team in cycles, and only when you ask for
  one with a finish line.
- **The queue in the graph.** The Graph tab's `All work · Queued` shows only the features queued to be built, the count
  the planner keeps at the team's minimum, inside their journeys: each says how many of its tasks are queued, the first
  a builder would take is tagged Next, and what comes before one that isn't drawn is said on its card. The Overview
  links to it. A direction proposal is never drawn as work, nor counted on the board.
- **Upgrading.** A team gets it on this release with no change to `team.json`; `a6g register` publishes the queue's
  minimum for the graph.

## 0.8.28: The account page opens however long ago you signed in

- **Account opens on a sign-in older than a day.** The web app's Account page listed where you're signed in through
  Better Auth, which refuses that once the sign-in is a day old, and the whole page failed ("Something went wrong"):
  on a device kept signed in for a week or more, most visits. It now reads your sessions itself, on the server, so
  the page opens, and ending another session works, however old the sign-in. Adding a passkey still takes a sign-in
  from the last day, as Better Auth asks; it now says so ("sign out, sign in again, and try it then") instead of
  "Session is not fresh".

## 0.8.27: A council weighs every question before it reaches you, and the task graph shows who gave the work and what the team decided

- **A council.** A team whose rules list `councillor` puts every question the working agreement would ask to a
  council first: three members, or five when a wrong call would be costly, each from one seat (the people who use the
  product, your intent, the business, engineering, risk, the experience, a skeptic), chosen and weighted by what the
  question is about. The planner brings the options it sees; each seat may add one, scores every option on its own,
  and answers the others once if they didn't agree. `a6g council open|brief|propose|opinion|wait|revise|hold|close|show`.
- **It reaches you only when they don't agree.** A question every seat ranked the same way, none unsure, is recorded in
  the decision log as decided and flagged, with each seat's reasoning, for you to review or overturn. Any other is
  raised to you with each option's score. What's always yours (privacy, the team's rules, a topic your agreement always
  asks about, what the approver sends up) reaches you whatever the council finds, with its ranking beside it.
- **A change of scope is left to the council.** The working agreement has a fourth setting for a topic, beside always
  ask, never ask and follow the level: leave it to the council (`a6g agreement <team> --council scope`, or the
  agreement's form). Such a topic is never the planner's alone: it always goes to the council, which settles it when
  every seat agrees and asks you when they don't. It's the default for scope, where it used to be always asked; on a
  team with no council it's always asked, as before. `--ask scope` keeps it yours whatever the council finds. An
  agreement saved before this is read with the default's choice for scope.
- **A team decision is part of the task graph.** Each decision the team flagged for you, and every one its council
  settled, is a card in the graph with the day it was made, hung in a lane straight over the task it was about: a
  dashed line down to that task, a solid one to each piece of work that followed from it. It isn't a step in the work,
  so the work keeps its own order; the tasks it touched say so too ("a decision about it, 25 Nov"). On the web app's
  Graph and overview, `a6g serve` and `a6g task graph`. The planner ties the work to the decision (`a6g task add "…"
--decision d7`, `a6g task edit <id> --decision d7`), `a6g decision show` lists what it was decided on and what it
  led to, and Decided for you and each task's page link the two.
- **The graph, easier to read.** Every card says where its work stands in the same words in every drawing and the
  key (ready to build, in progress, done, waiting on #…, not approved yet, a question for you, blocked and why), one
  colour each, and who it came from: work you gave the team is tagged **You**, work waiting on you **Needs you**; the
  rest says which member added it, or who requested it. A box over the graph lists what's waiting on you and the team
  decisions for you to review, counted as Waiting on you counts them. Ideas not approved yet that nothing waits on
  are set apart from the steps. The overview fits its panel and each box opens its task. The Graph tab shows cards
  whole, rows sized to them, a status bar over each journey on its top level, and leaves out what the drawing editor
  had for drawing architecture (its level names, tools and counts). On a phone, both are a list in order instead:
  what's waiting on you first, then each journey's steps, with what can happen at the same time and what was decided
  where.
- **It never acts over you.** A council settles only a question that hasn't reached you: one already in your inbox is
  advised on, and its options and recommendation aren't replaced while it waits. If you answer, approve or reject
  while a council sits, it stands down and your word stands. Your working agreement is read again when it closes.
- **A gap the seats say how to close.** In the debate a seat may name the one change that would make another option
  its first choice ("with orders closing at 8 pm"). Where every seat that differs names one for the option that
  leads, each seat is asked once whether it takes that option so changed. All would, none unsure: the council has
  agreed, and settles on the option with its change, word for word. One wouldn't: it's yours, with who would and who
  wouldn't beside it.
- **Every seat reasons from first principles.** Each seat has its own questions that take it down to what is true on
  its ground and up to what a right answer must do, before it reads the options. An opinion says what it reasons from
  (`--from`) and then how its first choice follows, and you read both beside its scores. A council that agrees so
  decides for you whatever a wrong call would cost.
- **What makes an agreement settle anything.** The skeptic looks for the option nobody listed, and says why when
  there is none; the planner brings two or three, so two seats always have room. Any seat can say a question is yours
  whatever its ranking (`--theirs "<why>"`), and then the council doesn't settle: for a question you've already
  decided otherwise, or one that turns on something only you can supply. A settlement with another option close
  behind says so. What a seat couldn't check (`--unknown`) is shown with
  the decision and handed to the planner to find out or ask.
- **An overturn tightens it.** Overturn a decision a council settled and it only advises on that topic until you leave
  the topic to it again (the agreement's form, or `a6g agreement <team> --council <topic>`). The agreement's page and
  `a6g agreement` show the council's own numbers: held, settled, left with you, sent up by a seat, and overturned.
- **Limits it can't talk its way past:** five options, one added per seat; a few hundred characters a seat; about half
  an hour, with a seat that's late left out; one reply each in the debate; one council at a time and two a task. The
  result is worked out from the scores by the command that closes it, and the planner, which leads, has no vote.
- **Waiting on you leads with the decision.** Each item is the question, a quiet "Show more" that holds everything
  else, then the options with their scores and the answer. An icon beside each option opens what every seat scored it
  and why; Decided for you shows the same for what a council settled.
- **Tried with real agents** (the factory's own flags, guard and commands, on a throwaway team): eight councils, one
  of them led by a real planner, then one through T3 Code on a lab team. What that changed: councillors start whatever the machine's load, since a council waits only so long for
  its seats and a councillor runs no build or test; a councillor reads tasks and files none; every command says how
  much may be written, in words as well as characters; a seat's last message is one line.
- A team gets its council with `"councillor": {}` in team.json's `roles`, then `a6g upgrade <team>` and
  `a6g rotate <team>`. Questions already waiting are put to it by the planner. Without the role nothing changes.
- **Waiting on you leaves out teams you paused or stopped.** The header's count and the Teams page's asks count only
  the teams that run: one you paused or stopped asks nothing of you until you resume it. Waiting on you still lists
  what waits on those teams, after the rest, said not to be counted.

## 0.8.26: Fable's limit moves its roles to Opus on the first request turned away, and the scaffolder builds on Opus

- **The first request Claude turns away at Fable's limit moves the roles on Fable to Opus.** The factory learnt that a
  subscription had used up Fable's own limit only from a `/usage` report, read every five to fifteen minutes, and a
  report can lag the limit itself: one team's planner had its turns turned away for half an hour before it moved.
  Claude Code writes its own line for a request it turned away ("You've hit your Fable limit · resets 11am", with the
  reset as a time), and the watchdog reads every transcript on each run already, for what was spent. It now notes
  such a line at once, for the subscription it ran on, until the reset Claude gave (an hour, when it gave none), and
  in the same run the roles on Fable move to Opus: a planner whose turn was turned away is retired and the next starts
  on Opus, and members start on Opus. A later `/usage` report that doesn't name the limit yet doesn't put them back.
  Every team's transcripts are read so, whether or not it keeps a task graph. A request turned away at the limit
  across all models is said in the watchdog's log; no model on that subscription is left to fall back to.
- **Fable decides what gets built; Opus builds it.** Left out of team.json, the planner, the innovator and the business
  lead run on Fable, and every role that builds or checks on Opus: the scaffolder joins the builders, testers,
  reviewers and the approver there. A team that wants its scaffolder on Fable says so (`roles.scaffolder.model`).

## 0.8.25: A page left open follows the team at work

- **An open tab stops showing a team at work once it stops.** A page showing a team at work (the Teams list, and every
  page of that team) reads itself again each minute while it's in view, and at once when it's brought back, so the
  picture follows the team's Mac's reports instead of playing until someone reloads. It goes on doing so for twelve
  hours after the page was opened.
- **What it doesn't count:** members on a worker Mac aren't in the lead's report, so a team that builds on several
  Macs shows only the lead's at work.

## 0.8.24: A team at work shows it, in the web app

- **An orange matrix of lamps while a team works.** Beside a team's name on the Teams list and on its own pages, a
  small 7 by 7 picture of rounded lamps in Claude's clay orange plays while the team's Mac reports the planner in a
  turn or a member running, with a word for the work that leads: Building (blocks dropping onto a stack), Testing (a
  tick drawn cell by cell), Reviewing (a bar passing down a page), Exploring (a light going round) or Thinking (the
  planner alone: Claude's asterisk pulsing). The Status panel shows each kind of member at work with its own picture,
  and the planner with the asterisk while it's in a turn. Who is at work is said for a screen reader and on hover.
- **Only what a Mac reported.** A team paused, one whose report says nobody is at work, or one no Mac has reported for
  a quarter of an hour shows nothing, whatever it was doing last.
- **Played by CSS alone.** The pictures are drawn on the server and played by one keyframe rule: no script, nothing
  to load. Asked for less motion, each stands still on a frame that reads alone. The lamps are at least 3:1 and the
  word 4.5:1 on every surface, in both themes.

## 0.8.23: The operator's answer moves the task, and a large task graph is read in seconds

Found on a team whose operator waited two hours and twenty minutes from an answer to its merge: nine minutes for the
answer to reach the planner, an hour for the planner to act on it, and one question that came back three times.

- **A whole read of a team's tasks in Mongo brings only what changed.** Every `a6g task` command and every watchdog
  run read the whole graph. A hosted database can carry very little: one team's 1,037 tasks (5.6 MB) took 62 seconds
  a read, whatever the compression, so a watchdog run that reads it six times took five to eight minutes and every
  member's command waited a minute. Each machine now keeps the tasks it last read in the team's run folder
  (`kept/tasks/`), asks the database for each task's version and when it changed, and brings only the tasks it
  doesn't hold as they are now. The same read took 3 seconds, and gave the same tasks. The database stays the only
  truth: a kept task is one the database gave, used only at the version it just named, and every write goes to the
  database alone. `A6G_KEPT=0` reads the graph whole every time, as before. The web app already kept its own.
- **An answer that takes the option marked as building the task approves it there and then.** A question's options
  can say what they do to the task: `--builds <letter>` names the one that means "build this task as it is written
  now", `--drops <letter>` the one that means it won't be built (`a6g task status <id> question`, `a6g task ask`,
  `a6g task escalate`). When the operator's answer takes the building option (the recommendation as it stands, the
  option's letter, or a choice in the web app), the task is approved in the same write, as the operator's approval,
  and a builder can claim it without waiting for the planner's turn; taking the dropping option rejects it. Any other
  answer, and any answer in the operator's own words, goes to the planner as before. `a6g task show` says beside each
  option what an answer that takes it does, and `a6g task answer` says what it did. The planner is told of the move
  as the operator's decision, and still records the answer in `.a6g/decisions.md`.
- **The team says what its options do.** A question raised with options is refused until it says which one builds
  the task, or `--builds none`. A proposal the approval rules keep from the approver (over the size, screened risky,
  a stakeholder's words where the operator approves those) goes up as a choice of two or more options with the one
  that approves it marked, as in `--options "Build it as proposed | Not now" --builds a --drops b`. Before, the
  operator's yes to such a proposal sent it back to an approver who could only escalate it again: the answer was no
  approval, and nothing short of `a6g task approve` ended the round.
- **The operator's controls and answers go first on every watchdog run.** launchd starts no run while one is still
  going, so when full runs took longer than the five minutes between them, each followed the last and the pass that
  carries a pause, a resume or an answer "within a minute" never ran. It now runs at the start of every run, the
  full ones too.
- **An answer given in a web app from before this version is moved by the watchdog.** The web app that's deployed
  answers as it did, leaving the task where it was; the lead's watchdog moves it, by the same rules, before it tells
  the planner. The web app moves it itself from its next deploy.

## 0.8.22: A planner with room to work, one that stalled is woken, and a retired one stays retired

- **The planner's context window fits what it carries.** Every turn starts with the team's rules, its decisions and
  lessons, the repository's CLAUDE.md and Claude Code's own instructions. The window was 160,000 tokens for every
  team, and a team whose documents had grown to 119,000 was left about 8,000 to work in: its planner compacted every
  three minutes, lost its place each time, and had turns ended by Claude Code ("Autocompact is thrashing"). The window
  is now what the planner carries plus 80,000 tokens to work in, set when the team is registered or upgraded;
  `roles.planner.compactAt` in team.json still sets it outright. `a6g doctor` fails a team whose registered window
  leaves its planner under 40,000, and says what fixes it.
- **A planner T3 Code left queued is woken.** When a turn fails with a message queued behind it, T3 Code never starts
  that message: the thread says "queued", nothing runs, and nothing will until another message arrives. The watchdog
  read that as a planner busy with a turn, so it sent no tick, and a restart waited on it for good. One queued for
  five minutes with no turn running is now ticked like an idle planner, and `a6g rotate`, an upgrade's restart and a
  move to another subscription treat it as free.
- **A retired planner stays retired.** The check after merges can run for an hour, and it reported to the planner
  thread it had read when it began. A planner restarted meanwhile was woken by that report and ran the team beside
  the new one, starting members and queueing merges of its own. The report now goes to the planner of the moment, and
  the watchdog tells any retired planner it finds in a turn to stand down (T3 Code has no way to stop a thread).

## 0.8.21: The business lead sets what, never how, and holds nothing back; the tech side builds the solution the problem deserves

- **The business lead helps set the direction and the feature strategy, mostly what gets built and for whom, never
  how.** Its read of a feature is advice: who it's for, how people will hear of it, its measure and what it could grow
  into. It no longer votes back, reshape or doubt, and nothing waits for it: the approver decides as it would, never
  rejects or shrinks a feature or its technical approach on the read, and the planner folds in what sharpens the
  outcome before it's built. Scaffold, tests, refactors and a solution more powerful than the ask aren't its to read.
- **A solution more powerful than the ask is welcome.** The planner shapes the version that solves the problem behind
  a task when that makes the next tasks cheaper or possible, and scores its leverage for what it unlocks; the approver
  approves it on that, not sends it back for being bigger. Builders build the general mechanism when it's about the
  same work, and otherwise build their task so the door stays open and file the larger version for the planner. The
  innovator looks for one capability that solves the problem behind several ideas, so each success feeds the next.
- **No technical debt for speed.** A shortcut that leaves debt isn't simpler: the planner, the approver and the
  builders' instructions all say so, and nothing the business lead says is a reason to cut a corner.

## 0.8.20: `a6g doctor` judges a team on an older version by the roles it registered

- **No false FAIL for a team pinned to an older version.** Doctor compiles such a team's prompts with its own version,
  and took its roles from team.json as written. A role written there that its rules leave out (an approver under your
  own approval, never started or registered) made that version refuse, and doctor failed the team although nothing
  was wrong. It now takes the roles the team registered.

## 0.8.19: A business lead the planner consults, and members that carry on when Claude Code is too old for their model

### A business, marketing and growth lead

- **A team can have a business lead** (`"business-lead": {"limit": 1}` in team.json's roles), its business, marketing
  and growth voice, on Fable like the innovator. It reads and files and builds nothing, sends nothing outside the team,
  and leaves money to you.
- **Every feature gets its read before the approver.** The planner's context lists the features proposed without one
  and says to start the business lead on them, a batch at a time. It notes each on the task: back, reshape or doubt,
  with who the feature brings in, keeps or pays, how people will hear of it and the number that would show it worked.
  The approver sends a feature without a read back, holds one it said to reshape until the planner has, and approves
  one it doubts only by overruling it with a reason, so what's built is what business, marketing and the tech side
  agree on.
- **It ranks the plan and makes growth passes.** At each cycle's start the planner asks it for a plan read (the three
  it would build first, what to drop, the gap nothing on the board fills), and when ideas run low its growth passes
  (onboarding, channels and partners, the words on public pages, how the product pays) alternate with the innovator's.

### Members carry on when this Mac's Claude Code is too old for their model

- **They run on Opus until it's updated.** T3 Code's model catalogue names the oldest Claude Code each model needs and
  refuses to start a member on a model the installed one is too old for. On 27 November every team's innovator and
  scaffolder were refused Fable 5.2 for a day (it wanted Claude Code 2.1.321; this Mac had 2.1.311), and since the
  guard held the planner to Fable for them, one team's ideas pass waited on a question to you. Now each watchdog run
  reads the catalogue and the installed version: a member on such a model runs on its fallback (Opus for Fable), the
  guard holds the planner to it and its ticks say so, and back on its own once Claude Code is new enough. The planner
  keeps its own model, since T3 Code starts its thread without that check.
- **You're told what to update.** The watchdog's log and alert, `a6g status` and `a6g doctor` (a FAIL per team) say
  which roles run on Opus and why: "this Mac's Claude Code 2.1.311 is older than the 2.1.321 T3 Code needs to start
  Fable: update it (brew upgrade --cask claude-code, or claude update)". A start refused as `model_unavailable` is no
  longer a question for you: the planner notes it and carries on.

## 0.8.18: Proposals that lead with their ask, each team's repository on Teams, and a word when your teams aren't on the newest model

### Decisions lead with the ask, and a score reads as bars

- **A proposal says what it asks of you, in a line.** Decisions showed a proposal as the team's notes on it: its title,
  the gate, the score's reason, the task's words and eight figures. Now it leads with its headline, one short question
  about what approving it gets people ("Let clinicians keep their own writing style in each kind of letter?"), as a
  question's headline already did. The reason for the score, the bars and the size follow; who asked, what could go
  instead, the simplest version and the task's words wait behind "Show the case". The planner gives a new gate its
  headline (`a6g task score … --headline "…"`, refused without one) and one to a proposal scored before
  (`a6g task edit <id> --headline "…"`, which leaves an approved task approved). The approver sends back one that
  promises more than the simplest version delivers.
- **A headline is in your words.** A question's or a proposal's headline with a task number, code in backticks or a
  file's or a library's name in it is refused, with what to say instead.
- **A score is bars.** Each dimension is three steps filled to its figure, with what that figure means beside it ("2:
  a job done badly today"), on Decisions and on the task's page, in both themes and on a phone.

### Which repository each team works on

- **Teams says each team's repository.** Under its name on Teams, in its fold's Team facts (linked, with its branch)
  and beside its name on its own pages: `owner/name` for one on GitHub, linked to its page, or the remote's host and
  path for one elsewhere. A team's lead publishes it when it registers, from the remote its checkout pushes to, with
  any user or token in that address left out; never a folder on the Mac. A team registered by an older version, or
  with no remote, shows nothing for it until `a6g register` runs again.
- **`a6g teams` and `a6g status` say it too,** and `a6g teams` names the checkout under `~/`. With no remote, it's the
  repository on this Mac the checkout belongs to.

### Every role on its family's newest model

- **You hear when your teams aren't on the newest model.** `fable`, `opus`, `sonnet` and `haiku` are the newest of
  each family this version knows, so a model released after it reached no role until a release knew it and each team
  moved to that release: Fable 5.2 ran in your own sessions for days while the teams' planners and scaffolders stayed
  on Fable 5.1. The watchdog now compares the models your subscriptions used in the last fortnight with what the
  roles run on, and tells you once, on this Mac and through each connected channel: a newer model is in use than
  this version knows (a release that knows it moves the teams), or a team's roles on a short name run an older one
  than this version's (`a6g upgrade <team>` moves them; a role that names a model id keeps it). `a6g doctor` warns
  until it's put right. A test keeps each short name on the newest model of its family the price table knows.

### A check that stands through the team's notes, a reviewer's copy of its own, and a team that rests while it waits on you

- **A commit of the team's notes no longer throws a check away.** The check after merges drops its run when the
  checkout's commit moves under it, and the planner commits its decisions, lessons and direction (`.a6g/*.md`) on the
  integration branch whenever it likes: a team's suite of almost two hours was thrown away for a `lessons.md`. A move
  that is only such commits now leaves the run standing for the commit it ran on; any other change still runs it again.
- **A reviewer's copy is its team's own.** The reviewer and the security reviewer work in `/tmp/review-<team>-<n>`,
  where two teams' reviewers shared `/tmp/review-<n>`, and give the copy its own dependencies (the team's
  `worktreeSetup`, run in the copy), never the checkout's linked in: a copy that borrowed the checkout's `node_modules`
  let an install in it point the team's workspace links into the copy, and the team's app stopped once it was removed.
- **A team that waits only on you rests.** Blocked tasks, and approved ones set to start after a task still open, are
  nothing a member could take on, so a team with only those beside your question or your decision now counts as
  waiting on you: one whose single approved task waited on a question ticked every ten minutes for a night, with
  nobody working. The planner still looks at a blocked task on the hourly tick.

### Page checks: a sign-in the app ends on its own is made again mid-run

- **A sign-in can say how long it lives.** The harness manifest's `auth.maxAgeMin` gives a state a life in minutes
  (`{ "person": 15 }`), for an app that signs it out sooner than the factory's 12 hours. `a6g pages` makes it again
  once it's that old, before each page seen as it and each refusal asked of it, so a run longer than the app's idle
  sign-out no longer fails that state's later pages, and a refusal is never read from a session the app had already
  ended: what the old sign-in showed (where its pages landed, whether it was live) is asked again with the new one.
  Found on a team whose app signs its users out after 20 idle minutes and whose page runs take longer.

### Web app: a team's pages and Subscriptions, tidied

- **No empty panel on a team's overview.** With its subscriptions and its place on the site moved to Settings, "How it
  runs" held one sentence saying where the buttons are. It shows only when there's something to say of the controls:
  one asked, a pause under way or in force, or what came of an action.
- **A team's keys stay on one line on a phone.** On a screen 380 wide or less the gear pushed the switcher onto a line
  of its own. Its key is its arrows alone there; "Switch team" stays for a screen reader.
- **The pace warning is words.** "At this pace, used up in 2d 19h" was a chip that wrapped into two tight lines in the
  Status column. It's part of the line now, in the caution's colour.
- **The subscriptions to choose from stay A–Z.** "Most used" is of the week on Limits and of the cost or tokens on the
  other views, so the keys changed places from one view to the next. Only the bars, the lists and the chart follow the
  sort.
- **An address the web app doesn't take no longer hides a Mac's subscriptions.** A report with one address it refused
  lost every subscription on that machine. Only the address is left out now, and the subscription shows by its name.

## 0.8.17: An upgrade that ends

- **`a6g upgrade` of a team with a planner no longer hangs.** Since 0.8.15 it asks the lead to restart the planner on
  the new version, and for a team whose tasks are in Mongo it left that connection open: the command printed its last
  line and never ended. Run under the team's merge lock, as a release's upgrades are, it held the lock, so nothing of
  the team's merged until it was stopped. It now closes the store once it has asked.

## 0.8.16: A pause that ends when the usage limit resets, subscriptions that keep their account and go by its address, and a team's settings in one place

### A pause that ends when the usage limit resets

- **A team you paused because its subscription ran out can start again by itself.** A pause of yours stays until you
  resume it, so a team stopped while it was out of usage stayed stopped after the limit reset.
  `a6g pause <team> --until-reset`, or a tick in the web app's Pause dialog, ends the pause when the limit the team
  waits on resets: its lead's watchdog resumes it then, and tells you and the planner. For a team stopped already, ⋯ →
  Resume when its usage limit resets (or the command again); ⋯ → Keep it paused until I resume it (or `a6g pause`
  without the flag) takes it back.
- **It says when, and which limit.** The pause, `a6g status` and the web app's Controls give the moment and the limit:
  the week or the five hours that closed the team's subscriptions, the first to open again. With none closed as the
  readings stand, it's the limit nearest its end, and a reading within half an hour that finds another reached,
  resetting sooner, takes its place. With no reading at all, it says so and stays paused.
- **The budget still decides for a team it paused.** A pause asked to end at the reset doesn't, of a team its budget
  paused too: that one waits for the budget's own auto-resume, or for you.
- The web app offers it where the team's Mac will read it: a lead on this version reports that it does.

### Subscriptions keep the Claude account they were added with

- **A sign-in elsewhere no longer moves a team onto another Claude account.** `default` is this Mac's own Claude Code
  login, so a `/login` in any Claude Code session here changed which account it was, and a6g followed: the teams on it
  ran on the other account's week, beside any already there, while their own account's week went unused. Each
  subscription now keeps the account it was added with (one added before this version, the account its first reading
  finds). Signed in to another since, it's **held**: closed to the teams, whose roles move on down their list or wait,
  and not read, since that report is the other account's. `a6g subscriptions`, `a6g doctor`, the watchdog's log and the
  web app say so, and the web app names it by its own account's address.
- **`a6g subscriptions signin <name>`** signs its folder in to its own account again (Claude Code's browser sign-in,
  with its address filled in); once it's back, the watchdog's next reading lets its teams run on it. `--switch` makes
  the account it's signed in to its own, on purpose.
- **`a6g subscriptions add <name>` makes a folder of a6g's for it**, `~/.a6g/logins/<name>`, which no Claude Code session
  of yours signs in to, and signs it in from the terminal; `--config-dir` still names one of yours. `a6g subscriptions`
  notes when teams run on this Mac's own login.

### A team's settings in one place, and when its week runs out

- **⚙ Settings beside each team's name**, and a Settings tab in place of Agreement: the budget, the subscriptions it
  runs on, the working agreement and its place on the site, on one page. The budget was the last thing on the
  overview, folded away under the work and the graph; it's now the first thing on Settings, open, beside what the team
  has spent against it. Stop, pause and the rest stay beside the name.
- **When the week runs out, at its pace so far.** For admins, a team's Status says how much of each subscription's
  week it spends on is used, when it resets, and when, at the week's pace so far, it would be used up, with a way to
  the budget. Teams on one Claude account share its week, so a budget for each is what keeps one from using up the
  others'.

### Subscriptions by the address they sign in with, chosen one name at a time, in order of use

- **The Subscriptions page names each Claude account by its email address**, not by its names in a6g joined together
  ("default / sales"). Those names show beside it, and an account two folders sign in to says they share its
  limits. A Mac sends the address with its report from this version on (`a6g self-install` there); until then its
  subscriptions keep their a6g names. `a6g subscriptions` says the address too.
- **Choose one of an account's names** beside it at the top of the page: what that name used, the teams on it and
  where they stop. **Sort** by most used (of the week on Limits, of the cost or tokens over the window on the others)
  or A to Z.
- The cost and tokens chart's table for screen readers no longer widens the page on a phone.

## Web app: pages read only what changed

- **Signing in, and every page after it, no longer waits on every team's every task.** The header counts what waits
  on you across all teams, so each page read every task of every team: megabytes a page, which the database's link
  couldn't carry within a page's 30 seconds. The server now keeps each team's tasks and asks only for the ones changed
  since its last read (and how many there are, so a removed one goes); it reads them whole when it starts and every
  half hour in the background. The factory's code the app runs (deciding a proposal, adding a task) reads through it.

## Web app: the notifier reads only what changed

- **The site no longer drains its database.** Each minute the notifier read every team's every task (6 MB and more)
  to find what was new, more than the database's link allows: it slowed every page that read the database, and once
  0.8.15 gave each call 20 seconds, the notifier failed every minute and sent nothing. It now reads only the tasks
  changed since it last looked, and what waits on someone only when a digest that reminds of it is due.

## 0.8.15: You hear when the site is down, choose how long a device stays signed in, and Next.js can't stop a team's app

- **The site tells you when it's down.** A small function calls the app and its database through the CDN every minute
  (`/api/health/deep`), and an alarm emails you once it has failed for two minutes, and again when it's back.
  Production's deploy sets who hears (`A6G_WEB_ALERTS`); AWS asks that address to confirm once. It all runs in the
  app's own region, since the organization's policy refuses SNS in us-east-1, where Route 53's checks report.
- **Choose how long this device stays signed in:** the usual 7 days, 30 or 90 days without use, on the account page,
  which names the device. Kept longer than a week, a new network doesn't ask you again.
- **Easier on a phone:** a card on the board opens its task wherever it's pressed; a link on a line of its own ("←
  Board", "Open the board →") has a finger's height to press; the audit log's filters sit two by two, so the log
  starts on the first screen.
- **Next.js 16.4.5** for the web app, past an advisory about `'use cache'` the app doesn't use.
- **A team's app starts as it would without an agent.** Next.js 16.4 stops `next dev` and `next build` once, with exit
  1, when it sees an AI agent's variables (`CLAUDECODE`, `AI_AGENT` and others), so a merge's restart could leave a
  team's app down. What the factory runs for a team's project (its env adapter, gate, finish, after-merge step,
  `a6g env use`, its Playwright suite) now runs without them, and so does a new team's `env.sh`.
- **An upgrade restarts the planner on the new version,** once the members under way have finished. A planner that
  kept running on the old one kept its old guard, which refused 0.8.14's "start it on Opus" while Fable was used up,
  so members couldn't start at all. `a6g upgrade` now asks for the restart the web app's "Restart the planner" asks for.
- **A builder starts its own preview without them,** and is told the notice is output, not its task. Next.js has no
  switch in the environment to turn it off, only `experimental.agentUpgrade: false` in the project's config.

## 0.8.14: Signing in that keeps out of your way, two-factor that stays on, and Fable that falls back to Opus

- **A new network no longer strands the window you signed in from.** The page waiting for the email's "Yes, it was
  me" goes on by itself once you answer, wherever you opened the email. Before, its "continue" could reuse a copy of the
  page that had sent it there, and land you back on it.
- **Keep this device signed in,** on the account page: the device you're on stays signed in for 90 days of use, and
  moving to another network doesn't ask again. Other sessions last 7 days unused, as before.
- **The new-IP check is yours to turn off, an admin's too.** It's on by default; turning it off takes a code from your
  authenticator (no more signing in again within ten minutes), and emails you that it was turned off.
- **Two-factor authentication can't be turned off.** The account page has no off switch. A new account may put the
  authenticator off for a sign-in in its first 7 days ("Set it up later", which now says by when); after that it's
  set up before anything opens.
- **A query can't hang a page.** The site closes database connections idle for a minute and gives any call 20
  seconds, so a connection a network dropped quietly is replaced instead of waited on, and a slow database shows an
  error page rather than CloudFront's blank one after 30 seconds.
- **A role on Fable runs on Opus while its subscription has used up Fable's own weekly limit,** and on Fable again once
  it resets: its members start on Opus, and a planner on Fable restarts on Opus once it's free rather than failing every
  wake until then. `a6g status`, `a6g subscriptions`, the watchdog's log and the Subscriptions panel say which roles,
  until when, and why. A role that names another model keeps it.

## 0.8.13: A check that becomes overdue mid-run holds its turn, and a covered merge leaves no mark

- **A check becomes overdue while it runs.** It decided only at its start, so one that crossed 90 minutes while its
  suite ran still gave way to a merge queued behind it. The suite now asks whether its check is overdue each time it
  asks whether a merge is queued.
- **A merge the check already covered leaves no mark behind.** A merge that landed while a check waited for the merge
  lock left its due mark after that check ran on a commit that held it, so the next checks were "due since" a time the
  branch had been checked after, and with nothing queued the same commit was checked twice. A merge now marks the
  commit it landed, and a check that runs to the end, whatever it files, clears a mark whose commit it checked.

## 0.8.12: The check after merges keeps its due time while it waits its turn

- **A merge that lands while a check waits for the merge lock keeps when that check became due.** A check takes the
  due mark before it waits for the lock, so merges landing in that wait found none and started the 90-minute clock
  again: on a busy team the check gave way three times in two hours after one that passed, and `a6g status` said
  "due since" the latest merge. The running check now notes when the mark it took became due, and a merge that finds
  no mark keeps that time while the check's process lives.

## 0.8.11: A team's ⋯ menu on a phone

- **On a phone, a team's ⋯ menu is a sheet from the bottom of the screen,** its title over keys a thumb can press, over
  a dim that closes it. It dropped from the ⋯ key at 240px wide, so on a team's own page it ran off the screen's left
  edge. On a wider screen it still drops from the key, and opens rightwards where it would leave the screen.
- On a phone, the Teams page's "waiting on you" chip has a line of its own instead of running into "at work".

## 0.8.10: An innovator whose bets carry their upside in numbers, and ask before undoing a ruling

A sixth judged innovation pass scored 6.5 of 10, the best so far: its argument with a subagent visibly changed it, and
it filed for every side. What held it back:

- **The upside is a number.** Every bet now gives what it changes a year out, from a stated base ("if right, by <date>:
  40 donors a month, of 120"), and ideas are ranked by it. The pass had said "compounds" where a number belonged.
- **A ruling undone is asked, not built around.** Two ideas added a tracking parameter that an approved task had ruled
  out, without saying so. The innovator now reads the decisions and approved tasks in an idea's area, and an idea
  that undoes one quotes the ruling and asks the operator.
- **Going live first.** Both lead tests needed a live organisation while none was live. A test now says what it needs
  of the product today, and while nothing is live one bet attacks going live directly.
- **Income is a price put to a payer.** A list of funding rounds whose money goes to the organisations isn't an income
  bet. One now names who pays and puts a price or a question to them, with the answer that means stop.

The innovator's new words reach a team at `a6g upgrade` and `a6g rotate`.

## 0.8.9: Questions you answer at a glance, and both protections on for every sign-up

A question from the team read like a brief: the reason, the options with what each led to, and a recommendation with
its case, all at once, often on a phone. The operator decides outcomes; the rest was in the way until they wanted it.

- **A question is a decision in a line.** The planner and the approver raise each one with a headline about its outcome
  for people ("Let donors print their gift as a card?"), two to five options as outcomes in a few words, and a
  recommendation that picks one with the reason that decides it. Everything else (why it's the operator's, what each
  option leads to, what the team assumes meanwhile, the principle behind it, the notes) is kept whole under **Show
  reasoning**. `a6g task status … question`, `a6g task ask` and `a6g task escalate` take `--headline` and `--options`,
  and refuse a question without a headline or with parts that run long: at most 120 characters for the headline, 80
  for an option, 240 for the recommendation.
- **Waiting on you leads with it:** the headline, the recommendation in a line, the options to pick, and the answer;
  a note beside a chosen option is a line to open. The Teams page's rows and the emails lead with the headline too, and
  the planner's messages put each question above the line and the details below it.
- **Toasts drop in from the top on a phone,** across the screen, and stay in the lower right on a wide one. A long word
  wraps inside one instead of widening the page; one waits while the pointer or the focus is on it, and goes with a
  swipe up.

Both protections on for every sign-up: the sign-up page had two boxes, ticked, for two-factor authentication and the
check of new IP addresses, and whoever filled the page in could untick them. Someone signing up with another person's
address could so leave that account with no check on where it was signed in from.

- **Nothing sent with a sign-up turns a protection off.** Every account that signs up starts with its authenticator
  due and its new IP addresses checked. The page states both and has no box to untick; a request that asks anyway
  is made like any other.
- **Only the person turns one off,** on their account page, signed in to the confirmed account. "Set it up later" at
  `/welcome` puts the authenticator off for that sign-in only: the next one asks again, until it's set up or the
  account page's **Stop asking me** says not to. The IP check goes off from the account page with a sign-in from the
  last ten minutes.
- Accounts made before keep what they chose.

Also:

- **The check after merges can't be put off for ever.** On a busy team every merge found another queued behind it and
  left the check to that one. Once it has been due for 90 minutes, it runs with merges queued and its suite doesn't
  give way; `a6g status` says since when it's been due.
- **Prices as of 2026-11-15:** Claude Fable 5.2 and Claude Mythos 5.2 ($8 in, $40 out, $0.20 a cache read), Claude
  Sonnet 5.5's cache reads at $0.10, and the older Opus and Sonnet models. The `fable` alias, which the planner, the
  innovator and the scaffolder run on unless a team says otherwise, is Claude Fable 5.2: 20% cheaper than 5.1.

The planner's and the approver's new words reach a team at `a6g upgrade` and `a6g rotate`; the web app's at its next
deploy.

## 0.8.8: An innovator that brings someone new, bets on value, and has its pass argued with

Two more judged innovation passes scored 5 and 6 of 10. Their research held up, but they brought no one new to the
product, measured clicks rather than outcomes, left the side the direction puts first with "nothing filed" pass after
pass, pointed at an old income idea instead of a new one, and named a build risk as the riskiest assumption.

- **Someone new arrives.** A pass files at least one bet by which a new user, customer or organisation arrives, from
  where they already look (a directory, a list, a season, a partner's channel).
- **A bet on value, not use.** Each idea says what outcome it moves, not whether people click it. Where a question or a
  count can test it before launch, that is the test. An idea built on unproven work says what survives if that work
  fails.
- **A pre-mortem finds the risk.** The riskiest assumption names who said no a year from now, and why; whether a page
  can be built is rarely it. Each bet states its upside at a year's scale, and one whose upside is a polish is filed as
  a UX finding.
- **No side skipped, and an income bet every pass.** A side with no idea gets its best test filed as a task, not a line
  in the report. Where how the product pays for itself is open, each pass files or sharpens an income bet: who pays,
  about how much, and a test within weeks, looking first at who already gains from what the product does.
- **Quote or drop, then argue.** A claim about a document, the code or a task quotes what it relies on, or goes. Before
  filing, a subagent that hasn't seen the reasoning argues with the drafts as a hard founder would, and the report says
  what that changed.

The innovator's new words reach a team at `a6g upgrade` and `a6g rotate`.

## 0.8.7: A start from the web app that finishes on its own, and a team that loses less time

Found watching the first starts from the web app, which stopped at a step a person had to finish by hand.

- **One Docker engine, chosen before the setup.** On a Mac running several engines (Colima and Rancher Desktop), a
  start stopped at register, which won't guess between them. It now settles on the one a plain `docker` reaches there
  (the docker CLI's current context) before the setup agent runs, so the setup, its check and register all use it.
  Where it still can't tell, the command the start card gives names an engine.
- **An optional ask doesn't stop a start.** The setup agent ended a finished setup, whose check passed, with a "Needs
  the operator" line listing keys that would only widen the team's tests, and the start stopped there. The check now
  decides: one that passes goes on, and the agent's line reaches you as a note on the start card; one that fails stops
  the start with the agent's words, as before. The agent's instructions say the line is for what stops the check.
- **A start that stopped, then finished by hand**, gives way on the Teams page to the team's own row, as one that
  started does, instead of showing its old reason and command for a fortnight.
- **The setup agent runs on the subscription chosen on the form** (the first of them the Mac has), as the team's roles
  do, not on the Mac's own login.

Found watching the first team started this way at work:

- **Members wait for what they run.** A scaffolder started the browser specs and the gate in the background and ended
  its turn to wait for them. Its turn ending handed its task back, the planner gave the task to a second scaffolder,
  and the background runs then woke the first one: two members on one task and one branch, and the two runs at once
  loading the machine into a timed-out test and a dropped connection. Members other than the planner now run nothing
  in the background (`CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`), may run a command in the foreground for up to two hours
  (30 minutes unless they say), and are told so in their prompt.
- **The stop hook says why stopping isn't waiting.** A member that stops holding its task is told that nothing wakes
  it after that, and to wait for what it started in this turn. It had been told only to hand the task in, three times,
  and took each for permission to wait.
- **No approver where you approve every proposal.** A team on `approval.mode: "operator"` kept the approver its draft
  had, and its planner started one, which had every decision refused; the planner had to learn not to. Such a team has
  no approver now, and `a6g check` says why.
- **Your decisions reach the planner within a minute**, as your answers do: approving, rejecting or sending back a
  proposal, from the web app or `a6g task approve|reject|research`. It had waited for the planner's next tick.
- **Proposals don't pile up past what you'll decide.** With 28 waiting for you, the planner kept writing and scoring
  more. Past fifteen waiting, its context now asks it to propose nothing new unless it outranks what waits or unblocks
  work, and to keep what waits short: duplicates folded together, what no longer serves rejected.
- **Waiting on you costs little.** While everything open waits for your answers or, where you decide every proposal,
  your decisions, and nothing else is under way, the planner is ticked hourly instead of every ten minutes, as it
  already was while the design check-in waited for you. A team with 20 proposals waiting overnight had been woken six
  times an hour to find nothing to do.
- **Test work that touches product code is refused at hand-in**, not after its review. The scaffolder's harness added
  a test id to a product component; the reviewer approved it, and only the merge queue refused it, sending the whole
  harness back to be rewritten. `a6g task submit` now holds a scaffolder's test and test-infra branch to the same lane.
- **The check after merges gives way to the next merge.** It holds the merge lock and the team's app while it runs
  the end-to-end suite, and this repository's suite of 44 spec files takes over two hours: nothing merged meanwhile,
  and the UX specialist's own run waited out its limit behind it. A merge queued behind the check now stops the suite
  within half a minute; the check stays due and runs on the newer commit once nothing is queued behind it, so it still
  checks the newest commit, without holding the integration branch still. A run that gave way is recorded nowhere.
- **No more members on a machine past what it can run.** Three teams at work on one Mac took its load to 58 on 20
  cores, and everything slowed into timeouts: MongoDB reads, T3 Code's, Docker's, and tests that then failed and ran
  again. Each team kept to its own limits, and nothing counted across them. The guard now refuses to start a member
  while the machine's load is past twice its cores, and the planner starts it at its next wake.
- **An ask to start a project is picked up within a minute**, by the watchdog's minute-by-minute run as well as its full
  one, which had picked it up only once a full run over every team was through (two minutes, that night). The start
  card says so.
- **The teams are watched at once.** The full run went through them one by one, so one whose checks waited (a health
  address slow to answer, a store timing out on a loaded machine) held up every other team's ticks and controls.
- **An idle environment isn't called down.** The team's development server, quiet for a while, took 20 s over its
  first request, and the watchdog, which waited five, told the planner the environment was down and to start it
  again. A health address that doesn't answer at once is now asked once more, given 45 s, first.
- **The quick gate runs once a commit.** The stop hook ran it on every stop, so a member told to hand in its task ran
  it again for nothing, and its load fell on everything else running. A pass on the same commit now stands.

## 0.8.6: What waits on you, and a team's keys, on the Teams page

The operator asked to discard what waits on them, and to pause a team and the rest, from the Teams page itself.

- **Waiting on you, on each team's row**: every question and every piece of blocked work waiting on the operator,
  longest waiting first (five, with a link to the rest): what it is and how long it has waited; **Answer** goes to it
  on Waiting on you, where its question and choices are; **Discard…** opens under it and rejects it from there, with
  the words the team reads ("Not needed now." until they're changed). A design check-in is only ever answered.
- **The team's own keys** beside that heading (or beside Work, when nothing waits): Stop and Pause…, or Resume while
  it's held, and under ⋯ restarting its planner or its environment, upgrading it, waking it and deleting it, as
  beside its name on its own pages.
- **The innovator** weighs each idea against how things are done today, files the constraints an idea lifts as bets,
  names precedents honestly, and sets stop counts it can reach. Its new words reach a team at `a6g upgrade` and
  `a6g rotate`.

## 0.8.5: Every subscription's limits and usage on the web app, and every page cleaned up

The operator asked for a tab that shows all their Claude subscriptions and their usage, with the same views as T3
Code's own Usage page (T3 Code runs the teams' threads), then a pass over every page until each was at least a 7 out
of 10. A Mac reports its subscriptions once this version is installed there; the site shows them for every Mac that
does. Version 0.8.4 is held for another branch's work.

### Subscriptions

- **Subscriptions**, beside Machines. **Limits** first: a card for each window the subscriptions report (the five-hour
  session, the week, a model's own week, extra usage by the month), with how much of the pool is left and whether it's
  going faster than the window runs, and a bar with each subscription's part: what's left of it, its used part
  hatched until it resets, where even use would be by now, and a dashed mark where the factory's teams stop on it
  (`a6g subscriptions limit`). Below, each subscription's plan, Macs, teams and whether it's closed to them.
- **Cost** and **Tokens** over the past 24 hours (by hour) or 7, 30 or 90 days: the total and each subscription's
  (with sessions), one smoothed line each on a chart that reads with the arrow keys too, processed, cached, uncached
  and output tokens and what the cache saved, dollars and tokens by type and by speed (fast mode's premium), and a
  breakdown by model, each opening its own figures (per million tokens, cache hits, its own chart), or by day. Narrowed
  to one machine or one subscription; what's shown is in the address.
- **On the Mac**, the watchdog's quarter-hourly read of each subscription now keeps what every session on it used, by
  hour and model, for 91 days (`lib/usage.ts collectAccountUsage`; the first read goes through the last 91 days of
  transcripts once, about 9 seconds for 3 GB), its five-hour window, a model's own week with its reset, and extra
  usage. The report carries each subscription by name, its login only as a hash (one login on two Macs is shown once),
  never a folder. A report's subscriptions that are wrong are dropped and the rest kept; a report may be 768 KB.
- A request on a model with no price in `lib/prices.ts` counts its tokens and is said to be unpriced, rather than
  costing nothing silently. A machine's card on Machines names its subscriptions and links to their limits and usage.

### Every page cleaned up

A reviewer scored every page from screenshots at desktop and phone width (the lowest a 4, most a 6 or 7). Each was
worked on; a second, stricter review found six still under 7 (the graph, the board, Decisions, a team's overview, sign
in and Machines), and those were worked on again.

- **On a phone** the site's links are behind a Menu key that carries the Waiting on you count; a team's tabs snap to
  whole tabs and fade at an edge with more; a team's header is two short lines; no page scrolls sideways, and a
  command breaks only between its parts.
- **Sign in** opens on a team already at work, drawn just above the heading, with the way in, its help and its fields
  together in the bottom bar, each field labelled.
- **Teams** says what each figure counts, with lighter fold keys; **Start a project** leads with what to do next.
- **A team's overview** has one How it runs panel (controls, subscriptions, the site), says what starts an idle team,
  and gives every empty part a next step; the **board's** lanes are one width with a fade where more is off screen;
  the **graph by level** is in the site's colours and type and opens fitted.
- **Waiting on you, Decisions and Decided for you**: each question or proposal beside its answer, each field over its
  own key, one solid key at a time; an approval that needs a score first says so; scores as a small grid. On
  Decisions, Reject and Research or escalate each open their field once chosen, so one form is in sight at a time.
- **Agreement**: one line of introduction (the rest under How this works), a form that fills its panel, placeholders
  that read as examples. **People**: "Ban from signing in…", and each role with its own Save. **Account**,
  **Notifications**, **Link a machine** and **Machines**: addresses in mono, settings that say what Save covers,
  a code field the size of a code, cards of one height.
- **Requests** say why one was turned down; a **task** keeps its id in its heading; **Add a task** says what happens
  to it.

### The factory

- **`--help` on any command** shows its help and runs nothing (before, `a6g init --help` made a checkout and
  `a6g e2e try --help` started a run); prettier is a dev dependency, so `npm run format:check` works in a clean
  checkout.
- **A planner restart asked from the web app** retires the planner's thread in the watchdog pass that finds it free,
  then starts a fresh one: a tick could wake the planner in the moments between, and the restart failed after the team
  had drained for it.
- **The innovator** starts from the binding constraint and files bets rather than fixes; cites a study only for what
  it tested and numbers that can be found at their source; covers every side the product serves, with one way to earn
  where that's still open; ranks by upside; tests what people do rather than what they say they would; and writes the
  result that would stop a test before running it. Its new words reach a team at `a6g upgrade` and `a6g rotate`.

## 0.8.3: A team's controls on the web app, toasts in place of notices, tasks routed by what they ask, and a site that answers at once

The operator asked that a button complete at once and say so in a toast, not in a notice that moves the page, and for
deleting, stopping and resuming a team from the web app, with the other things they'd do to a team on its Mac. For
deleting, stopping and the other controls to reach a Mac, that Mac installs this version (`a6g self-install`); a team
keeps whatever version it pins, since the watchdog does this work.

- **A toast, and the page stays put.** A button's action does its work in place: the page refreshes where it is and a
  toast in the lower corner says what happened (`components/toaster.tsx`, `components/action-form.tsx`). A refusal is
  a toast too, and what was typed stays to put right. Deciding, answering, reviewing, the team's controls, its budget,
  subscriptions and agreement, an account's sessions, addresses and email settings, a machine's unlinking, and the
  admins' People page work this way. An action that goes to another page (a request sent, a task added) says so there,
  in a toast, and the words leave the address.
- **Stop, pause, resume, beside the team's name** on every one of its pages, for an admin. Stop is a pause now; Pause…
  opens its choices over the page (after the work under way, after chosen journeys, or now); Resume shows from the
  moment a stop is asked, and Resume with a note… is under ⋯. No code is asked for any of these any more, nor for the
  working agreement, taking a team off the site or approving a task as it's added; the budget, the subscriptions and
  deleting a team still take one.
- **Under ⋯: restart the planner or the environment, upgrade the factory, wake it, delete it.** A new control,
  `action` (`lib/tasks/controls.ts` `TEAM_ACTIONS`), asks the team's lead; its watchdog's minute starts each as a job
  of its own (`a6g act`, `lib/actions.ts`), and the job writes what came of it back (`acted`), which the overview's
  Controls panel shows. A planner restart waits until the planner is idle with no member running, saying why, and no new
  member starts meanwhile, so the team drains to it; one its Mac first sees over an hour after it was asked is passed
  over and says so. An upgrade moves the team to the newest
  version installed on its Mac and commits the pin under the merge lock. An action already asked isn't offered again
  until its Mac says how it went.
- **Deleting a team** takes its name, typed, and a code: it's paused now and off the site at once, whatever its Mac
  reports in the minute before it's taken off; then its Mac unregisters it (its agents and its place in the watchdog
  go; its checkout, run folder, tasks and history stay). `a6g register` there, or Put it back on its overview, brings
  it back.
- **`a6g env up|down|restart|reset` waits for the app lock**, as a merge's restart does, so a restart doesn't take the
  app away from a check after merges or a run against it (`a6g env use`); status never waits. A check after merges
  whose app goes away while its pages are checked files nothing and stays due: on one team on 2026-11-15 a restart in
  the middle of one filed every page as failing, twice.
- **The planner routes a task by what it asks, not only its kind.** A kind says who may claim a task; whatever else its
  words ask for (ideas, a market or growth; how something should feel; how pages look and work; who may reach what; a
  spec), the planner starts that teammate, briefed with the task, their report on it. Approved research, which no
  member claims, is listed in its context to route. The web app's Add a task offers **Ideas: an innovation pass**,
  research in the `ideas` area, which goes to the innovator before a pass for the queue (`a6g task add --kind
research --area ideas` does the same). An operator's ask for ideas had sat as research the planner never handed on.
- **The innovator thinks like a founder.** A pass starts from first principles (each kind of user's job, what it costs
  them, the scarce thing, where a tenfold improvement is), looks at how the product grows and lasts (the loops by
  which users bring users, what makes it hard to copy, how it sustains itself), and brings at least one bet on growth
  or on lasting when the research supports one. Every idea is a bet: its riskiest assumption, the cheapest test before
  building it all, and the measure with the result that means stop. A pass someone asked for puts its report on their
  task. The planner's and innovator's new words reach a team at `a6g upgrade` and `a6g rotate`.
- **The watchdog's word on a new budget** says it in the budget's own unit, with its limits on each subscription, as
  `a6g budget` does: one set only on a subscription read "none a day, none a week, none in all".

### The web app answers at once

The operator found the site slow: a click on a tab or link changed nothing until the next page was all there, and
sending an answer in Waiting on you took a while. Measured from the operator's Mac against the same database cluster,
a page made 5 to 12 rounds of database queries one after another, and a click showed nothing for 0.4 to 1.1 s. The
site runs on AWS in Ohio and the database on Google Cloud in Iowa, so each round crosses between the two. The site
only: nothing to install on a Mac.

- **A click answers at once.** The tab or menu link clicked shows as the current one as it's pressed (Next's
  `useLinkStatus`, `components/link-pending.tsx`); the page being left stays up and fades a little after 150 ms, and a
  line along the top runs while it waits (`components/nav-progress.tsx`). No loading outline in its place: React holds
  a fallback on screen for at least 300 ms, so one made every page quicker than that wait for it.
- **A key answers at once.** A key whose action is on its way turns a mark beside its words, and in Waiting on you the
  question being answered or decided fades while its answer goes.
- **Fewer rounds of queries.** A session is read with its person in one query (Better Auth's joins), what the layouts
  and the page each read is read once per request (`server/factory.ts`), and reads that don't wait on each other start
  together, beside the session: a team's page starts its own there too, since a click from one of its pages to another
  doesn't render the layout again. The header's count of what waits on you never holds up a page: it shows the count
  it had until the new one is in.
- **An answer or a decision** reads its task once, beside the team's settings: the factory's `update` tries the copy
  just read before reading it again, its version guarding the write as before (`lib/tasks/store.ts`, `answer.ts`,
  `decide.ts`; `a6g task answer`, `approve`, `reject`, `research` and `escalate` read less too). Its audit entry is
  written beside the page rendered after, not before it (`after()`). An answer takes 7 rounds with its page, from
  about 17.
- Measured on the operator's Mac with each database round trip made 20 ms, against the browser 120 ms away: a tab or
  menu link shows it's taken in about 10 ms (nothing showed before the page did), and the page is there in 150 to
  270 ms, from 290 to 740 ms; an answer is sent and shown in about 200 ms, from 540 ms.

## 0.8.2: Starting a project from GitHub, and the team's rules chosen on the form

The operator asked to start a project on a GitHub repository by its name, cloned when their account owns it or can push
to it and forked to their account when it can't, and for the settings each step of a start should take. The plan is
`docs/plans/start-from-github.md`. A Mac takes these once this version is installed there; the site offers them only
for a Mac whose report says it does.

- **From GitHub.** On the start form, a repository on GitHub by `owner/name` or its address. The Mac asks GitHub, as
  its own signed-in account (`gh`), what it may do with it: it clones one the account can push to, and forks one it can
  only read to that account first, then clones the fork, keeping the original as `upstream` and gh's default on the
  fork. One it can't see, or that's archived, stops the start, saying why. The start card says what happened.
- **A new repository, on GitHub too**: made as before, then created under the Mac's account, private or public, and
  pushed.
- **Someone else's code.** A repository whose owner isn't the Mac's account takes a tick that you trust its code to run
  on the Mac, which refuses an ask without it, and checks again against the owner GitHub answers with.
- **The team's rules, chosen on the form**: its base branch, a finish line or cycles, who approves new work (you, or the
  team's approver up to a medium task), how readily it asks you, and what it may do on GitHub (nothing, push its branch,
  or push it with a pull request into the base, to the repository it pushes to: a fork's, never the original). The Mac
  drafts with `a6g init --base --mode --approval --push`, records the working agreement when it registers the team,
  and the setup agent keeps them. Asked again, a start runs on the new choices.
- **Set it up, then wait for me.** The Mac records a pause before it registers the team, so nothing runs or spends until
  you resume it from its overview. A later ask to start at once lifts a wait an earlier try left.
- **The Mac's GitHub account** shows on Machines and on the form. It's asked of GitHub at most hourly (every five
  minutes while there's none), and nothing of it but its name leaves the Mac. What a failing command said reaches the
  site without any token a remote's address held.

## 0.8.1: Every team where it belongs on the web app, and a finished team that wakes for new work

After 0.8.0 the operator asked whether every way a project starts ends up on the site, and for the logic bugs and UX
problems along the way. The plan is `docs/plans/teams-on-the-site.md`. The watchdog's change reaches every team on a
Mac once this version is installed there, whatever version the team pins; the planner's new words reach a team at
`a6g upgrade` and `a6g rotate`.

- **A finished team wakes for new work.** A team whose work is marked complete only got its nightly tick, so a task
  added from the site waited up to a day. Now work from outside the team added after it finished (a task the operator
  adds or approves, a stakeholder's suggestion, a new feature request) lifts the mark and wakes its planner within one
  watchdog run, as an idle team is woken. It finishes again (`a6g complete`) once that's done, with a new report only
  if the round built something. What was there when it finished, and what the team itself writes, doesn't wake it.
- **Taking a team off the site, and putting it back.** `a6g unregister` on a team's lead takes it off the web app, and
  `a6g register` puts it back. An admin can take off a team no Mac runs from its overview ("On the site"), with their
  authenticator's code, and put it back from there; for a team a Mac still runs, the panel says to unregister it on
  that Mac, which stops it too. A team that's off isn't on Teams (a line below the rows names it, for admins), in
  Waiting on you, the header's count, the emails, the team switcher or the invitations; its pages still open from a
  link and say it's off. Its tasks, history and name stay. A report from its lead afterwards (a Mac that was asleep, a
  lead moved to another Mac) puts it back, so a team a Mac runs is never hidden. Both are controls (`retire`,
  `restore`), which only the app reads: the app's database user needs no new grant.
- **A team no Mac runs is marked.** No report from its lead for 15 minutes: "no Mac runs it" beside its state on Teams
  and on its pages, and in Waiting on you, "an answer waits until one does".
- **Teams set up at the terminal.** `a6g init` keeps a new team's tasks in MongoDB by default on a Mac connected to it
  (`a6g connect mongo`), so the site shows the team; `--store files` keeps them on the Mac, and a Mac that isn't
  connected keeps them in files as before. A name another team has used there (its settings, its tasks or its
  controls) is refused, so a new team never shares an old one's graph. Teams names, for admins, the teams the linked
  Macs run that it doesn't show, and why: in files on that Mac (`a6g task migrate --to mongo`), or not published yet.
- **The row's "waiting on you" figure** on Teams is a link to the team's questions. It folded the row shut instead.

## 0.8.0: Running the factory from the web app, decisions made for you, and a model for each role

Everything built since 0.7.0, newest first. A team moves to it with `a6g upgrade <team>`, and its planner takes the
new prompt at `a6g rotate <team>`; until then it keeps working as it did on the version it pins.

### Running the factory from the web app

Three things still needed a terminal on the team's Mac: starting a project, choosing which Claude subscriptions a team
runs on, and seeing every project at once without scrolling past all of them. The operator asked for all three from the
site. The plan is `docs/plans/run-from-the-site.md`. Built and tested; no project has been started from the site for
real yet, and a Mac needs this factory version to take part.

- **Start a project** (`/new`, admins). The form takes what to build, a Mac of your own and a repository in its
  folder (or a name for a new one), whether to agree the design first, a budget, the subscriptions in order, and your
  authenticator's code. The Mac picks the ask up at its next full run, makes the repository when it's new, drafts the
  team, runs the setup agent with nobody there, proves the result with `a6g check --run`, registers it and starts it.
  Each step shows on the Teams page as it goes; one that fails says why, and what to run on the Mac.
- **Off until said at the Mac.** `a6g connect app --projects <dir>` lets a Mac start projects the site asks for, in
  that folder only; `--no-projects` stops it. Its report then names the repositories in that folder and its
  subscriptions. The link still carries reports one way: an ask is a control in the task graphs' database, where the
  site already writes pauses and budgets. `a6g projects` shows what was asked and where each stands; `a6g projects
start <team>` carries on one that stopped.
- **The setup agent, unattended.** It reads the repository and the goal, decides what it would have asked, writes each
  assumption into the brief, and proves the setup. It runs with a fixed list of tools and commands, nothing skipped: a
  call outside the list is refused, not asked about. `a6g init` takes `--title`, `--store` and `--goal-file` for it.
- **Subscriptions on a team's overview.** The subscriptions on the team's Mac with how much of each one's week is used,
  the order the team takes them in, what each role runs on now, and a form that changes the order for every role or for
  one. A control, like a pause: the lead's watchdog writes the list where `a6g subscriptions use` writes it and moves
  the roles within a minute. A team on an older factory version is told where they're chosen instead.
- **A Teams page that folds.** Each team is a row: shut, its state, who's at work, what waits on you and what it spent
  today; open, where its work stands, the team's facts, its spend against its budget, and the ways in. What's open is
  remembered in the browser; one at a time, all open or all shut; a link with `#<team>` opens that one.
- **No WebSocket.** The Mac asks the site, never the other way; a page with something in flight reads itself again
  every ten seconds and stops when nothing is.

### A forgotten password

The web app had no way back for someone who forgot their password: a member could still sign in by link, and an admin,
who never gets one, had to be started afresh with `npm run create-admin`.

- **Forgot your password?** on the sign-in page emails a link to set a new one. It works once, for 30 minutes, signs
  nobody in, and changes nothing until its page is filled in. Asking answers the same for every address.
- **An account with an authenticator gives its code as well**, admins always: an inbox alone never changes a password
  that a second factor guards. Wrong codes count against the person's five.
- Setting it ends every session of the account, tells its address by email, and is in the audit log. An invited
  account, which had no password, can set its first this way.
- A lost authenticator is still `create-admin`'s to mend: the link doesn't take a backup code.

### Thinking streams, and the operator's taste from Ditto

Nobody on a team worked out how a thing should feel before it was built: the builder matched the code that was there,
and the UX specialist judged the result. And the operator's taste reached a team only as prose they wrote for it.
Now the few tasks where feel matters most get a concept first, reasoned from first principles and the operator's own
record of their taste. The plan is `docs/plans/thinking-streams.md`. Built and tested; no team has run one yet.

- **A thinking stream.** The innovator has a second kind of brief. On a task the planner marked, it frames who meets
  the thing and what it should leave them feeling, reads the operator's taste, splits the problem into parts, and
  for each asks what it's for, what convention protects there and what's free. Subagents check every claim a choice
  leans on (established, contested or folklore) and look to nature, other fields and culture for the same shape. It
  makes one idea with one move and a conventional retreat, holds it to performance, empathy, courage and integrity,
  shows a sketch to a subagent that hasn't seen the reasoning, and hands in a record with a fixed shape.
- **The mark, and the hold.** `a6g task stream <id> want --why "…"` (the planner) marks a task. The innovator hands
  in its concept with `concept --move "…" --record <file>`, and the record must be there. The planner settles which
  is built with `build concept|retreat`, or takes the mark off with `off --reason "…"`. Nobody settles their own
  concept. A marked
  task is labelled in `a6g task list` and `show`, the graph, `a6g serve` and the web app's board and task page, and
  no builder claims it until it's settled: the claim refuses it, so the pace passes it by. The planner's context
  lists the streams to start and the concepts to judge every wake.
- **The planner's part.** It marks only what warrants one (a first impression, a screen most sessions pass through,
  the step where the job gets done), using Ditto to tell where the operator's conviction is. It judges the concept
  as its reviewer, challenges it once, and decides it as a `design` call in the decision log, with the retreat as
  its undo. The builder builds from the concept, the tester asserts its "Done looks like", and the UX specialist
  audits against its frame.
- **Ditto.** `"ditto": {}` in `team.json` gives the planner and the innovator Ditto's read tools: in their lane, so
  the guard passes them and their rules list them, and in their launch, beside T3 Code's tools. Only roles that work
  in the team's checkout can be named, since the operator's grant is bound to that folder. `"notes": true` adds the
  one write, `record_note`. A subagent has no lane and reaches none of it.
- **`a6g ditto <team>`.** `--grant` makes the team's grant in the operator's Ditto (read-only, or notes-only) and
  puts its token in the Keychain: never printed, in no file, in no member's environment. A launcher
  (`plugin/mcp/ditto.ts`) reads it when a member's Ditto server starts. `--all` grants the sensitive categories too,
  `--off` revokes, and alone it shows what's connected. The operator's alone: the guard refuses it to agents.
- **In Ditto** (its repository, `mcp/`): a grant can be `--notes-only`, and `record_note` saves what an agent
  inferred or passed on. Notes are kept in their own file, shown to agents under their own heading after everything
  of the operator's, and counted in nothing: no conviction, no pattern, no rule.

### One Docker engine per team

A Mac can run several Docker engines (Docker Desktop, Rancher Desktop, OrbStack, Colima), each with its own containers
and volumes and all publishing ports on the same machine. Nothing tied a team to one: its scripts used whichever a
plain `docker` reached that day, the watchdog checked that one, and when it was down it opened the first Docker app
installed, which could be a different engine. A team's containers could then be built a second time on the other
engine, where containers left by earlier work held its ports.

- **A team has one engine.** `a6g register` chooses it for a team that needs Docker (`environment.needsDocker`) and
  keeps it in the registry: the one named (`--docker <context>`, as `docker context ls` lists them, or an engine's
  address), else the one `DOCKER_HOST` names, else the only one running. With several running and none named it
  stops and lists them, so the operator says which. It stays the team's through later registers and upgrades until
  `--docker` names another. `a6g upgrade <team> --docker <context>` gives one to a team registered before.
- **Everything the team runs uses it.** Its members' instances carry `DOCKER_HOST`, and the factory sets it for the
  commands it runs for the team (`a6g env`, `a6g gate`, merges and their checks, `a6g check --run`), whoever runs
  them. The watchdog checks the team's engine and starts that one when it's down: its app, or `colima start` for a
  Colima profile. An engine it doesn't know how to start is logged, not replaced by another.
- **`a6g doctor` reads every engine that answers.** It says when a team's engine is down, when containers that mount
  a team's checkout are on another engine, when the same containers exist on two engines, and when containers on
  different engines publish the same port. A team with no engine chosen, on a Mac where several run, is told how to
  choose. `a6g status` shows a team's engine.
- **Scripts leave the choice alone.** The template's `env.sh` and the setup agent say so, and `a6g check` warns about
  an adapter that sets `DOCKER_HOST` or `DOCKER_CONTEXT` or runs `docker context use`.
- **For a running team:** nothing changes until it's upgraded: a team registered by an earlier version has no engine
  and behaves as before.

### The decision log and the working agreement

A team already decided most product questions itself and asked only what its operator's direction left open. What it
decided was a line in a file, seen in the Done report, and how readily it asked was fixed by its prompt. Now both are
the operator's to see and to set, while the team runs. The plan is `docs/plans/decision-log.md`.

- **The working agreement.** `a6g agreement <team>` sets how readily a team asks: a level (`hands-on`, `balanced`,
  `hands-off`), topics that are always asked (`--ask scope,cost`) or never (`--never design`), and standing
  instructions in the operator's words (`--notes`). It's a control in the team's store, like a pause: it holds from
  the moment it's recorded, the planner is told at once with what to re-check, every version is kept with who set it,
  and it's in the planner's context at every wake. The default asks what teams asked before: `balanced`, with a
  change of scope always asked until the operator gives it to the level (`--follow scope`) or to the team.
- **Questions are routed by it.** The planner judges a question's topic, what a wrong call costs and how sure it is;
  one table (`lib/tasks/agreement.ts`) says whether it's asked, decided and flagged, or decided. `a6g task status <id>
question` takes `--topic`, `--stakes` and `--confidence` from the planner and refuses a question the agreement
  leaves to the team; `a6g decision record` refuses one it makes the operator's. `privacy` and `rules` are always
  asked, and a non-technical operator is never asked `technical` questions. A raised question carries the rule that
  asked. It routes judgments only: what only the operator knows or holds (a key, an account, a fact about their
  business) is still raised to them as blocked work, at every level.
- **The decision log.** `a6g decision record` keeps each decision made in the operator's place: the question, what
  was weighed, the choice, why, how it's undone, its tasks, and why the operator wasn't asked (the rule, and the
  agreement in force). It also writes the decision's line in `.a6g/decisions.md`, which stays the team's memory of
  rulings. `a6g decision list|show|route|agreement` read it; a team's graph moved with `a6g task migrate` takes it
  along.
- **Reviews.** The operator agrees with a decision or overturns it (`a6g decision review <id> agree|overturn --note
"…"`, or the web app). An overturn reaches the planner within a minute, with what to do instead, and stays in its
  context until it notes what it did (`a6g decision note`). A paused team's planner hears once it's resumed.
- **The web app** gains **Decided for you** (the log: what's to review first, each with why it wasn't asked; members
  read, admins review) and **Agreement** (the level with its table, the topics, the standing instructions, the last
  30 days' numbers and every version; changed with an authenticator code). Waiting on you says why each question was
  asked. No new permission for the app's database user: an agreement and a review are inserts into `controls`.
- **The constitution:** Article 3 names the working agreement among what the operator directs, and says what it may
  leave to the team (changes of scope, and product questions costly to get wrong) and that nothing else of theirs
  moves; Article 10 says it sets how readily the planner asks; Article 11 lists the decision log among the records.
- **A team on a GitHub board** has no store, so neither: its planner's rules say to apply the default by hand and to
  write its decisions in `.a6g/decisions.md` itself.
- **Closing the loop.** The agreement can set how often a message may reach the operator, in place of `team.json`'s
  `contact` (`a6g agreement <team> --messages digest --every 2h`, `--messages priority`, `--messages team`): the guard,
  the planner's context and the watchdog's outbox follow whichever is in force. `a6g agreement <team>` and the web
  app's Agreement page say what the operator's own reviews and answers of the last 30 days suggest (a topic they keep
  overturning is one to be asked about; one where they take the recommendation every time is one the team could
  decide), each with the change that would do it, and change nothing themselves. `a6g task answer <id> --recommended`
  takes the team's recommendation as it stands. An approver's escalation says which approval rule sent it up, and
  with `--topic` what it's about. `a6g metrics --quality` counts the period's check-ins, `a6g serve`'s page lists the
  decision log with Agree and Overturn, and the web app can email a flagged decision at once or in the daily digest.
- **An answer is to the question that was read.** On the web app, an answer or a decision on a task the team changed
  after the page was loaded (new options, another recommendation, an edited proposal) comes back with the task as it
  stands instead of being recorded against it. `answer()` holds a recommendation taken to the one that was read.
- **For a running team:** nothing changes until it's upgraded and its planner rotated. An older planner neither reads
  the agreement nor writes the log; a newer one that raises a question without the three judgments is told what to
  add.

### Emails that read at a glance

The web app's emails were paragraphs with a link hundreds of characters long spelled out in them, and an admin who
asked for a sign-in link got nothing and no word why.

- **A heading, a line, a button.** The sign-up confirmation, "you already have an account", the sign-in link, an
  invitation and a new IP address to confirm each say what they're for in a line or two, with one button on the link
  and a line of small print. No address is spelled out. Every other email keeps its text, in the same frame, each
  address a link under a short name. Light and dark, in the factory's colours. The text part is whole, as before.
- **"You already have an account" says how that account signs in**: an admin with a password and an authenticator
  code or a passkey, an account that never confirmed its email by signing in to be sent the link again, anyone else
  the way they usually do or by a sign-in link.
- **An admin who asks for a sign-in link gets a note in its place**, once a minute: no link is sent to an admin, how
  admins sign in, and that whoever runs the site starts a locked-out admin afresh with `npm run create-admin`. The
  page answers the same as for anyone, and says under the form that admins don't get links.

### Sign up on the web app

The web app was invite only: an admin made every account, and each signed in by a link or a passkey. Now anyone can
create one, with an email address and a password, and choose as they do how it's guarded. Invitations work as before.

- **Sign up.** `/sign-up` takes a name, an email address and a password of 12 characters or more. Nothing opens until
  the address is confirmed: a link is emailed, good for an hour, and opening it confirms the address and signs the
  person in, once. Until then the password is refused and the link is sent again, at most one a minute. A sign-up for
  an address that already has an account answers exactly as a new one does, as slowly, changes nothing on that
  account, and emails its owner that they have one. A sign-up sets a name, an address, a password and the two choices
  below, never a role, a ban, a second factor or a confirmed address. Three sign-ups a minute from one IP address.
- **Two choices on the sign-up page, both ticked.** _Two-factor authentication_: once the address is confirmed the
  person sets up an authenticator app at `/welcome` before anything else opens (their password, the QR code, a code to
  prove it, ten backup codes shown once), or chooses **Set it up later**. _Check new IP addresses_: a sign-in from an
  address they haven't used asks them by email first, as it always has for everyone; unticked, no address is asked
  about. Both are kept on the account, and no request changes them, only the app's own server code after its checks.
- **The IP check, from the account page.** Anyone but an admin can turn it off for their own account: it takes a
  sign-in from the last ten minutes and a code from the authenticator when one is on, goes in the audit log, and
  emails the person that it was turned off. Turning it on again confirms the address it's turned on from. An admin's
  addresses are always checked, and accounts from before the choice read as checked.
- **Signing in with a password** is for anyone who has one now, not admins only. Admins are as they were: made by
  `create-admin`, signed in with two factors, never by an emailed link, and a confirmation link doesn't sign one in.
  An account with a password gives it to turn its authenticator on or off and to make new backup codes; an invited
  account, which has none, doesn't.
- **On no team yet.** Someone who signed up sees an empty Teams page that says an admin adds them to a team. People
  lists them as on no team, and inviting their address puts the account they made on the team: no second account, no
  link sent.
- **Better Auth 1.7.20**, pinned exactly as before. The audit log gains the sign-up, the confirmed email as a sign-in,
  the check of new addresses turned off and on, and an authenticator put off at sign-up.
- **Not yet:** a password reset. An account whose address is first proven by a sign-in link, before its confirmation
  link, loses the password it was signed up with (whoever chose it hadn't proven the inbox) and signs in by link or
  passkey from then on.

### How a project starts

Tried on a new project (a gateway for sensor boards and its dashboard, from an empty repository), the factory made a
sound skeleton and a poor record of why. The setup agent had fixed the whole stack in the brief before anyone
weighed it, the planner's first task listed libraries, versions and files from memory, the scaffolder carried the
list out, and nobody wrote down an alternative, a running cost or what the operator had and hadn't chosen. Builders
would have started on it the moment it merged. Tried again with the changes below, the same goal gave a skeleton
with a slice through every layer, a design record, a CI workflow and a staged image, the harness, and then one
question to the operator, with no feature claimed before the answer.

- **The design check-in.** `operator.designCheckIn` in `team.json` (drafted by `a6g init` where nothing is built yet)
  makes `a6g register` file one `design` task. While it's open, only `scaffold` and `test-infra` tasks are claimed.
  Once the skeleton and the harness have merged, the planner raises it as a question with the design in a few lines;
  you agree it, or say what to change, and the scaffolder changes it before the planner asks again. Only the
  operator's answer settles it: the approver and the merge queue can't, the planner can't close one that has no
  answer since it was asked, and a member can't file one or turn another task into one. While the question waits
  for you and nothing of the foundation is left to build, the watchdog ticks the planner hourly, not every ten
  minutes (your answer still reaches it within a minute), and `a6g task show` prints what was asked once.
- **`a6g task answer <id> "…"`.** Your answer in words to a question, or to a block raised to you, from the
  terminal: the same note the web app's Waiting on you page writes, passed to the planner within a minute. Until now
  only the web app could give one, and from the terminal you could only settle a task outright. `a6g task show` says
  the line when a task waits on you. Only the operator answers; a member that tries is refused. `a6g serve` shows a
  question with what was asked, what the team recommends and a box for your answer. The design check-in takes an
  answer and nothing else: `a6g task approve` and `reject` refuse it from everyone (the page's Reject beside it would
  have marked it as wanting no check-in, and started the features). Blocked work raised to you is on the page's
  Waiting for you too, with the same box: it was only in the web app's inbox.
- **A check-in you can read at a glance.** The planner's question at the check-in ran to one paragraph of 1,300
  characters in the trial. Its rules now ask for under 700, in short labelled sentences (where it runs and what that
  costs, the data, how clients reach it, the stack, what's left out), the record's path for the rest, and the options
  written so the web app's inbox offers them as choices. The check-in task's own text, which the inbox and its emails
  show, says what the task is and how it ends; how the planner carries it is in the planner's rules.
- **A reply settles the check-in too.** Where your replies reach the team (`a6g connect email`), a reply to the
  check-in's message is recorded as your answer on the task: the planner puts "Design check-in" in that message's
  subject, and the watchdog, which checks a reply came from you, writes it there before passing it on. Before, the
  planner was told to act on the reply and then refused, since only an answer on the task counts, and the features
  stayed held until you answered again somewhere else. A reply the planner reads for itself still isn't one: its
  rules and the refusal now say so, and tell it to ask you to answer on the task.
- **Found reading the change again.** A ticket on the old board with `kind: design` is imported as a chore, never as
  a check-in that holds the whole team. A graceful pause no longer waits for approved work the open check-in holds:
  it's listed as waiting for your answer, and the pause settles. The web app's inbox offers no Approve or Reject on
  the check-in. `a6g task answer` and `a6g task note` keep everything after the id (`agreed -- but use Postgres` was
  cut at the dashes and recorded as "agreed") and refuse `--text` with more words after the id. `a6g register` says
  when a check-in is still open though `operator.designCheckIn` is off, `team.json` is warned about one asked for on
  a GitHub board (none is filed there), a member with nothing to claim is told when the check-in is why, and the
  refusals you get before the check-in is raised no longer point at `a6g task answer`, which can't take one yet.
- **An operator who isn't technical is never asked how it's built.** `operator.technical: false` (set by the setup
  agent from how the operator writes and what they name, never by asking; or `a6g init --non-technical`) tells every
  role so in its rules: the team chooses the platform, the stack and the architecture itself, the safer way each time
  (managed, mainstream, little to run, a cost with a ceiling), records each choice, and asks only what the product
  should do, what it may cost and what needs an account or a key of theirs, in plain words. No check-in is held.
  Articles 3 and 10 say the same.
- **The scaffolder chooses, and writes it down.** Its rules for starting a repository now run from what the product
  needs: where it runs and what that costs a month, its shape, its data, every edge and its protocol, then the stack
  (current stable versions, checked rather than remembered), keys, and how it ships (a staged image that runs as
  non-root, a health check, migrations on release, a CI workflow that runs the gate's scripts). The skeleton is a
  thin slice through every layer, so builders copy one way of validating a request, shaping an error, reaching the
  data and drawing a page; hardware the team doesn't have gets a simulator, as part of the foundation and not as a
  feature after it. `docs/architecture.md` is the design record: each choice, the need behind it, what else was
  weighed, what it costs to run, how it's changed later, and which choices were the operator's. The trial's skeleton
  had no backup, no word on HTTPS and no dependency updates, and its CI ran no browser test: the rules now name what
  a project needs to keep running (a backup with a restore that was tried, how it's reached over HTTPS, readable
  logs, updates proposed by Dependabot or Renovate), and the CI workflow runs the end-to-end suite too.
- **Setup proposes, and says whose each choice is.** For an empty repository the setup agent asks what the operator
  has already fixed and proposes the rest; the brief keeps the two apart, and nothing setup chose goes in the
  direction's "Always ask me". The planner's founding task says what's needed, never which libraries or files.
- **`a6g init --model`.** The setup interview runs on Fable unless another is named: what it settles, every task
  after is built on.
- **Upgrading.** Nothing changes for a team whose `team.json` has no `operator` key. To hold a check-in on a running
  team, add `"operator": { "designCheckIn": true }` and run `a6g register`; `a6g task status <id> done` from you ends
  it.

### A model for each role

- **Each role runs on its own model.** `roles.<role>.model` in `team.json` sets one role's, and `model` every role's
  that names none. Left out, the planner, the innovator and the scaffolder run on Fable (`claude-fable-5-1`), since a
  wrong plan or a wrong foundation costs every task built on it, and the builder, tester, reviewer, security reviewer,
  UX specialist and approver on Opus (`claude-opus-5-5`). `fable`, `opus`, `sonnet` and `haiku` name the newest model
  of the family this version knows; a model id is used as written. `a6g register` records and prints each role's
  model, `a6g check` shows them, and a model the price table doesn't know is a warning (a budget can't count it).
- **The planner passes each member's model where T3 Code reads it, and the guard holds it there.** The planner's
  table has a model column, passed as `target.model`. Until now the rules named one model beside `mode`, at the top
  level of `delegate_task`, where T3 Code 0.1.7 reads none: a member started that way ran on whichever model its
  instance lists first. The guard now refuses a member started on another model than its role's, or on none, and says
  which to pass.
- **Upgrading.** A team whose `team.json` names no model moves its planner, innovator and scaffolder to Fable at its
  next `a6g register` (the planner at its next `a6g rotate`). Fable costs 2.5 times Opus per token, and a Claude
  subscription counts it against a weekly limit of its own. `"model": "opus"` keeps every role on Opus. A team that
  already set `model` keeps every role on it. A planner started before the upgrade is told the model to pass by the
  guard's refusal the first time it starts a member.

### Security, and how the merged work went

- **Secrets are stored through a secret manager, their values never in a command.** A new policy, `secrets`, allowed
  by default (`"secrets": "deny"` turns it off): one command that stores one secret, with its value on standard input,
  passes the rules that otherwise refuse the tool. `openssl rand -hex 32 | npx sst secret set AuthSecret`, and the same
  form for `vercel env add <NAME> --environment <env>`, `gh secret set`, `doppler secrets set --silent` and
  `gcloud secrets versions add --data-file=-`. The value is generated in the pipe or comes from the team's
  environment by name. A store that names production, or a target the guard can't read, is left to the deploy policy,
  and read-only roles store none. The prompts say it: a secret the work makes is generated in the pipe; one from a
  third party is yours, asked for by name with the command you'd run.
- **Never, whatever is unlocked:** a secret's value written in a command (an operand, `"$VAR"` as an argument,
  `--value`, `--body`, literal text piped in), and commands that print stored values (`sst secret list`,
  `vercel env pull`, `doppler secrets get`, `gcloud secrets versions access`, `aws secretsmanager get-secret-value`,
  `op read`, `vault kv get`, `heroku config` and their kin). **A team that had unlocked `deploy` or `cloud` could run
  some of these before; it no longer can.**
- **Secrets don't merge.** `a6g task submit` and the merge queue read every commit a branch would bring in (the lines
  each adds, its message, the files it adds or changes) and refuse a live credential by its shape (a private key, a
  live Stripe key or webhook secret, an AWS access key id, a GitHub, Slack, Anthropic, OpenAI or SendGrid token) or a
  secrets file, even when a later commit took it out. Nothing passes this refusal, so it fires only on what's real by
  construction: test-mode keys, JWTs and text that only looks random are left alone, and `.env.example`, `.env.test`
  and `.env.e2e` pass by name. The refusal names the file, the line and the commit, never the value; the task goes
  back to be rebuilt without it, and the key is yours to rotate.
- **A page says who it refuses.** A page in the harness manifest takes `refuses`: the sign-in states, and
  `signed-out`, that must not be served it. `a6g pages` asks for the page as each of them; sent to another path, or
  answered 401, 403 or 404, is refused, and a page that's served fails (a blocker finding of its own when the check
  after merges files it). A refusal counts only from a sign-in the same run showed live, so a session that ran out
  never reads as one; where nothing shows that, the refusal is "not checked", which fails. Taking a state out of a
  page's `refuses` is checking less, and so yours to allow.
- **Access tests are a gap the factory files.** With two or more sign-in states and a suite that ran, a suite with no
  test tagged `@access` (signed in as one user, refused another's records by their address and through the API) is
  filed once as a `test` task, like a journey with no spec.
- **Vulnerable packages are a finding.** When a lockfile the repository tracks isn't the one last audited, and once a
  week when it is, the check after merges runs the package manager's own audit of what ships (`npm audit --omit=dev`,
  `pnpm audit --prod`). A package with an advisory of its own at high or critical becomes a `chore` task, severity
  major, naming the advisories and what moves the app off it; at most five are open at once, the worst first. A
  rejected one stays quiet until a new advisory names the package. Offline, or a report that can't be read, is a log
  line, never a failed merge. Package names and versions go to the registry the install already uses;
  `"security": { "audit": false }` in team.json turns it off.
- **A new role, the security reviewer** (`plugin/agents/security-reviewer.md`), read-only, on a team whose `roles`
  list it; setup drafts one for a repository with sign-in, payments or an API of its own. On such a team the merge
  queue merges a branch only once the security reviewer has passed its tip
  (`a6g verdict security <branch> pass|issues --sha <tip>`, which only that role records) when the branch changes a
  security path (sign-in and sessions, permissions, payments and webhooks, migrations, any `.sql` or rules file, by a
  path's whole words; `security.paths` in team.json adds your own, `"builtIn": false` leaves only yours), when a
  reviewer sent it on (`a6g verdict review <branch> approve --security`), or when the security reviewer has judged it
  before. Issues send the task back like a review's changes and count as a round; a rebased branch keeps its pass
  when `git range-diff` shows the same change. `a6g task show`, `a6g blast` and the planner's context say which tasks
  wait for one. Once a cycle, and before a finish line, the planner starts it with no branch, to sweep who can reach
  which page and which record. A team without the role is asked for nothing.
- **`a6g metrics --quality [--since] [--until] [--json]`: how the merged work went,** read from what the factory
  records anyway, so no agent reports any of it. Tasks merged, by kind; reviews passed first time; the failures the
  check after merges filed, per merged task (the harness's gaps, package advisories and findings about the checks
  themselves counted apart); journeys the newest recorded run of the suite proves; flaky tests; the cost of a merged
  task beside what the team spent; and the median time from claimed to merged. A number that can't be known says so
  and why, never 0. It needs the task graph, and the planner may run it.

### The scaffolder, and checks that hold

- **A new role, the scaffolder** (`plugin/agents/scaffolder.md`): it owns the team's means of checking (Playwright in
  the repository, sign-ins, test data kept apart per run, stand-ins, stable screenshots) and the repository's
  structure. It claims a new kind, `scaffold`, and `test-infra` (and `test` where the team has no tester); builders
  claim neither. Branches `a6g/s<id>-…`, always reviewed, and on a team with the task graph merged only for its own
  approved, open task. Its test and test-infra branches change test and harness files only: tests and their folders,
  runners' configuration, set-up files, `.env.test`, the suite's CI workflow, and a `package.json` by key
  (`devDependencies` and test scripts); `harness.lane` in team.json adds paths. Setup drafts one for any app or empty
  repository, and asks an empty repository's stack.
- **The harness manifest, `.a6g/harness.json`**, the one factory file the scaffolder writes: pages beside the
  operator's (with sign-ins and masks), the Playwright project that signs in, how the app switches colour scheme, and
  the suite's configuration. It only adds checks and holds no command; `a6g check` and the merge queue validate it.
  `team.json` gains `pages.minTarget`, pages with `as`, `mask`, `ignore` and `schemes`, `harness.journeys` and
  `harness.lane`, and `pages.list` may be left out when the manifest names the pages.
- **Page checks in the factory's own browser.** The factory ships Playwright; `self-install` downloads its headless
  Chromium (about 200 MB, under a time limit), and `doctor` and every check prove it by starting it. `a6g pages` now
  signs in (a sign-in that fails fails its pages; an old one is never used in its place), switches the app's own dark
  mode (a dark page that looks like the light one fails), scrolls a page through before it looks, and takes
  screenshots with animations off and masks painted over. It measures what a person can reach: touch targets under
  `minTarget` on phones (not what's hidden, disabled or off screen), text cut off by the box that clips it, focus by
  the pixels around each control (and says how many stops it walked), and a page that ended at another path than the
  one asked for. A page in team.json takes `ignore` (selectors every check leaves out) and `schemes` (a page with no
  dark variant). **Pages that passed before may fail these.** A UX pass keeps that commit's screenshots, and
  `a6g pages status` says which pages look different since. `a6g pages shots` reads the worktree's manifest, so a
  branch can be checked on its own preview.
- **Journeys as specs: `a6g e2e run|try|status|done`.** A journey's specs are tests tagged `@journey-<id>`. A journey
  is done (by the planner, or settled by the merge queue; the watchdog no longer settles one) only on the newest
  recorded run that holds all its tasks' merges, where every test tagged for it passed: one skipped or told to fail
  (`test.fail`, however it's spelled) counts against it. A run that didn't run (no report, past its time limit, no
  browser for the repository's Playwright) proves nothing and disproves nothing, and is said so. Recorded runs set
  their own retries and forbid `.only`; the time limit ends everything the suite started. Journeys are required once
  the team has a suite (`harness.journeys` left out), so a team with a tester and no harness closes journeys as
  before. Then `a6g finish` needs `a6g e2e done`, and **`a6g complete` writes the complete marker**, only when the
  finish line holds: the planner can no longer write it by hand.
- **Nobody makes their own proof.** Where a tester or scaffolder can write them, a builder's branch that changes a file
  holding a journey's tests doesn't merge: a flow that changes gets a test task with it. A journey with finished work
  under it changes kind or is rejected only by the operator, and a done task becomes a journey only by the operator.
- **Checking less is the operator's call** (Article 5), and it's measured. The merge queue lists the suite before a
  branch and with it merged, and refuses one that leaves fewer tests that run, in all or for a journey, or a suite
  that no longer lists. It also refuses a branch that removes a page, the suite or a sign-in from the manifest, or
  adds a skip, `.only`, expected failure or filter to the suite's files. All unless the operator runs
  `a6g harness allow <branch> --sha <commit> --why "…"`, which no agent may run.
- **After merges, one check of the newest commit.** Every queued merge, however it ends (merged, refused, light, a
  failed gate, a lock it couldn't take), runs the check that's due, and the last of a burst runs it once: the app's
  health first (down is one blocker finding, and the check stays due), then every page and the whole suite, with one
  retry, holding the merge lock, the app lock and a gate slot. What newly fails becomes a finding by `merge-queue`,
  naming the merges since it last passed. So does a suite that didn't run, and one that checks less than at the check
  before (fewer tests, or more told to skip or to fail) unless a commit between was allowed. A test that passes only
  on its retry is filed as flaky; journeys without specs, and a missing harness, are filed once; journeys whose tests
  now pass are closed. Rejecting a finding quiets that failure, not that page. `a6g status` shows the last check, and
  one that's due.
- **`a6g env use [--wait-min M] [--max-min N] -- <command>`** runs a member's command against the team's app under its
  lock, with `PLAYWRIGHT_BASE_URL` and an `A6G_NAMESPACE` of its own; the guard judges the command inside it. It waits
  M minutes for the app (8 unless said) and ends a command that holds it past N (30 unless said, 120 at most), with
  everything it started. The after-merge command passes its hold on the app down, so the checks it runs don't wait on
  it.
- **The guard refuses a program's code that names the factory's records** (`node -e`, `python -c`, a here-document
  that names `.a6g/run/state` or the complete marker): the verdicts, the suite's runs and the operator's allowances
  are written by the factory's commands only. Reading them with `cat`, `jq` or `grep` is as before. Known limits in
  the README says what this doesn't stop.

### Teams on several Claude subscriptions

- **Each team, or each role in it, runs on the subscriptions you choose, in order.** `a6g subscriptions use <team>
<sub>[,<sub>…] [--role <role>]` (this machine's choice, never `team.json`'s); a team without one runs on this Mac's own
  login as before. A role runs on a subscription through T3 Code's own setting for a login of its own (each instance's
  `homePath`, which sets `CLAUDE_CONFIG_DIR` for its Claude), so the factory doesn't touch the login.
- **Limits per subscription and across all of them.** `a6g subscriptions limit <sub|all> [--weekly <n>%] [--session
<n>%]`. A subscription closes at its limit, at the limit across all (their weekly percentages added up), and always
  once its week or five hours are used up, until it resets, as T3 Code treats a used-up window. The watchdog reads
  every subscription every quarter hour, every five minutes near a limit.
- **A team's budget on one subscription.** `a6g budget <team> --account <sub> --daily|--weekly|--total`, in the
  budget's unit (percent is of that subscription's own week): at the limit the team moves to its next subscription,
  rather than pausing. The web app's budget form keeps these, and its spend panel shows what the team spent on each.
- **Moving, and waiting.** The watchdog keeps every role on the first open subscription in its list (`lib/steer.ts`):
  a role moves only when nothing of it is at work, since T3 Code would resume a session of it under a login that
  doesn't have it. A member role moves once its members at work finish, starting none in between; the planner once
  it's idle with no member running (its thread is retired and a fresh one starts on the new subscription at the next
  run). A role goes back up its list once the earlier one is five points under its limits. A role none is open to
  waits: the guard starts none of its members, a worker starts none of its builders, a waiting planner gets no tick,
  no new thread and no message (replies, answers and controls are kept for it), and the planner's ticks name the
  roles that wait or are moving. A wait is news once: readings that only change its figures send nothing. You're told of each change;
  `a6g status`, `a6g subscriptions` and `a6g doctor` show where each role runs and what waits
  (`<run>/subscription.json`).
- **Spend by subscription.** Each request counts for the login whose transcripts it's in (rows from before count as
  this Mac's own); `spend.json` gets each subscription's figures and week, and a budget in percent counts each
  subscription's spend against that one's week. Each subscription's week in dollars is estimated on its own (else its
  plan's, else all of them).
- **A subscription is known by its login.** Readings record the login's account and plan; a name signed in to another
  account starts its estimates again, `add` refuses a second name for the same account, `remove` refuses one a team
  runs on, and `a6g doctor` checks each one is signed in. The guard keeps members out of every subscription's folder.
- `a6g metrics` and the watchdog's spend read every subscription's transcripts, not only `~/.claude/projects`.

## 0.7.0: Researched ideas, work in order, and pacing to the budget

- **The innovator researches what to build next and scores it.** A pass looks at the product as built, users' problems
  and pain points, customer feedback (`a6g request list|show` is in its commands), the market and competitors (the
  web, within the guard's network rules), UX blind spots and UI improvements. It scores each candidate on the team's
  matrix, ranks them by the team's weights, and files at most five, best first. Each one's description has fixed
  sections: who needs it, the evidence with sources, the simplest version, its scope, where it lands, and a
  **Suggested score** table with a reason per dimension, a confidence, a size and a suggested priority. The planner
  checks the evidence and records the score that counts; polish goes in as UX findings. On a team with a finish line,
  an idea beyond the documents is marked as a change of scope, which the operator decides.
- **The planner keeps ideas queued.** Every wake its context counts the features queued that no builder has started
  (triage to approved, or waiting on the operator's decision, with no branch). Under the team's minimum
  (`roles.innovator.minQueue`, default 5) it says to start the innovator, unless one is at work, the budget has room
  for nothing new, or the last pass filed nothing in the past six hours. The planner may also start one any time, with
  a focus in its brief. The once-a-day rule is gone.
- **The score anchors are in the rules of everyone who uses them.** A Scoring section, compiled from
  `SCORE_ANCHORS`, gives the planner, the approver and the innovator the same table, the confidence and size factors,
  and the priority formula with the team's weights. The approver's prompt had pointed at the planner's rules, which it
  never saw.
- **Claims go in order.** Builders claim blockers, then majors, then work in a journey already under way, then by
  priority. A task other open tasks wait on (`--after`) takes the most urgent severity, the journey under way and the
  highest priority of what waits on it, and goes first at the same priority (`claimRank` in `lib/tasks/model.ts`). The
  web board's approved column, `a6g serve`'s board and `a6g task list --claimable` show that order. The planner's
  context names approved work with no `--files` or `--area`, which the claim can't keep apart from other work.
- **The planner paces its starts to the budget** (`lib/pace.ts`). Every wake its context has a Pace line:
  - what a size unit of finished work has cost the team (all its spending over the work it finished, so review and
    planning are in it; $3 until three tasks are done);
  - what the work under way still needs;
  - what the budget's tightest limit leaves;
  - which tasks start next, in order, and how many fit.

  When the budget is what stops the next start, the guard refuses more new builders or testers than fit, for two hours
  or until the next wake. It counts starts since the pace was worked out, not members at work, since a member that
  finishes frees a slot but not the money its work still needs. `a6g task pace` works it out again mid-turn. Work sent
  back to its own branch goes back whatever the budget leaves, and claims take it first within its severity. A task
  bigger than a day's or a week's limit could ever pay for is to be split now, not waited for. Only merged work counts
  as finished in the cost per unit, and `spend.json` from before midnight counts as nothing spent today.

- **Auto-resume, audited.** With `--auto-resume`, the operator's alert, the planner's message and `a6g start` on a paused
  team say when the budget starts the team again (tomorrow, or on Monday). A change to the budget that leaves nothing
  over now starts a team only the budget paused, at the watchdog's next run, a raised total included; without
  auto-resume, `a6g budget` says the team stays paused and how to start it. When a daily and a weekly pause end
  together, the resume says it's a new week.

## 0.6.1: The web app's new address, and doctor on stale prompts

- **`a6g connect app` goes to `https://app.anythingfactory.dev` by default**, the domain the factory moved to; 0.6.0's
  default was a name on the old one that nothing answers at. A first link that fails there says to name the deployment
  with `--url`, which the Mac keeps after that.
- **Doctor sends a team to `a6g register` only when its `team.json` changed after it was registered.** New decisions,
  lessons or notes leave the compiled prompts behind until each role's next session recompiles its own (the
  session-start hook), so doctor now says that instead of asking for a register.
- **Retiring a domain the web app moved off** (`web/scripts/retire-domain.sh <old> <new>`): every name on it redirects
  to the same name on the new domain, and once no stage serves on it, its SES identity goes and its DNS says it sends no
  mail (null MX, SPF `-all`, DMARC `reject`).

## 0.6.0: Linked machines, subscription budgets, the graph by level and screened requests

- **Budgets as shares of a Claude subscription.** A limit can be a share of one subscription's week as well as
  API-equivalent dollars (`a6g budget my-app --weekly 60% --total 300%`, or the web app's budget form; over 100% is more
  than one subscription's worth). The watchdog reads each subscription's usage every quarter hour from Claude Code's own
  usage report and works out what one subscription's week comes to in dollars; until a reading has 5% of the week used,
  a budget in shares isn't checked, and the operator is told once. Each subscription is its own Claude Code config folder
  (`a6g subscriptions add <name> --config-dir <dir>`); `a6g subscriptions` shows each one's reading and the estimate, and
  spend lines, `a6g status` and the web app show each figure's share of a subscription's week.
- **The task graph by level, in the web app.** A Graph tab draws the graph in BetterDiagrams' editor, read-only, as
  C1–C4 levels: the journeys on the top level with a card for the work in none, a journey's tasks a level down, and a
  journey in a journey further down, a level for every `parent`. Each level is laid out on its own, by what waits on
  what (a dependency between tasks in two journeys orders the journeys), and the level is in the address, linked from a
  task's page. Only work a member can take is a task card, so the editor's ready count and progress hold; proposals,
  questions, blocked work and approved work waiting on any of those have cards that say so. `levels` and `levelDiagram`
  in `lib/tasks/graph.ts`.
- **Which machine runs what, on the web app.** `a6g connect app` links a Mac to the operator's account on the web app
  with OAuth's device authorization grant (RFC 8628): it shows a code and opens the app, where they sign in as usual,
  look the code up, check it, the machine and the address it asked from, and approve (typing the code when it was
  asked for from another address). The Mac keeps a token, with the address it goes to, in the Keychain that only
  reports that machine; the app keeps its hash, in the accounts database, never the task graphs agents read, and
  emails the person whenever a machine is linked. The token is replaced every week, and an old one used after its
  successor ends the link, as does a successor turning up after the old one was given another in its place. The
  watchdog reports every team registered on the Mac at the end of each full run, those in files too, checkouts under
  the home folder as `~/…` (`lib/fleet.ts`). The **Machines** page shows each person theirs (an admin every one, and
  whose), and unlinks them; each team's card names the machines its members and admins run it on. Admins and members
  link machines, ten each. A code is eight letters and works once, for ten minutes; every look at one counts (ten per
  person, thirty per address, in 15 minutes); an address asks for five. A link is replaced only by the CLI that shows
  its old token. A token ends when its machine is unlinked (from the page, or by `a6g disconnect app`), when its
  person is banned or on no team as a member, or after 30 days without a report. Every link, refusal, token, unlink
  and made-up token is in the audit log; `npm run create-indexes` makes their indexes and expiries. The tests' PATH
  has an empty Keychain, so no test reads the operator's.
- **A stakeholder's words are screened before they're work.** A request or a suggestion from the web app reaches
  agents fenced and quoted, without control or format characters (`lib/untrusted.ts`), in `a6g request show`,
  `a6g task show` and the planner's context. The planner screens each (`a6g request screen`, `a6g task screen`,
  `clear|risky --note`) against `SCREEN_RISKS` before it's promoted or proposed, and the screen goes with the work.
  Work from a stakeholder is the operator's to approve (`approval.stakeholders`, `"screened"` to let the approver
  approve what's screened clear); the approver approves nothing risky. An admin's task approved from the web takes an
  authenticator code.
- **The `network` policy** (denied by default): from the shell, the team reaches only this machine and the hosts
  `team.json` lists in `hosts`; Claude's own WebFetch and WebSearch, now under the guard, read the web but can't carry
  much in a URL.

## 0.5.0: Anything Factory

- **The factory has a new name.** It's Anything Factory, and its CLI is `a6g`. The name changed everywhere it's used,
  so every one of these moves with it: the home (`~/.a6g`) and the launcher, a team's `.a6g/` folder and its
  `a6g/next` branch and `a6g/` branch prefix, the `A6G_*` environment variables, the plugin (`a6g:review`), the watchdog
  (`ca.a6g.watchdog`), T3 instances (`a6g-<team>-<role>`), Keychain entries, the task graph's and the web app's databases
  (`a6g`, `a6g_web`), the web app's headers (`x-a6g-*`) and its SST app (`a6g-web`). Nothing moves by itself: an
  existing team, install or deployed stage has to be moved to the new names before it runs this release. Releases before
  this one can't share a home with it, so the launcher no longer falls back to a JavaScript entry point (`bin/a6g.ts` only).
- **Nothing reaches the operator without a reason and a recommendation.** Moving a task to `question` (`a6g task
status`, the approver's `escalate`) refuses without `--reason` and `--recommend`; the task keeps both (`ask`), and
  `a6g task ask` gives them to one raised before. A blocked task is the planner's to sort unless it's raised with a
  recommendation. The web app's inbox lists only what was raised, and always shows why and what the team recommends
  (saying so when an older task has neither).
- **Tasks that wait on others settle themselves.** `a6g task status <id> blocked --waits-on <ids> --then
close|resume`: once they're done the task closes (folded into them) or goes back to work, and once one is rejected
  it goes back to the planner, by the merge queue as it merges and by the watchdog every minute (`settleWaits`). A
  blocked task can say again what it's blocked on, in place.

- **Waiting on you, in the web app.** Every question the planner or the approver puts to the operator, and every
  blocked task, on one page per team and one for all of them, counted in the header of every page. A question shows why
  it's the operator's, its options read out of it as choices with the team's recommendation marked, what it holds up and
  the other questions it mentions. The answer (`lib/tasks/answer.ts`) is a note by the operator marked as one, leaving
  the task where it is; the watchdog passes new answers to the planner within a minute (`lib/answers.ts`, on its
  every-minute run too), and the planner's prompt says they're on the task already.
- **Notifications.** Each person chooses what they're emailed about (questions, blocked work, journeys done, a team
  pausing or finishing, merges, their requests): at once, in a daily digest at their hour and time zone, or not at all,
  per team, with defaults by role and a test email. The web app's notifier works the events out of each team's
  history, queues each once per person, and sends under a lease, one container at a time.

## 0.4.0: The task graph, feature requests, cycles and machines

- **The board is a task graph.** Every piece of work is a task, one document each (`board: "tasks"`; `"files"` means
  the same), with a status, who holds it on which machine, and its history. `a6g task` adds, shows, edits, scores,
  moves, approves, claims, submits and graphs them, each verb checked against the caller's role and the task's status
  in code (the guard holds the roles too), and every write is refused if the task changed since it was read. Tasks
  live in the run folder (`~/.a6g/runs/<team>/tasks/`), where the launchd watchdog can read them and agents can't
  write. A 0.3 files board is imported ticket by ticket the first time a command opens the graph, keeping its numbers.
  `a6g task graph` writes a BetterDiagrams document: a band per journey, columns by dependency.
- **Proposals are scored and approved.** The planner passes new work through a gate (who asked and why, what could be
  deleted or simplified instead, the simplest version) and scores it 0–3 on pain, reach, revenue, wow, distribution,
  leverage, urgency and risk, with a confidence and a size; the command computes the priority from `priorities`
  weights. A new role, the **approver**, approves, rejects, sends back for research or escalates proposals, within
  `approval`: `"thresholds"` (the default, up to `maxSize`; a journey only groups tasks, so it needs no approval of its own), `"operator"` or `"full"`. The planner
  never approves its own, and approves the findings other members file (`approval.findings`, `"approver"` to send them
  with the proposals). Every move of a task, by whom and from where, is one table (`lib/tasks/model.ts`), and each
  history event records the statuses it went between.
- **Members claim their work.** Builders and testers run `a6g task claim`: the next approved task their role builds,
  blockers then majors then priority, never two on the same files, with dependencies (`--after`) done first. A lease
  (`watchdog.stuckAfter`) is renewed by the heartbeat hook and expired by the watchdog. `a6g task submit` hands it in
  for review; the Stop hook won't let a member finish holding a claim. The merge queue marks what it merges done, and a
  journey whose tasks are all done is due its verification (worked out from them, never stored). A task edited in what it is (its title,
  body or kind) or scored again is approved again before it's built, and a finding the planner rewrote is its own
  proposal, for the approver.
- **Review persists.** A review skill ships in the plugin (`a6g:review`): blast radius first, then goals, edge cases,
  tangential code, tests that fail without the change, a before-and-after look at anything a person sees (the
  reviewer judges when; `--shots` records what it read), and how much the change could break. `a6g blast` computes the
  blast radius: importers (two levels, relative imports and tsconfig paths), files that usually change together,
  their tests, UI and `critical` paths. An approval says its risk (`--risk low|medium|high`), and the merge queue
  merges a high-risk change only with its own tests in the branch; a changes verdict sends a task in review back for
  rework, and blocks it after `review.maxRounds` (3) rounds.
- **Feature requests.** `a6g request` keeps stakeholders' requests; the planner researches each and promotes it into
  tasks (`a6g task add --request`) or rejects it. Stakeholders' names and addresses stay with the operator: agents see
  an id and a role (Article 8). `a6g serve` is the operator's page: the request form, proposals to approve, the board
  and the graph, behind the operator's token. Each stakeholder can have a link of their own (`a6g request stakeholders
add`), which opens only the form and their own requests and attributes what they send.
- **Cycles.** `mode: "cycles"` takes away the finish line: the planner builds, verifies journeys, sweeps for
  regressions and closes each cycle with `a6g cycle close`, whose report goes to the operator; an idle team is woken by
  new requests and tasks.
- **Several machines.** `tasks.store: "mongo"` keeps the graph in MongoDB (`a6g connect mongo`; the optional
  `mongodb` driver loads only then). With `tasks.lead`, the lead merges and pushes the integration branch; workers
  (`a6g register --worker`) run builders that their watchdog starts, which make their branches from the remote and
  push them on submit. The lead reviews and merges the remote's copy of each branch (it keeps none of its own),
  refuses to merge while the remote's integration branch has commits it doesn't, and closes a merge's tasks only once
  it's pushed. `a6g task migrate --to mongo` moves a team's graph there, ids and all.
- **The constitution** gains the task graph, approval and cycles: Articles 1, 2, 3, 4, 8, 10 and 11.
- `a6g self-install` copies every production dependency it finds installed, without needing npm.
- **T3 Code 0.1.4 or newer.** Its tools are allowed by role, from a list: every member may look with T3 Code's
  preview browser, devices and HTML previews (the review skill, the builder and the UX specialist look at pages
  there, at each size and theme, with `a6g pages shots` as the fallback); the planner also runs its members through
  `delegate_task` and watches its pull request, so the operator's comments and reviews wake it. T3 Code's own
  worktree cleanup is off for team projects: the factory keeps the worktrees that hold work. Nobody starts threads around the team's limits (`create_threads`, `t3_thread_launch`),
  schedules work, changes projects, environments or threads' settings, or asks the operator for a secret.
- **On several machines,** every claim makes its branch from the remote, on the lead too, and a rework refuses a
  local copy that went its own way; submit refuses a rework that doesn't build on its last round, and pushes only
  over the copy the claim fetched. A branch that conflicts sends its task back to be claimed and rebased; a review
  approval records the commit it approved, so merging it (or its rebase, `--rebased-from`) closes the task;
  `a6g merge --push` closes what a failed push held open. A worker's claim brings its checkout up to the remote's
  integration branch, and its watchdog's members' worktrees are pruned like any others. `a6g task migrate` wants
  the team paused. The guard refuses `delegate_task` to another machine for now.
- `a6g init` gives a library or command-line tool (no UI, no dev or start script, no HTML) no environment and no
  after-merge restart; the rules name `CLAUDE.md` only when the repository has one; `--help` works on every `a6g task`
  and `a6g request` command; and text that starts with `--` (a title like "--skip-common leaves out common words")
  is read as text.
- The guard refuses a command that sets, unsets or clears the `A6G_` variables a member is known by (without them,
  the factory's commands would take it for the operator), and, under the `hosted-data` policy, Mongo tools and
  connection strings for a hosted server.
- `a6g serve` always asks for a token (made at start, or `A6G_SERVE_TOKEN`), so agents on the same machine can't
  approve their own work through it; stakeholders' details live beside the run folder, where the guard refuses them.

### Also in this release: the planner's pull request, and a heartbeat

- **The planner opens a pull request for the operator to merge.** `team.json` `push.pullRequest` (`true` for
  `base`, or a branch name) gives the planner `a6g pr --title "…" --body-file <file>`. After a push, it opens a
  pull request from the pushed branch into that one, or updates the open one, so the operator has one to read at a
  time and merging it is their promotion (Article 3). Its title carries `[A6G-Planner] [<team title>]`, and its body
  ends with the commit it holds (read from the remote, with any newer commits not yet pushed), and with the
  planner's thread. The factory runs `gh` for it, so the `github` policy stays denied: `gh pr create` and
  everything else gh does beyond issues stay refused. Only the planner runs it (the guard, and the command itself).
  Its rules describe it, the Done report links it, each cycle's close updates it, and `a6g check` proves who may run
  it, and warns when the remote isn't GitHub or `gh` is missing. A pull request the operator opened (no
  `[A6G-Planner]` in its title) keeps their title and description, and the planner's report goes in a comment; a
  fork's pull request from a branch of the same name is left alone. On several machines, where the lead pushes after
  every merge, its footer says when it was written, and `push.branch` must be the integration branch.
- **A heartbeat, for when the Mac itself stops.** `a6g connect heartbeat <url>` keeps a check's ping URL
  (healthchecks.io, or any service like it) once a test ping goes through. The watchdog pings it at the end of every
  run of every team in which T3 Code answers. When the pings stop, because the Mac is off, asleep or at the login
  screen, the watchdog stopped, or T3 Code won't start, the service alerts the operator: the one alert the factory
  can't send itself. A failing ping is logged at most hourly. `a6g connect` and `a6g doctor` show when it last
  went through, and `a6g disconnect heartbeat` turns it off. It says the Mac's watchdog runs, not that every team is
  well, and each machine needs a check of its own.

## 0.3.1: The planner decides from direction, and writes less often

- **The planner decides from the operator's direction, and asks for direction when it must ask.** A team's
  `.a6g/direction.md` (new, the operator's, with a starter from `a6g init` and a draft from setup) holds the
  standing direction: what the product is for, who it serves, what wins when goals conflict, what to decide without
  asking and what always to ask. The planner turns it into feature-by-feature decisions (Article 3). It looks a
  product question up, derives what the operator would choose, decides whatever a revert could undo before
  promotion, and records each decision with the direction it follows in `.a6g/decisions.md` (in its lane now).
  A question it does ask also asks for the principle behind the answer, with candidate principles, so the next
  question like it is settled without asking. Questions open together go in one message, not one each
  (Article 10). The operator's answers go in `decisions.md` in their words, and the planner re-checks its open
  questions against each. Both files are compiled into every member's prompt (the starter's comments aren't), and
  the Done report lists the calls the planner made so the operator can overturn any before promoting.
- **How often the planner writes: digest or priority.** `team.json` `contact` sets it. `"digest"` (the default):
  at most one message per `every` (default `4h`), with every open question in it. A subject starting `Urgent:` goes
  at once, one per window, and `Done` always goes. `"priority"`: each message goes as soon as the planner sends it.
  The guard refuses the planner's own Gmail before the window opens, and a new hook (`sent.ts`) records only the
  sends that went. The watchdog holds outbox drafts until the window opens, then sends them as one message (one Mac
  notification for them all). The planner's context says when the next message can go, its rules carry the mode,
  and `a6g check` shows it. The watchdog reads the setting from the registry, so `a6g register` passes on a change; a team registered
  on an older version keeps getting each message as it goes until it is upgraded.
- **Email from the factory, both ways.** `a6g connect email` keeps the operator's own Resend API key in the macOS
  Keychain, once a test email has gone through. The watchdog then emails its alerts (a planner waiting, stuck or
  unable to start; T3 Code down) and the planner's outbox, so they reach the operator away from the Mac. With a
  full-access key and the account's receiving domain, each email about a team can be answered: the watchdog reads
  what Resend received and passes to that team's planner only replies from the operator's address that its domain
  signed (DKIM) or that pass DMARC. Planners use the outbox while the operator's connection works (their context
  says so, from the watchdog's last send), and the operator gets a Mac notification when it doesn't. The outbox's
  emails are labelled like the planner's Gmail, `[A6G-Planner] [<team title>] …`; the watchdog's own alerts are
  `[<team title>] …`. `a6g doctor` shows the connection. The guard refuses agents `connect` and the Keychain
  commands.
- **WhatsApp, one way.** `a6g connect whatsapp` sends the same alerts and outbox from the operator's own WhatsApp
  Business number on Meta's Cloud API. It adds a utility template, `a6g_update`, to the account (a business may
  message someone first only with an approved one), keeps the access token in the Keychain, and sends a test once
  Meta approves the template. A planner's messages are about `A6G-Planner · <team title>` (the template's first
  parameter, so the approved template stays as it is). The `messages` policy now also refuses the Graph API's
  messages from the shell.

## 0.3.0: TypeScript, and a second audit

- **TypeScript, the way T3 Code writes it.** Node (22.18 or newer) runs the `.ts` files as they are, with no build
  step; `tsc` 7 checks them with T3 Code's compiler settings, before the tests. The launcher, hooks and watchdog run
  with Node's compile cache, so a guard call costs what it did. Versions before this one are `.mjs`; the launcher,
  the hand-over to a pinned version and the watchdog find either.
- **Three independent audits** (the guard, the engine, setup) found 64 defects, reproduced most of them, and each
  has a regression test (`test/audit-guard.test.ts`, `audit-engine.test.ts`, `audit-setup.test.ts`).
  - **Members start in their own worktree.** The planner was never told to pass `isolation: "worktree"` to
    `delegate_task`, so T3 Code ran some builders in the team's own checkout; one renamed a team's integration
    branch. The prompt says so now, the guard refuses a builder or tester started without it, and nobody on a team
    renames, deletes or resets the integration branch.
  - **Nothing unreviewed merges.** A review verdict names the commit the reviewer read (`--sha`) and must be the
    branch's tip; `--rebased-from` checks every git call and the approved commit; diffs are read whole and paths
    with `-z`; symlinks into the factory's files and changes to `protect` paths are refused; two merges can't share
    a lock slot.
  - **The guard fails closed.** Any error in it refuses the call. It reads shell comments, here-documents fed to a
    shell, input redirects, `sh -c` anywhere, and wrapped commands (`pnpm --filter … exec`, `a6g lock … --`,
    `yarn workspace`, …); it judges each command in the directory it runs in; it keeps free text (commit messages,
    issue bodies) out of the factory's command rules, while a team's own rules still read it; it guards Monitor; and it covers more secret files and the factory's own
    folders (`~/.a6g`, `~/.claude`, T3 Code's home). Pausing a team stops new members and merges.
  - **No work is deleted.** Finished worktrees are removed only when git shows nothing in them to lose, by git
    itself; interrupted or failed members' are kept a week. The merge queue clears them too, since the launchd
    watchdog can't read a checkout in `~/Documents`. T3 Code is restarted only after two failed checks.
  - **T3 Code's settings are left alone** except the team's own instances and setup script: no forced model
    selection or auto-resume, and writes are locked.
  - **Setup works for any repository.** Drafted adapters parse (`a6g check` runs `bash -n`), drafts pin their
    version and keep tickets local, `--in-place` makes the integration branch, `a6g upgrade` runs in the version it
    moves to, `self-install` replaces a release by rename, and normalize checks every key the way the schema does.
- **A review of those fixes** by three more reviewers found 38 more, fixed with tests too (`test/review-*.test.ts`,
  `test/shell.test.ts`; 239 tests in all). Among them:
  - the guard's hook blocks when it fails or times out (`onFailure: "block"`);
  - operator commands refuse inside a team;
  - live keys and hosted database addresses are caught in free text, and a team's own rules read free text again;
  - the prune never deletes untracked work, and the launchd watchdog never reaches into a checkout (the merge queue
    clears finished worktrees instead);
  - lock takeover is independent of the time zone, and verdicts take commit ids only;
  - team.json that 0.2.0 loaded loads again (number vars, unknown nested keys as warnings);
  - an older self-install no longer strands agents on this release (`bin/a6g.mjs`).
- **What the planner sends is labelled `A6G-Planner`:** the GitHub issues it opens carry the label, and its email
  subjects start with `[A6G-Planner]`, which the guard and `a6g check` hold it to (`lib/labels.ts`).
- **Fixed on the way:** `a6g metrics --team`, a dev checkout running its own code, `a6g env` arguments, `a6g lock`
  durations, `pages done` with nothing to check, the launcher and watchdog surviving a Homebrew node upgrade.

## 0.2.0: Anything Factory

The first release under this name. It grew out of a working kit ("t3-loop") that had run two teams: a
completeness loop on a production web app and a two-page concept build.

- **Two sources.** Everything generic is in the factory; everything about one repository is in its `.a6g/` folder
  (`team.json`, brief, notes, adapters). Nothing is copied into a repository any more:
  - the hooks and role prompts load from the factory as a Claude Code plugin (`--plugin-dir`, `--agent a6g:<role>`);
  - the engine runs as `a6g` commands.
- **The constitution.** [CONSTITUTION.md](CONSTITUTION.md) holds the purpose, the principles, and the articles every
  agent works under. The articles are compiled into each agent's system prompt with its team's rules, which are
  rendered from `team.json`, so prose and enforcement can't disagree.
- **Policies.** Outward-facing actions are denied by default and unlocked per team: deploy, cloud, hosted-data,
  publish, github, messages and payments. Adding dependencies is allowed unless a team denies it. Core rules are
  never unlocked.
- **Setup.** `a6g init` detects what it can, makes the team's own checkout, writes a draft `.a6g/`, and opens a setup
  agent that interviews the operator. `a6g check` proves the setup with a guard self-test generated from the rules,
  and `a6g doctor` checks the machine.
- **T3 Code as a dependency.** One adapter (`lib/t3.mjs`, now `lib/t3.ts`) and a declared supported range (`a6g.t3code`), checked by
  `doctor` and `register`.
- **Versions.** Releases install into `~/.a6g/versions/<version>`. Each team pins one, and `a6g upgrade` moves it.
- **Isolation.** Agents load only project settings: none of the operator's personal skills, plugins or hooks. Members
  other than the planner get only T3 Code's tools.
- **Engine.** The merge queue, page checks, metrics and the watchdog are rewritten in Node and share one config
  loader. They come with a test suite.
