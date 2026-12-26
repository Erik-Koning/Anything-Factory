# Plan: several Macs, and a team that keeps itself going

Status: planned (2026-12-25); built after [bug-fixes-0.9.1.md](bug-fixes-0.9.1.md), which it stands on.

## Why

The factory was made for one Mac and grew to several. Each part works, at a terminal, for someone who has read the
README. What's missing is the whole: the site can't say which Macs run a team, add one, or move the lead; a new Mac
takes five commands in the right order; a start can't be called off; and a team that gets stuck waits for somebody to
notice. The faults in the plan before this one come from the same place: a Mac was a name in a file.

So this phase has one idea: **a Mac is a thing the factory knows**. It has an id, a standing, a part in each team, and
what it may spend. Everything below hangs on that.

## What stays as it is

- **A Mac takes work from the site only after its operator says so at its own terminal.** No page turns one on.
- **The link stays one way:** what a Mac is told arrives as an ask in the team's store, signed, with the operator's
  authenticator code, and the Mac checks it again.
- **A team that changes nothing sees nothing change.** Every new setting is off, or says what's true today.
- **Data only gains.** Nothing stored is renamed or removed, and an older factory passes over what it doesn't know.

## A. A Mac you can trust to be ready

1. **One command sets a Mac up:** `a6g setup`. It goes through what a Mac needs to run projects from the site, in order:
   its name, the database, the link, the folder for projects, the watchdog. It says what's done already, asks only for
   what's missing, can be run again at any time, and ends with the same checks the site shows. The site's own steps
   become that one command.
2. **What a Mac needs, checked in one place** (`lib/readiness.ts`): the database answers, T3 Code answers, the watchdog
   runs, GitHub is signed in, git can commit, a subscription is open, Docker for a team that needs it, room on the disk.
   Each is ready, to be looked at, or in the way, with the command that puts it right. `a6g setup`, the report to the
   site, `/new`, Machines and a start all read the same list.
3. **A start checks first.** Before setup spends anything, the Mac goes through that list and stops with every fault at
   once, not the first at the sixth step.

## B. More than one Mac on a team, from the site

1. **The Macs on a team**, on its overview: which leads, which build, when each was last heard from, what each has
   spent today and this week.
2. **Put another Mac on it.** The operator picks a linked Mac that's turned on. That Mac gets the ask, checks its
   signature and that its GitHub account can read the repository, clones the team's branch into its projects folder,
   registers as a worker and says each step, as a start does. The team must have somewhere to push; where it hasn't, the
   page says what to do. The first time, the lead names itself in `team.json`, and the page says what that changes: from
   then on each finished task's branch is pushed, and each merge.
3. **Take one off it.** It lets its members finish, or stops them, and unregisters. Its checkout stays.
4. **Move the lead** to a Mac of the team, through the take-over that's there (`lib/takeover.ts`): the numbered lease, the
   old lead fenced off first. Where the rules don't let that Mac stand by yet (`tasks.standby`), the lead puts it there first.
5. **Each Mac's own subscriptions**, in order, from the same panel: the lead's as today, a worker's by an ask to it.
6. **A cap on one Mac** (`limits.machines`), beside the team's budget and in its unit. A Mac that reaches it starts
   nothing more until the day or week turns; the team goes on elsewhere.

## C. Starts that can be called off and tuned

1. **Stop a start under way** from its card. The Mac stops the step and what it started, leaves what's on the disk
   there, and says where. Nothing is registered.
2. **Subscriptions by role** at the start: one for the planner, another for the builders. Off to the side; the order for
   everyone stays the first thing asked.
3. **An ask that waits behind another says so.**

## D. A team that keeps itself going

The faults (E1 to E11) take away what stops a team. This adds what a person did by hand:

1. **`a6g clean <team>`** lists the worktrees of finished tasks, says of each why it's safe to remove (merged by commit
   or by content, no changes, nobody at work), and removes those when told to (`--remove`). One that holds anything of
   its own is only listed.
2. **A rebase that changes nothing isn't reviewed again.** Found built already, for the planner (`--rebased-from`) and for
   code (`task.rebased`): the approval holds when git finds every commit the same, its surroundings too. Looking only at
   the lines themselves would let approved lines move to where nobody approved them, so it stays as strict as it is.
3. **Stuck work says so.** The board and the site show why nothing has started: held by load, by a subscription, by a
   used-up task, by the planner. One line, and what to do.

## E. Production

1. **One release procedure**, `docs/releasing.md`: the checks, the version, the site, the Macs, each team, and how to go
   back. The README points to it.
2. **A deploy that checks itself first** (`npm run deploy -- <stage>` in `web/`): a clean tree at a pushed commit, the
   right AWS account, Docker, and for production the alarm's address, or it refuses. After, it asks the site the
   questions the procedure lists.
3. **Database names by stage** (`A6G_WEB_DATABASE`, `A6G_WEB_AUTH_DATABASE`), the ones in use as the default. A stage
   other than production that uses production's names says so at each deploy.
4. **Backups**, in the same procedure: the team's own (`a6g backup`), the site's accounts, and a restore that's been
   tried.

## F. The site's design

1. **A written guide**, `docs/design.md`: what the look is, the tokens, the parts and when each is used, the words. Today
   it's a comment at the top of a stylesheet of 8,000 lines.
2. **One scale of type and one of widths.** 27 sizes, many half a pixel apart, become seven named ones, and 20
   breakpoints four. A test keeps new ones out.
3. **`/new` and the Macs panel** are judged from screenshots, as every page before 0.9.0 was, until each is worth
   shipping.

## Order

A first (B and C read its list), then B, C and D side by side, with E and F beside them. Then the docs, the parity
ledger and the changelog, one independent review, and the release.

## Not in this

Adding or signing in to a subscription from the site (the sign-in belongs on the Mac); more than one projects folder;
a Mac that isn't the operator's own; limits per person. Real accounts for the connections, a paid bench, and the
licence stay the operator's.

## Checklist

- [x] A1 `a6g setup`; A2 the list and its place in the report
- [x] A3 a start checks first
- [x] B1 the panel; B2 put on; B3 take off; B4 move the lead; B5 each Mac's subscriptions; B6 a cap on one Mac
- [x] C1 stop; C2 by role; C3 the queue
- [x] D2 the rebase (it was there)
- [x] D1 `a6g clean`
- [x] D3 why nothing starts
- [x] E1 releasing; E2 the deploy; E3 names by stage; E4 backups
- [x] F1 the guide; F2 the scales (and `npm run looks`, a picture of each page)
- [x] F3 the pages
- [x] Docs, parity, changelog, version
- [x] An independent review, its findings fixed or answered

## Review

The first review (`bug-fixes-0.9.1.md`) covered part A, D1, E and F. B, C and D3 were built after it, and read by three people
who hadn't written them (2026-12-25): one the site's half, one the Mac's, and one what had been changed for those two. Nobody
found a way to two leads, or an ask carried out by another Mac than the one it was for, or without a signature. What they
found, and what became of it:

| #   | Found                                                                                                                                                                 | What became of it                                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | What was asked of a Mac couldn't be taken back or cleared, and a Mac that's gone for good stayed on the list                                                          | built: withdraw, clear, and taking it off with a code or `a6g unregister <team> --machine <name>`                                                                                                     |
| T2  | Whoever asked heard nothing when it wasn't done                                                                                                                       | built: an email when a Mac can't do it, stops, or never answers                                                                                                                                       |
| T3  | An ask that was over could be carried out again by whoever can write to the team's store                                                                              | fixed: the Mac keeps what it did with each (`lib/asks-taken.ts`)                                                                                                                                      |
| T4  | A Mac that had the lead but hadn't finished taking over could leave, and the team was without one                                                                     | fixed: it can't leave, and goes on taking over                                                                                                                                                        |
| T5  | Naming the lead changed the checkout beside a merge, and rules that couldn't be pushed held up every merge after                                                      | fixed: it takes its turn with the merges, and the checkout takes the change in only once the remote has it. The planner's commits meanwhile stay, and a process that ends at any line is gone on with |
| T6  | A Mac could be made the lead only after changing the rules by hand                                                                                                    | built: the lead puts it in them. Where the team merges through its host, the Mac takes in that change alone, and any other waits for its operator as before                                           |
| T7  | An ask withdrawn while the lead waited for its turn was carried out all the same                                                                                      | fixed: looked at again once its turn comes, and before the push                                                                                                                                       |
| T8  | A last word that the store was away for turned a finished ask into a refused one                                                                                      | fixed: it's said again at the next look                                                                                                                                                               |
| T9  | A clone cut short was taken for a whole one                                                                                                                           | fixed: it's put in place once it's whole, for a start too                                                                                                                                             |
| T10 | A Mac's own limit was lost under its new name until its use was counted again, and offered for factories that don't hold to one                                       | fixed                                                                                                                                                                                                 |
| T11 | A deleted team's other Macs went on, and nobody was told                                                                                                              | fixed: each is asked to leave, and one that can't be asked is named                                                                                                                                   |
| T12 | A branch that another Mac had taken further kept anybody from being made the lead                                                                                     | fixed                                                                                                                                                                                                 |
| T13 | The one that led first couldn't be put back on the team once it had left                                                                                              | fixed: the lease says who leads, at `a6g register` too                                                                                                                                                |
| T14 | A member's link to the site counted as the team's Mac                                                                                                                 | fixed                                                                                                                                                                                                 |
| T15 | The site's database user may not remove a Mac's record, so taking one off the list would have failed on the live site only (found while going over the release steps) | fixed: the grant is in `web/README.md` and `docs/releasing.md`, and without it the page says so, with the command for a terminal                                                                      |

Decided by the operator (2026-12-26):

- What a Mac says of itself could hold a command, put there by somebody who can write to the team's store. It's still shown, as
  that Mac's error: the reason and what to do, with what it printed under Details and a line that it isn't advice. A
  command to be copied is shown only when the factory gives it.
- [ ] Right after this release: an ask to start a project leaves a record on the Mac of having been carried out, as these do
      (`lib/asks-taken.ts`), so a copied one isn't carried out twice. That was so in 0.9.0 too.

Not tried on real Macs: joining, leaving and leading have run over two stand-ins with a real store, git and signatures. CI needs
a push.
