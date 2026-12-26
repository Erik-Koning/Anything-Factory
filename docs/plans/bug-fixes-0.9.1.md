# Plan: the faults found after 0.9.0

Status: in progress (2026-12-25). Five separate looks at 0.9.0 (the code, a live team's records, the site, CI and the
deployment) were merged into one list, and every item on it was checked again here before it got a place. The features
the same looks asked for are in [several-macs.md](several-macs.md), built after this. Both go out together, as 0.10.0.

**How each is fixed:** a test that fails first, for the reason given; then the fix; then the whole suite. An item that
can't be made to fail is dropped, and says so in Review.

## Verdicts

"Seen" is how it was confirmed: run (the code was asked), read (the path was read end to end), live (a running team or
the deployment shows it).

### E. A team that stops moving

| #   | What goes wrong                                                                                                                                                                                 | Seen       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| E1  | A task whose tries are used up keeps its place in line, so nothing behind it starts, for as long as the planner does nothing (`lib/dispatcher.ts` `begun`, `lib/dispatch.ts` `nexts`)           | live, read |
| E2  | A merge refused because the branch touches files outside its lane, or a file a live branch has too, leaves the task in review: nobody is told to fix it (`lib/commands/merge.ts`)               | live, read |
| E3  | Several members start in one minute, each on the load average from before the last one, so a busy Mac goes far past its limit (`lib/load.ts`)                                                   | live, read |
| E4  | A start held back by this Mac's load or a subscription is handed to the planner as if it had failed, which then starts it past the limit or spends a turn on nothing (`lib/dispatch.ts` `late`) | read       |
| E5  | While Claude's API is down or a login is refused, each member that dies counts as a failed try at its task, and two use the task up                                                             | live       |
| E6  | The operator hears when a planner can't be started, and not when every turn it takes fails (`lib/commands/watchdog.ts`)                                                                         | read       |
| E7  | A finished worktree whose work was merged by rebase is reported as holding commits no branch has (`workIn`)                                                                                     | live, read |
| E8  | `a6g gate` has no limit and doesn't say it's stuck: a check that hangs holds the gate for everyone (`lib/commands/tools.ts`)                                                                    | read       |
| E9  | An old server left on the environment's port answers the health check for the new one, so members test yesterday's app                                                                          | live       |
| E10 | A task can be given to a role whose lane forbids the files it names, which shows only when the merge is refused                                                                                 | live       |
| E11 | `a6g dispatch report` says "In shadow, nothing recorded" of a team whose hand-offs are on                                                                                                       | run        |

### G. The guard

| #   | What goes wrong                                                                                                               | Seen |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ---- |
| G1  | `pnpm exec playwright test -g '…'` is refused as a global install                                                             | run  |
| G2  | `wrangler d1 … --local`, a database in a file here, is refused as a deploy                                                    | run  |
| G3  | `curl http://localhost:$PORT/…` is refused as leaving this machine: the host is written out, and only the port or path varies | run  |
| G4  | Cloudflare's own `cf` deploys, and sets secrets, past the deploy rule                                                         | run  |
| G5  | T3 Code's own tool for closing a preview is refused to the member that opened it                                              | read |

Left alone: a long address or one with a long query is refused by design (it could carry data out), and the refusal
says what to do.

### M. A Mac's name, and more than one Mac

| #   | What goes wrong                                                                                                                                                                                                                                                            | Seen       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| M1  | Renaming a Mac (an ordinary first `a6g connect app` asks for a name, and that can be a rename) counts the day's spend twice, strips its members of their claims, and leaves a team that names it as lead with none (`connect.ts`, `usage.ts`, `tasks/model.ts`, `lead.ts`) | live, read |
| M2  | Two Macs with one name aren't noticed: they overwrite each other's spend, and both are the lead                                                                                                                                                                            | read       |
| M3  | A team that names no lead, which is every team started from the site, is led by every Mac it's registered on                                                                                                                                                               | read       |
| M4  | With the lead off, a worker goes on starting builders past the team's budget (`watchdog.ts` `fillWorkerSlots`)                                                                                                                                                             | read       |
| M5  | A Mac that takes over the lead replays the site's old choices of subscription over its own, and never hears of those made at the old lead's terminal (`takeover.ts`, `holds.ts`)                                                                                           | read       |
| M6  | Two logins that share a name on two Macs are added up as one subscription, and one only a worker has is measured by the lead's week                                                                                                                                        | read       |
| M7  | `a6g task migrate`: without a connection to the database it says the tasks are in MongoDB already or asks for a pause first; a copy that stopped half way can't be tried again; the site leaves out steps                                                                  | read       |

### S. Subscriptions and money

| #   | What goes wrong                                                                                                                                                                              | Seen       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | Claude turning a session away at a subscription's own limit is only logged, so members go on failing on it until a later reading shows 100% (`watchdog.ts` `noteLimitHits`)                  | live, read |
| S2  | Readings that fail say nothing of why and only reach a log; after the week resets, a subscription nobody can read counts as open, whatever limit the operator set on it (`subscriptions.ts`) | live, read |
| S3  | The site's budget form drops the limits on single subscriptions when the unit changes or the budget is cleared, and doesn't say so (`web/server/factory.ts`)                                 | read       |
| S4  | `/new` doesn't say that a percent budget holds nothing until the subscription's week has been measured                                                                                       | read       |

### P. Starting a project from the site

| #   | What goes wrong                                                                                                                                                                                     | Seen |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| P1  | A start finished by hand loses its budget and working agreement, and after setup its subscriptions and "wait for me" too: the commands the site gives don't carry them (`lib/commands/projects.ts`) | read |
| P2  | A stop between registering and the budget leaves a team with no limit; the command to carry on is then refused as "already runs a team", and the site hides the card                                | read |
| P3  | "Ask again" picks another repository once the first try made its checkout, with no word of it (`start-form.tsx`, `orders.ts` `offeredRepos`)                                                        | read |
| P4  | The form can move to another Mac by itself and keep "I trust this code"; after a relink it says a Mac was swapped for itself                                                                        | read |
| P5  | A new Mac set up by the site's own steps never gets the watchdog, so it takes an ask and never picks it up                                                                                          | read |
| P6  | A Mac with no connection to MongoDB is offered as ready, and so is one whose T3 Code is down or whose subscription is closed or signed out                                                          | read |
| P7  | Linking a Mac again strands its asks (each link is a new id), linking it to another account leaves a dead entry and carries the permission to start projects over, and unlinking withdraws nothing  | read |
| P8  | A start whose Mac dies stays "under way" for good, and holds its name and one of three places                                                                                                       | read |
| P9  | A process id used again after a restart holds a Mac's starts (`orders.ts` `orderRunning`)                                                                                                           | read |
| P10 | Setup runs on the first subscription chosen, open or not                                                                                                                                            | read |
| P11 | `~/documents` gets past the refusal of `~/Documents` on a disk that ignores case                                                                                                                    | read |
| P12 | The new steps connect the database first, which settles the Mac's name before the question about it                                                                                                 | read |
| P13 | Setting a secret records the ask before the secret: when the second write fails, a retry is refused for up to an hour (`web/server/secrets.ts`)                                                     | read |
| P14 | A new repository that stopped before its first commit can't be asked for again; the wait is said to be five minutes and is one                                                                      | read |

### C. Checks, deployment and papers

| #   | What goes wrong                                                                                                                                                                                                                              | Seen |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| C1  | CI skips every test that drives a browser or a container: the tests look for the browser where a Mac keeps it, and the image is never pulled                                                                                                 | live |
| C2  | CI never builds the web app, or runs its browser tests; both have broken a deploy                                                                                                                                                            | live |
| C3  | A production deploy without `A6G_WEB_ALERTS` removes the uptime alarm, and the documented command leaves it out                                                                                                                              | live |
| C4  | The tests hand whoever runs them's keys to what they start                                                                                                                                                                                   | run  |
| C5  | Opus roles run on Opus 5.5; Opus 5.6 is the same price, and a team that names it today isn't billed for it in its budget, since it has no price here. The same goes for Sonnet 5.6                                                           | run  |
| C6  | Papers that say what the code no longer does: README (pauses and budgets signed; the database grants to delete a team's records), `complete-factory.md`, `before-selling.md`, `web-app.md`, `run-from-the-site.md`, the Helm chart's version | read |

## Not faults

- **Starting projects is turned on at the Mac's own terminal, never from the site.** By design: a site that was broken
  into could otherwise start teams on any linked Mac.
- **One projects folder per Mac**, outside Documents, Desktop and Downloads. macOS guards those from the watchdog.
- **A long address is refused** (above).
- **Two factory homes on one Mac share one link.** Known since 0.8.0; only a lab has two.
- **"How a second Mac joins has no plan", "a start under way can't be cancelled", "no budget per Mac":** missing
  features, not faults. They're in [several-macs.md](several-macs.md).
- **Connections proven only against stand-ins, the bench never run, whole journeys below its bar, the licence:** each
  needs an account, money or a decision of the operator's. Nothing here waits on them.

## How the hard ones are fixed

**M1, a Mac's name.** The Mac gets an id that never changes (`~/.a6g/machine.json` `id`), and remembers the names it had
(`formerly`). What's keyed by name keeps its key, and every place that asks "is this me?" asks one function
(`isThisMachine`), true of its name and of its former ones. So a claim, a lease or a `tasks.lead` under the old name is
still this Mac's, at once and with nothing to move. A day's spend published under the new name replaces the same day
under a former one. A rename says first which teams it touches, and is refused where another Mac has the name.

**M2 and M3, who's on a team.** The shared store gets one record per Mac and team, by the Mac's id: its name and former
names, its part (lead or worker), its version and when it was last here (collection `machines`; only Macs read and
write it, so the site's database user needs nothing new). Register, start and a rename read it: a second Mac with the
name, or a second lead, is refused in words that say what to do. `a6g init` doesn't name the lead in `team.json`, as
first planned: that's also what turns a team to several Macs, which push at every submit and merge, and the start form
promises less. The first Mac to register is the lead on record, and a second one is told how to join it.

**E5, an outage.** A member that ended on the API's own error (not reachable, overloaded, a login refused) isn't a try.
Two of those within ten minutes hold every start on that subscription, with the reason on the board, and one start
tries it again after five minutes, then ten, then twenty. The operator hears once when it's lasted a quarter of an
hour, and once when it's over.

**P1 and P2, what the form chose.** Everything the ask chose is recorded before the team is registered, and the one
command the site ever gives is `a6g projects start <team>`, which carries on from where the start stopped, a registered
team too.

**P7, a link made again.** The Mac sends its id when it links. The same Mac linked again to the same account keeps its
entry; linked to another, the old entry goes and the permission is asked for again.

## Checklist

- [x] E1 to E11
- [x] G1 to G5
- [x] M1 to M7
- [x] S1 to S4
- [x] P1 to P14
- [x] C1 to C6
- [ ] The factory's whole suite, the web app's unit, integration and browser tests, all green
- [ ] An independent review of the whole change, its findings fixed or answered

## Review

Two people who hadn't written any of it read the whole change (2026-12-25), one the Macs' half and one the site's, and ran
what they doubted. Nobody found a hole in who may do what on the site. What they found, and what became of it:

| #   | Found                                                                                                                                 | What became of it                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | A member that ends on a rate limit was started again without end (E5 took it for no try, and nothing held it)                         | fixed: every end that isn't a try holds the next start, and a test goes over every kind there is                                                                                                                     |
| R2  | G3 let a port in a variable carry another host                                                                                        | fixed: a port in a variable passes when the command itself gives it digits, or when it's one the factory sets and the command leaves alone. A bare `$PORT` that nothing defines is refused again, with what to write |
| R3  | A worker's spend from before the upgrade stayed on the lead's subscription                                                            | fixed                                                                                                                                                                                                                |
| R4  | `a6g env` refused an app served from another worktree of the team's own                                                               | fixed: any worktree of the team's repository is its own, but a member's                                                                                                                                              |
| R5  | A worker Mac doesn't look at its own load before it starts members                                                                    | fixed: it looks before each start                                                                                                                                                                                    |
| R6  | A lead renamed under 0.9.0 leaves a team with none, and nothing says so                                                               | fixed: `a6g status` and `a6g doctor` say it, with what to do                                                                                                                                                         |
| R7  | The gate's new limit wasn't in the changelog                                                                                          | said                                                                                                                                                                                                                 |
| R8  | A production deploy without its address wasn't refused, the papers gave `dev` production's, and nothing noticed the wrong account     | fixed: the script asks AWS which address each stage has, and refuses to take one away                                                                                                                                |
| R9  | `npm run deploy production --look`, with no `--`, deployed                                                                            | fixed: it looks                                                                                                                                                                                                      |
| R10 | A Mac whose git name comes from an included file couldn't start a project                                                             | fixed: asked as a new repository would. One set for some folders only can't be known beforehand, so it's said and stops nothing                                                                                      |
| R11 | Asked again with another answer on the stack, or another title, the first one stood                                                   | fixed                                                                                                                                                                                                                |
| R12 | An older Mac that says its watchdog or T3 Code is missing was offered as ready                                                        | fixed                                                                                                                                                                                                                |
| R13 | A start cleared while its process lived let a second one begin                                                                        | fixed                                                                                                                                                                                                                |
| R14 | One moment off the network made a Mac "can't see an ask" for five minutes                                                             | fixed: asked twice, and the form says why. If a person's only Mac does go away, the form still gives way to the steps, with what was typed                                                                           |
| R15 | A command shown to be copied came from the task database as it was written there                                                      | fixed: shown only when the whole of it is one the factory gives, for that team and its folder                                                                                                                        |
| R16 | On a Mac where version 2 of `aws` sits beside an older Node, putting its folder first broke the deploy itself (found while fixing R8) | fixed: the script finds the right `aws` by itself                                                                                                                                                                    |
