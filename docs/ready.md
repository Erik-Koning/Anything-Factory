# Is the app finished?

A week after one team had tests for every journey, someone walked through the app as each kind of user and it led to 86
fixes. So "finished" is worked out from evidence here, and never said. Everything on this page is **off until you add
`.a6g/app.json`**. A team without one works as it always has.

## The checklist: `.a6g/app.json`

`a6g ready --init` starts the file. It's yours: no agent can write it. It says what kind of app this is, the level you
aim for, and only what differs from the lines in `templates/app.json`.

```json
{
  "kind": "web-app",
  "level": "launch",
  "finish": "launch",
  "licences": { "allow": ["a-package-someone-read"] },
  "lines": {
    "languages": { "leftOut": "English only until next year" },
    "load-test": { "check": "npm run load", "days": 30 },
    "terms": { "signed": { "by": "A. Lawyer", "on": "2026-12-01", "what": "fine for Canada" } },
    "prices": { "group": "works", "title": "Prices match the till", "check": "node scripts/prices.ts" }
  }
}
```

| Key              | What it says                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `kind`           | `web-app` (people sign in), `site` (pages anyone reads) or `api` (no pages). It picks the lines the checklist starts with          |
| `level`          | `preview`: safe to show. `launch`: safe for the public. `enterprise`: a buyer's review would pass. Each holds the ones before it   |
| `finish`         | The level `a6g finish` and `a6g complete` hold. Left out, the finish line is as it was                                             |
| `licences.allow` | Packages whose licence someone has read                                                                                            |
| `walks`          | `{}` turns walks on (below). `share` is the most they may take of the team's spend, in percent: 10 unless you say                  |
| `data`           | Commands a walker may read the app's own data with, by name: `{ "orders": { "run": "…", "says": "every order and its total" } }`   |
| `phoneSafari`    | `true`: the end-to-end suite has to run in Safari on a phone too                                                                   |
| `budgets`        | What every page is held to: `weightKb` (what it may download) and `responseMs` (how long its answer may take), either or both      |
| `lines.<name>`   | A line to change: `leftOut` (the reason it doesn't apply), `level`, `days` (how long its evidence holds), `check`, `signed`        |
| a new name       | A line of your own: `group`, `title`, and a `check`, or `proof`: `task`, `person` or `evidence`. Without either, it's its own task |

A setting nothing acts on is refused, and `a6g check` lists every problem in the file.

## Where a line stands: `a6g ready`

`a6g ready [<team>] [--level …] [--json]` shows every line of the eight groups: works, safe, fast, usable, runs, lawful,
operable, learning. It exits 0 only when each is shown, or left out with a reason.

- **Shown:** something the factory recorded says so, with when and at which commit.
- **Open:** nothing shows it yet. It says what's missing and what it takes.
- **Stale:** it was shown, but the code has changed since, or it's older than the line allows.
- **A person:** only someone's word can show it, a lawyer's mostly. You put it in the file, under `signed`.

Nobody marks a line done. Each has one source:

| Source                          | What it reads                                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------- |
| `journeys` `access`             | The newest run of the end-to-end suite                                                   |
| `walks` `states`                | The records of the walks (below)                                                         |
| `criteria` `asserts`            | The tests: one tagged for each criterion, and an assertion in each (below)               |
| `phone-safari` `weight`         | The suite's run in that project, and the page checks' measures                           |
| `pages` `ux`                    | The page checks, and the UX specialist's verdicts, on each page's current source         |
| `findings` `task`               | The task graph. A line someone builds is shown by its own task, reviewed and merged      |
| `sweep`                         | The security reviewer's sweep (`a6g verdict sweep app …`), until a security path changes |
| `packages` `licences` `secrets` | The package audit, the lockfiles, and the files at the head                              |
| `check`                         | A command you registered. `a6g ready --check` runs it and records what it showed         |
| `evidence`                      | A record one of the factory's own commands wrote (below)                                 |
| `person`                        | Your word, in the file                                                                   |

The planner files the open lines with `a6g ready --file`. Each becomes a proposal once, and goes through scoring and
approval like any other. A line you turned down isn't filed again. One that was shown and has gone stale is, once its last
task is closed.

## Walks

A spec shows that what was built still works. A walk shows whether a person gets there: a `walker` gets a person to be,
something they want and a phone or a desktop, and only the running app. It never sees the code, the specs or the
documents, and the guard holds it to that.

To turn them on, add `"walker": {}` to `roles` in `team.json` and `"walks": {}` to `.a6g/app.json`, then
`a6g register`. From then on:

- **A journey closes on its specs and two clean walks in a row,** by different people or on different devices. Clean means
  nothing blocker or major was found. A new major finding under the journey starts the count again, and so does new work
  under it: someone has to walk what merged last.
- **The factory writes the record,** not the walker: the commit, the time, each page it looked at (as it comes, slow,
  offline, failing) with a picture, the data it compared, its steps, and every finding it filed. They're in
  `.a6g/run/state/walks/`, and the pictures in `.a6g/run/shots/walks/`.
- **Walks take at most 10% of what the team spends** over 30 days, or your `share`. Past it, none start.
- **The planner starts them,** or code does where your map gives it the "Walk the journey" hand-off, as `flow` does
  (`docs/team.md`): one at a time, after the audit, a phone then a desktop. The planner hears when a walker ends twice
  without a record, or when walks have taken their share.
- `a6g walk status [<team>]` says what each journey still needs, and what walks have cost.

Where [journeys are whole](team.md#whole-journeys), leave `walks` out: each journey has a panel of its own, walkers first,
and `a6g check` refuses both. The `walked` line is shown once every journey's panel has passed it, and `states` by a
passing test of each state in its record.

A command under `data` runs in the team's checkout with what the walker adds after it, so give it one that only reads.

## Tests that show what was asked for

A task can say what must be true for it to be done, one thing a test can show each:

```sh
a6g task add "Refund an order" --criterion "a refund over the total is refused" --criterion "the customer is told by email"
```

`a6g task show` lists them with their tags, `@criterion-<task>-<n>`. A test shows one by carrying its tag, in the end-to-end
suite (where it has to pass in the newest run) or in a unit test's title (which the gate runs before every merge).

With an `app.json`, `a6g harness check` also says:

- **which criteria have no test,** which come as test work;
- **which of the suite's tests assert nothing.** They pass whatever the app does, so they fail the check. It follows
  helpers by name; a wait that fails when nothing comes (`waitForURL`) counts as an assertion, `expect(true)` doesn't;
- **that there's no Safari on a phone,** where `phoneSafari` asks for one: a project in the suite's configuration such as
  `{ name: "phone-safari", use: { ...devices["iPhone 15"] } }`, with its browser installed (`npx playwright install webkit`).

`a6g pages run` measures each page too: what it downloads, at its heaviest size, and how long the server takes to
answer, the middle one of its views. It reports both, and a page fails only over one of your `budgets`. A development
server sends more and answers slower than the real thing, so set budgets for the app as the team runs it.

## Prototypes and groups

Two ways to shape work. The commands work on any team with a task graph. The planner's instructions speak of them only where
there's an `.a6g/app.json`, since a team that turned nothing on reads exactly what it did before; elsewhere, ask it for one.

**Prototypes** are for a big bet nobody can judge on paper. `a6g task prototype <id> want --why "…"` holds the task from
claims and asks for three throwaway versions (`--versions`, 2 to 5). Once the task is approved, a builder makes each:

```bash
a6g task prototype 12 start --idea "a map instead of a list"      # gives the version its number and its branch
a6g task prototype 12 done 1 --see "npm start, then /map" --walk steps.txt
```

`steps.txt` is what the builder met going through it as the person it's for, a line each: what they did -> what they
saw. `a6g task show 12` has every version, its branch, how to see it and its walk. When they're in, the planner raises
them as a question, and **which one is built is yours to say**, whatever the working agreement leaves to the team:
answer the question, or `a6g task prototype 12 pick 2 --why "…"` (or `pick none`). The planner can write down only an
answer you gave after the versions came in.

What you picked is then built properly, on the task's own branch. The versions never merge: the merge queue refuses
their branches and any branch that holds their commits, and nobody reviews them.

**Groups** save a branch and a review for each of several small findings in the same place:
`a6g task group <lead> <id> <id>` (at most five). They must be findings (bug, UX, test) that are approved, size S, not
begun, no blockers, sharing an area or files with the lead, and nothing to do with security or a critical path. A
builder claims the lead and names each one in the commit that does it ("#14: …"), one review covers the branch, and the
merge closes each that a commit names, with its own history; one nobody named is open again. Turn the lead down and the others are free again; `a6g task group <id> off` takes a group apart, or one task out of it, until it's
begun.

## Evidence files

Some lines can't be shown by the repository: a backup that was restored, a rollback that was tried, a load test, what
the app costs. For those the checklist reads one file a line, `.a6g/run/state/evidence/<line>.json`:

```json
{
  "line": "backups",
  "ok": true,
  "what": "restored last night's backup into a copy: 14 tables, 20,113 records, all there",
  "at": "2026-12-01T03:12:00.000Z",
  "commit": null,
  "by": "a6g backup",
  "detail": "optional: the last it said",
  "link": "optional: where to see more"
}
```

- **Only the factory's code writes one**, with `writeEvidence` in `lib/evidence.ts`, after it did the thing itself. The
  guard refuses the folder to every agent, and no command takes an agent's word for a line.
- `ok: false` is evidence too: it leaves the line open and says why.
- `commit` is the full id when the code has a say in it (a load test), and the line goes stale when the code changes.
  It's `null` when it doesn't (a bill), and only its age counts.
- `by` is `"check"` for a registered check, with the command in `check`: change the command and it has to run again.

The factory writes `errors` and `monitoring` once a real one has come back, and `rollback` when a release was taken back or a
rehearsal went back a version, and `backups` when a rehearsal restored one ([Getting the app to people](release.md)).
These stay open until you register a `check`: `headers`, `load-test`, `slow-queries`, `migrations`, `cost`, `usage`, `unused`.
Building one doesn't close it, so the task it's filed as says what does: the command, and that only you can register it.
