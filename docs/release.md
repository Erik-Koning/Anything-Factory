# Getting the app to people

A team's app reaches people through your own commands. `.a6g/release.json` names them: how a preview is made and taken
down, how production is deployed and rolled back, how a backup is made and restored, and where what comes back is read.
They can be anything that runs from the repository (`scripts/preview.sh`), so any host works. A command you don't give is
a thing nobody does; the factory never guesses one.

The file is yours. No agent can write it, and the one committed on the integration branch is the one that counts.
`a6g check` says whether it holds up, and a team without one has none of this.

```json
{
  "$schema": "https://raw.githubusercontent.com/Erik-Koning/Anything-Factory/main/schema/release.schema.json",
  "preview": {
    "make": "scripts/preview.sh up",
    "remove": "scripts/preview.sh down",
    "health": "/health",
    "shows": "/version",
    "secrets": ["PREVIEW_TOKEN"]
  }
}
```

## What a command is told

| Variable                                | What it holds                                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| `A6G_PLACE`                             | what to act on: a preview's name, `production`, or a rehearsal's throwaway place |
| `A6G_SHA`                               | the commit to put there                                                          |
| `A6G_TO_SHA`                            | for a rollback, the commit to go back to                                         |
| `A6G_BACKUP`                            | the file a backup is written to, and restored from                               |
| `A6G_BRANCH`, `A6G_TASK`, `A6G_RELEASE` | what it's for, where there is one                                                |

What the factory runs by itself runs in a throwaway copy of the commit. It reads nothing in your home folder but the tools
installed there, writes only in its copy, and has a time limit. Its environment is made for it: nothing of your shell, or
of the member whose work set it off, is in it.

It can reach the network, since that's what it's for. On a Mac it reaches nothing that already listens on this machine,
Docker included, except the ports you name: `"ports": [5432]` in `preview`, `backup` or `collect`.

**What this can't hold back:**

- On a Mac, any program can see what your other programs were started with, their environments included, and a preview runs
  a branch's code. So the factory never uses production's keys while a preview's commands run: a release stops them, and
  they start again after it. What you start yourself is up to you: keep a live key with `a6g release secret`, not
  exported in a shell or a dev server that stays open.
- On a Mac, something that starts listening after a preview began can be reached by it.
- On Linux, everything that listens on this machine can be reached, whatever `ports` says.
- Members who aren't in containers run as you. Whatever this machine keeps is within reach of one that goes looking.

With [`sandbox`](sandbox.md) on, members are in containers and there are no previews.

**Secrets** are named in the file and never written in it. `a6g release secret PREVIEW_TOKEN`, from your own terminal, takes
the value on standard input and seals it to this machine's key. No member's environment has it, and it's taken out of
anything a command prints.

## Previews

Previews are off until you unlock them: `"previews": "allow"` under `policies` in `team.json`. **Use made-up data only.** A
preview runs a branch nobody has approved yet, and its commands run without you: give it a key that opens nothing else.
The file refuses one that shares a secret's name with production or the backups, and a preview at production's address.
With the team's `sandbox` on they're refused in `team.json`, and so is going back a version for practice, which needs one.

With them unlocked, the factory's code:

- puts each branch in review up at the commit that was handed in, and moves it when another is;
- checks that it answers (`health`), and with `shows`, that it's that commit, before it says it's up;
- puts its address on the task, and in what the reviewer it starts is told. The reviewer waits for it, no longer than
  `timeLimitMin`;
- takes it down when the branch merges or is dropped, also on a team that's finished.

The scripts come from the integration branch, so a branch can't bring its own: the files the commands name, the npm and
make targets they run, and what those run in turn. Where that can't be told (`just up`), no preview is made, and
`a6g check` says so. One that fails is tried twice. Then the
planner hears, and you hear of one that can't be taken down, since it may cost money: `a6g release down <preview>` tries
again, and `--gone` strikes off one you took down yourself. Code tries again by itself once you change `preview`, its
scripts or a secret it names, and `a6g release preview <task>` tries now.

At most `most` are up at once (3 unless you say). `"cycle": true` keeps one of the last closed cycle too, which walkers and
the UX specialist look at: `a6g walk start <journey> … --preview <name>`.

`a6g release` lists what's up.

## Releases

Production is yours alone. The team prepares a release; nothing but `a6g release promote`, typed by you in a terminal, puts
one live. The guard refuses it to every member and to the factory's code, and the commands `production` and `backup` name
too; and the command itself refuses to run under a member, or without a keyboard to answer it.

```json
"production": {
  "name": "app.example.com",
  "deploy": "scripts/deploy.sh",
  "rollback": "scripts/deploy.sh back",
  "health": "https://app.example.com/health",
  "shows": "https://app.example.com/version",
  "migrations": ["^db/migrations/"],
  "watch": { "forMin": 10, "everySec": 15, "failures": 3 },
  "secrets": ["DEPLOY_TOKEN"]
}
```

1. **Prepared.** The planner, or a `releaser` if you add one (`"releaser": {}` in the team's roles), runs
   `a6g release prepare`. The record holds the commit, every finished task in it, the files that change the database and
   what shows it's ready, all read from git and the factory's own records.
2. **Ready.** `a6g release ready` adds the words for people. It refuses while a blocker is open or the end-to-end tests
   haven't passed on that commit, and where the database changes, until it says what happens to people's data if the
   release is taken back. You're told.
3. **Live, when you say so.** `a6g release promote r4` prints what will happen and to what: the commit it replaces, what
   people get, the database changes, the exact command, which of its scripts changed since you last agreed to them, and
   when it would be taken back. You type production's name to go ahead. Anything else does nothing. If the release, the
   file or what's live changed while you read, it says so and asks nothing of production.
4. **Watched.** Your deploy command runs in a fresh checkout of that commit, so it installs what it needs. Then `health` is
   asked every `everySec` seconds for `forMin` minutes. Closing the terminal stops nothing.
5. **Taken back by itself** if the deploy command fails, or `health` fails `failures` times in a row or a third of the time:
   `rollback` runs with `A6G_TO_SHA`, and what's there is checked again. You're told at once, and the cause is filed as a
   blocker, which holds the next release. `a6g release rollback` does the same by hand, also in the middle of a watch.
   If the same release goes wrong again after that was dealt with, it's a new blocker.

`health` is an address, or a command that exits 0. `shows` is an address whose answer holds the live commit; with it, a
release that never arrived isn't called live.

When nothing answers at all, the factory asks an address that isn't the app's (`production.watch.online`,
`https://api.anthropic.com` unless you say). If that doesn't answer either, this machine is offline: those looks count for
nothing, and nothing is taken back because your connection dropped.

- **The first time,** the factory doesn't know what's live: `a6g release promote r1 --from <commit>` says so. Without it there's
  nothing to go back to, and the confirmation says that.
- **Going back doesn't undo a database change** unless your command does.
- **On a team whose lead can change** ([administrators.md](administrators.md)), a release is taken back on the machine that
  put it live. `a6g release` on any of them says which that is. Only the lead puts one live. If that machine is gone,
  `a6g release rollback --to <commit>` on the lead does it
  ([administrators.md](administrators.md#a-second-machine-that-takes-over)).
  The machine that led before goes on with a watch it had begun. Previews it had up may stay there: nothing takes them down
  after it, so look at `a6g release` there, and `a6g release down <preview>`.
- **Secrets** come from your terminal's environment, then from the ones kept here. If this Mac restarts during a watch, the
  watch goes on, with only the kept ones. If the way back needs one that isn't kept, you're told, and it isn't tried
  without it. A deploy that was cut off isn't run again: you're told that what's there isn't known.

## What comes back

```json
"collect": { "run": "scripts/what-came-back.sh", "every": "15m", "secrets": ["ERRORS_TOKEN"] }
```

Your command prints what the live app has to say, one JSON object a line. It may print the same one again: each is counted
once, by its `id`.

```json
{ "kind": "error", "title": "TypeError: no total", "place": "src/total.ts:41", "at": "2026-01-02T10:00:00Z", "id": "evt-81" }
```

| Key        | What it is                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `kind`     | `error`, `uptime` (it was down), `support` (someone wrote) or `usage` (something about how it's used)     |
| `title`    | What happened, in a line                                                                                  |
| `body`     | More of it: a stack trace, the message                                                                    |
| `place`    | Where in the app: a file and line, or a page                                                              |
| `at`, `id` | When, and your service's own number for it                                                                |
| `count`    | How many it stands for; or `total`, how many there have been in all                                       |
| `group`    | Your service's number for the fault it's one of, if it groups them itself                                 |
| `release`  | The release (`r4`) or commit it came from, if it knows. Without it, the release that was live at the time |

- **Errors and outages** are grouped: the same thing with other numbers in it is one fault, with a count, tied to the
  release it began in. `a6g release fault` lists them. You're told of an outage at once.
- **A new fault** goes to a `responder`, if you add one (`"responder": {}` in the team's roles). It brings a test, the factory
  runs that test on the code as it is, and only one that fails for the reason it gives makes the task. Without a
  responder, or when nobody can show it, the fault is a bug in triage as it came.
- **One that comes again** after its fix is live is a new fault. Before that, it's counted on the old one.
- **Support and usage** become requests, which the planner screens like any other.
- **At most** 20 new errors, 20 outages and 20 requests are taken in an hour, and 60 of each in a day, however they come. More
  of a fault that's known always counts. What's left out is said, to you and in `a6g release`, and taken when it's printed
  again; a service's webhook comes only once.
- **500 at a time** are looked at, and the rest the next time. Every line that couldn't be taken is counted, with why.

**People's data.** Emails, phone and card numbers, street and internet addresses, birth dates, ids, tokens, passwords, what
follows a `?` in a link, and fields such as `customer_name` or `DB_PASSWORD` are taken out before anything is kept. It goes
by shape, so it misses some: "User Jane Doe not found" stays as it is. Have your command leave out who wrote what.

**Your agreement.** This command gets real keys and runs without you, so it runs as you last agreed to it: `a6g release trust`
shows it and what changed, and putting a release live agrees too. A member who changes the script changes nothing until
then. If it stops working you're told once, not every 15 minutes. It waits while a preview's commands run.

Until you've agreed, or while a secret it names isn't kept, its turn is put off and not failed: you're told once, `a6g check`
and `a6g release` name what's missing, and it runs as soon as you've seen to it. `a6g release collect` reads it now.

**While the team is paused,** what costs no member goes on, since your app is still in use: errors and outages are read,
filed and told to you, and previews are taken down on time. Nobody is started, nothing is deployed, and no preview is
made. On a team that's finished the same goes on, and the practice below too.

## Practice

```json
"backup": {
  "make": "scripts/db.sh dump",
  "restore": "scripts/db.sh load",
  "check": "scripts/db.sh look",
  "remove": "scripts/db.sh drop",
  "secrets": ["DB_ADMIN_URL"]
},
"rehearse": { "restore": "week", "rollback": "week" }
```

A backup nobody has restored, and a way back nobody has taken, may not work. Code tries both on a schedule (`day`, `week`, or
like `12h`):

- **Restoring a backup.** `make` writes production's backup to `$A6G_BACKUP`. `restore` loads it into the throwaway place
  `$A6G_PLACE` names, `check` looks at it there and exits 0 when it's whole, its last line saying what's there, and
  `remove` throws the place away. Real data is in that file, so it's in a folder only you can read, gone when the job
  ends, or within a minute if the job dies. Like `collect`, these run as you last agreed to them (`a6g release trust`). Have `restore` refuse any place that
  isn't a `rehearsal-…`.
- **Going back a version.** On a preview, never the live app: the version that's live is put up, then the newest, then
  `preview.rollback` goes back, and `preview.shows` has to say so.

You're told when one stops working. The turn waits for your agreement and your secrets as `collect` does.
`a6g release rehearse restore`, or `rollback`, does it now: after you've mended a script, say.

**A throwaway place that's still there** holds a copy of your live data. If the job died, or `remove` failed, the machine that
made it runs `remove` again within a minute and then each hour, also when it no longer leads the team, and tells you once.
`a6g release down rehearsal-…` tries now, and `--gone` strikes off one you removed yourself.

## Seeing how it stands

- **`a6g release`** lists the releases, the previews, what waits for you and what a rehearsal left.
- **`a6g status`**, and `wrong` in `a6g status --json`, say it by name, on a paused team too: `release` (what's live went wrong, a
  preview or a rehearsal's place can't be taken down, reading or practising doesn't work or waits for you) and `faults` (your
  live app went wrong in the last day in a way whose task isn't closed).
- **The team's page on the web app** has a Releases panel, only to read: what's live and since when, the last five releases,
  the previews with their addresses, what's still open of what goes wrong, and the last rehearsals. It's as the lead last
  reported it. A team without a `release.json` has no such panel.

### What the app checklist sees

With an [app checklist](ready.md), each of these keeps its line's evidence, with the date and the commit:

| Line         | Written when                                                           |
| ------------ | ---------------------------------------------------------------------- |
| `backups`    | a rehearsal restored one, or couldn't                                  |
| `rollback`   | a rehearsal went back a version, or a release was taken back           |
| `errors`     | what came back was read, and it has held an error                      |
| `monitoring` | you were told of an outage                                             |
| `releases`   | a release stayed well, or didn't. Not on the list yet: add it as below |
| `previews`   | a branch was put up and answered. Not on the list yet: the same        |

```json
"lines": {
  "releases": { "group": "runs", "title": "The last release stayed well", "proof": "evidence", "days": 60 },
  "previews": { "group": "works", "title": "Changes are looked at before they're merged", "proof": "evidence", "days": 30 }
}
```

## Feature flags

Work can be merged before people should see it, behind a flag. Start the list yourself, in `.a6g/flags.json`:

```json
{ "$schema": "https://raw.githubusercontent.com/Erik-Koning/Anything-Factory/main/schema/flags.schema.json", "flags": {} }
```

From then on the team's rules say how flags are used, and whoever builds behind one lists it on the same branch:

```json
"new-checkout": { "task": "12", "hides": "the new checkout", "until": "2027-02-01" }
```

- `until` is the day it must be gone, 180 days ahead at most. The merge queue refuses a list that doesn't read or promises
  more, and a branch that takes the list away.
- Once a day, code files a chore for each flag past its day, naming the files it's in. One chore for each day it was
  promised by.
- How your app reads a flag is your app's. There's no flag service here.
