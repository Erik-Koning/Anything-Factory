# `.a6g/team.json` reference

A team's rules, in its checkout. Every part of the factory reads this file through one loader (`lib/config.ts`),
which fills in the defaults below and refuses a file with problems (`a6g check` lists them): a value of the wrong
type, a duration it can't read, a pattern that isn't a valid regular expression. An unknown key, at any level (a
typo such as `watchdog.tickevery`, or a `$comment`), is only a warning, and is ignored: saving one into a running
team's rules doesn't stop it. Agents can't change the file; the guard reads the team checkout's copy, never a
branch's. Editors can validate it with `schema/team.schema.json` (the `$schema` key), which checks the same things,
except what needs two keys at once (an integration branch that's protected, two pages with the same id), and flags
unknown keys where the loader only warns.

Durations are written `45m`, `6h`, `2d` (spaces around them are fine), or as a number of minutes. A command the
team may leave out (`finish`, `afterMerge`, `gate.full`, `environment.script`, …) is none when it's `null` or `""`.
`a6g config explain <setting>` says what one is on a team, which layer set it (the factory's default, a pack, your
organisation or the team's own file) and what else it can be: `a6g config explain approval.mode`, or
`a6g config explain handoffs.merge.by` for the map of hand-offs. `a6g config` lists what the team's own files set.

## A minimal team

```json
{
  "$schema": "https://raw.githubusercontent.com/Erik-Koning/Anything-Factory/main/schema/team.schema.json",
  "name": "shop-redesign",
  "owner": "you@example.com",
  "branch": "a6g/next",
  "roles": { "planner": {}, "builder": { "limit": 2 }, "reviewer": { "limit": 1 } },
  "gate": { "full": ".a6g/adapters/gate.sh", "quick": ".a6g/adapters/gate.sh --quick" },
  "finish": "pnpm test"
}
```

## Keys

**Identity**

| Key       | Default                    | Meaning                                                                                                                                                                              |
| --------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`    | (required)                 | Lowercase letters, digits and dashes, up to 31 characters. Names the team in `a6g` commands, T3 instances (`a6g-<name>-<role>`) and `~/.a6g/runs/<name>`                             |
| `title`   | `name`                     | Shown in T3 Code, emails (`[<title>] …`) and prompts; `""` is the name too                                                                                                           |
| `owner`   | none                       | The operator's email: the only address the planner may write to                                                                                                                      |
| `factory` | the version `a6g init` ran | The Anything Factory version the team runs (`a6g versions`); `"dev"` for a linked source checkout. `a6g upgrade` moves it. Without one, the team runs whichever version registers it |

**Branches**

| Key                 | Default                                 | Meaning                                                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `branch`            | (required)                              | The integration branch, never one of `protectedBranches`. It changes only through `a6g merge` and the planner's own commits of its lane. The team's checkout stays on it, and `.a6g/` is committed there (`a6g check` says so)                                |
| `base`              | `"main"`                                | What the integration branch started from; page checks compare against it unless `pages.base` says otherwise                                                                                                                                                   |
| `protectedBranches` | `["main","master","production","prod"]` | Never pushed to or merged into by the team. `[]` protects none                                                                                                                                                                                                |
| `push`              | `null`                                  | `null` (or `false`) means nothing leaves the machine. Otherwise `{"remote": "origin", "branch": <branch>, "every": "6h"}`: only the planner pushes, only that branch, at most that often. `a6g init --push none\|branch\|pull-request` drafts it, to `origin` |
| `push.pullRequest`  | none                                    | `true` (into `base`) or a branch: after a push, the planner's `a6g pr` opens a pull request into it, or updates the open one, for you to merge. Needs a GitHub remote and `gh`; the `github` policy stays denied                                              |
| `branchPrefix`      | `"a6g"`                                 | Builders' default branch pattern `^<prefix>/b\d+-` (the number is the ticket); testers' `^<prefix>/t-`                                                                                                                                                        |

**The team**

| Key                      | Default                                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `board`                  | `"tasks"`                                  | `"tasks"` (or `"files"`, the same): the factory's task graph (`a6g task`), kept by the team's `tasks` store. `{"github": {"label": "a6g"}}`: GitHub issues with that label and `<label>:triage\|ready\|building\|review\|blocked\|question\|proposal`; the issues the planner opens also carry `A6G-Planner`, as its email subjects do (`[A6G-Planner] [<title>] …`), so you can filter what the team sends                                                                                               |
| `model`                  | each role's own default                    | The model for every role that names none of its own (`roles.<role>.model`): see [Models](#models)                                                                                                                                                                                                                                                                                                                                                                                                         |
| `operator.technical`     | `true`                                     | Whether you have a view on the platform, the stack and the architecture. `false`: the team never asks you about them. It chooses itself, the safer way each time (managed, mainstream, little to run, a cost with a ceiling), records each choice with its reason, and asks you only what the product should do, what it may cost, and what needs an account or a key of yours. The setup agent sets it from how you write and what you name, without asking; `a6g init --non-technical` says it outright |
| `operator.designCheckIn` | `false`; `true` in a new project's draft   | The team builds the foundation (the skeleton and the browser harness), writes the design down (`docs/architecture.md`: each choice, why, what else was weighed, what it costs to run, how it's changed later), then asks you to agree it, and builds no feature until you have: see [The design check-in](#the-design-check-in). Only with `operator.technical` true and a scaffolder on the team                                                                                                         |
| `ditto`                  | none                                       | Ditto, your own record of your taste and judgment, for the team to read: `{}` gives it to the planner and the innovator. `roles` names who reads it, and `notes: true` lets them record notes there, kept as coming from a secondary source. See [Ditto and thinking streams](#ditto-and-thinking-streams)                                                                                                                                                                                                |
| `roles`                  | planner, builder, reviewer                 | Which roles the team has, and each one's settings. See below                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `review.required`        | `["builder"]`, and `"scaffolder"` with one | Roles whose branches need a reviewer's approval of the exact commit                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `review.removedPattern`  | assertions, with a tester or scaffolder    | A regex; a branch that removes a line matching it needs a review whatever its role. A team with a tester gets one that finds assertions: `expect(…)`, `assert(…)` and `assert.equal(…)`, Python's `assert`, Rust's `assert!(…)`, xUnit's `assertEqual(…)` and `assertThat(…)`, `x.should.…`, and matchers such as `.toBe(…)` and `.toHaveURL(…)`; not `.toString(…)`, nor a helper such as `assertMainBranch(…)`. `null` turns it off                                                                     |
| `review.maxRounds`       | `3`                                        | Rounds of rework a task gets after review asks for changes; the next request for changes blocks it for the planner to split or decide                                                                                                                                                                                                                                                                                                                                                                     |
| `polishRounds`           | `1`                                        | Rounds of minor fixes per page or journey before the last audit (Article 9)                                                                                                                                                                                                                                                                                                                                                                                                                               |

**The task graph**

| Key                   | Default                                                                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`                | `"finish"`                                                             | `"finish"`: work until the finish line holds, then stop. `"cycles"`: keep building toward the direction, cycle after cycle (`a6g cycle close`), resting when nothing is left until a request or a task arrives. `a6g init --mode` sets it (the web app's start form does)                                                                                                                                                                                                                                                                                                           |
| `tasks.store`         | `"files"`                                                              | `"files"`: one JSON document per task in the run folder (`~/.a6g/runs/<team>/tasks/`). `"mongo"`: in MongoDB, shared by the team's machines (`a6g connect mongo` on each)                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tasks.database`      | `"a6g"`                                                                | The Mongo database; documents carry the team's name, so teams can share one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tasks.lead`          | none                                                                   | With Mongo: the always-on machine (its name from `a6g connect mongo --machine`) that runs the planner, the reviews and the merge queue; a machine name (lowercase letters, digits, dashes). It pushes the integration branch after every merge, whatever `push.every` says. Other machines register with `a6g register --worker` and run builders only. Name exactly one lead; with none, the first machine that registers the team leads it, and a second is refused. Needs `push`: code moves through the remote. Run `a6g register` again on each machine after changing `tasks` |
| `tasks.standby`       | none                                                                   | With a lead: the machines that may lead when it stops, by name. Each runs `a6g register` (add `--worker` and it builds meanwhile). Only one ever leads: it holds a lease in the store, and every merge and every write of the lead's asks for it at that moment, so a Mac that wakes up half way through a merge can't finish it once another took over. `a6g start <team> --take-over` on one of them makes it the lead                                                                                                                                                            |
| `tasks.takeOverAfter` | none                                                                   | How long after the lead was last heard from (its watchdog says so every minute) one of `tasks.standby` takes over by itself, and tells you: `"20m"`, at least `10m`. Left out, you're told after 15 minutes and take over by command                                                                                                                                                                                                                                                                                                                                                |
| `priorities.weights`  | pain 3; reach, revenue, wow, leverage 2; distribution, urgency, risk 1 | How the planner's 0–3 scores are weighed into a task's priority                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `journeys.whole`      | `false` (`true` from `a6g init --whole-journeys`)                      | A journey keeps a record of who is in it and every state it can be in, and closes once its panel has used the finished thing. See [Whole journeys](#whole-journeys). Needs `board: "tasks"`                                                                                                                                                                                                                                                                                                                                                                                         |
| `release.maxTasks`    | none                                                                   | Past this many merged tasks waiting for you to promote them, no new idea is started; fixes and what people asked for still are                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `approval.mode`       | `"thresholds"`                                                         | Who approves the planner's proposals: `"operator"` (you, with `a6g task approve` or `a6g serve`), `"thresholds"` (the approver up to `maxSize`; larger work escalated to you. A journey only groups tasks, so it needs no approval of its own), `"full"` (the approver alone). Without an approver role, every approval is yours. `a6g init --approval operator\|thresholds` sets it, thresholds with an approver and `maxSize` M                                                                                                                                                   |
| `approval.maxSize`    | `"M"`                                                                  | The largest size the approver approves in thresholds mode: `S`, `M`, `L` or `XL`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `approval.findings`   | `"planner"`                                                            | Who approves the bug, UX and test findings other members file: `"planner"` (they aren't its own), or `"approver"`, with the proposals                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `critical`            | `[]`                                                                   | Regexes over paths whose changes get the full review whatever their size; `a6g blast` and the task's record name the ones a change reaches                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `blast`               | left out                                                               | `"all"`: `a6g blast` follows imports in Python, Go, Ruby, Java, Kotlin, C#, PHP and Rust too, and not only in JavaScript and TypeScript                                                                                                                                                                                                                                                                                                                                                                                                                                             |

You needn't set `tasks.lead` yourself to put a second Mac on a team: ask for it on the team's page in the web app, and the
team's Mac names itself there, in a commit on the integration branch (the README, under Across machines).

**Checks and environment**

| Key                       | Default                       | Meaning                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gate.full`               | none                          | The checks CI runs. The merge queue runs it on every merged result                                                                                                                                                                                                                                      |
| `gate.quick`              | `gate.full`                   | What a builder or tester must pass before it may stop. `null` is `gate.full` too; `""` is none                                                                                                                                                                                                          |
| `gate.ci`                 | `[]`                          | With `merge.through`: checks of the host's own CI, by the names it shows, that must pass on the exact commit before it lands. `{"name", "app"}` or `{"name", "status": true}` for another program's (`docs/connections.md`)                                                                             |
| `gate.ciFiles`            | `[]`                          | More files those checks are made of, such as the scripts they run (regexes): a branch that changes one needs you                                                                                                                                                                                        |
| `gate.concurrency`        | `2`                           | How many gates run at once, across all worktrees (at least 1)                                                                                                                                                                                                                                           |
| `gate.timeLimit`          | `"2h"`                        | How long one gate may take. Past that it's ended with all it started, and says that it ran out of time: a gate that hangs would keep every merge waiting                                                                                                                                                |
| `gate.again`              | none                          | A second look at tests that failed in a merge's gate, so that one that failed by chance doesn't send the branch back: [A merge's gate](#a-merges-gate)                                                                                                                                                  |
| `gate.together`           | `1`                           | How many waiting branches one run of the gate may check: [A merge's gate](#a-merges-gate). Not with `merge.through`                                                                                                                                                                                     |
| `merge.through`           | `"local"`                     | `"github"` or `"gitlab"`: work that has passed every rule here lands as a pull request there (`docs/connections.md`). `local` merges on this machine                                                                                                                                                    |
| `merge.repo`              | from the remote               | The repository's path there, `owner/name`, where the remote's address doesn't say it                                                                                                                                                                                                                    |
| `merge.wait`              | `"1h"`                        | How long a merge waits for the host's checks and rules, 5m to 24h. One lands at a time, so the others wait behind it                                                                                                                                                                                    |
| `environment.script`      | none                          | The team's environment (`up`, `down`, `restart`, `reset`, `status`), run by `a6g env` from the team's checkout. `up`, `restart` and `reset` are refused while another project's app, or a member's, answers locally at an address in `environment.health`, and one that a restart left running is named |
| `environment.health`      | `[]`                          | `http://` or `https://` URLs the watchdog checks; `any:<url>` accepts any HTTP answer. When one is down, it tells the planner                                                                                                                                                                           |
| `environment.needsDocker` | `false`                       | The team runs on one Docker engine, chosen by `a6g register` (`--docker <context>`); the watchdog starts that one when it's down                                                                                                                                                                        |
| `environment.perBranch`   | none                          | An environment of a branch's own, on request, with a copy of the database and its migrations run on the copy: [branch-environments.md](branch-environments.md)                                                                                                                                          |
| `afterMerge`              | none                          | Run after each merge, under the app lock, with `BEFORE`, `AFTER` and `A6G_LIGHT`. Lines starting with `after:`, `journeys:` or `pages:` go into the merge's report                                                                                                                                      |
| `finish`                  | none                          | The finish line: a command that exits 0 only when the work is done                                                                                                                                                                                                                                      |
| `progress`                | `finish` with `done`→`status` | Where the work stands, for `a6g progress`. `null` is the default too; `""` is none                                                                                                                                                                                                                      |
| `pages`                   | none                          | For `a6g pages` (see below); required when `finish` runs `a6g pages done`                                                                                                                                                                                                                               |
| `worktreeSetup`           | none                          | Run by T3 Code in every new member worktree (install dependencies)                                                                                                                                                                                                                                      |

### A merge's gate

One branch merges at a time, and `gate.full` runs on each merged result. A merge that waits keeps its place for as long as
the line moves: it's dropped only when one merge has held the lock for two hours. Two settings shorten the wait. Both are off
until you set them.

**`gate.again`: a second look at what failed.** A test that fails by chance sends a finished branch back to be queued again.
With this set, the tests that failed run once more by themselves:

- One that passes then failed by chance. The branch merges, and the test is filed as flaky for whoever keeps the tests.
- One that fails again also runs on the integration branch without the branch. If it fails there too, it isn't the branch's
  doing: the branch merges, and the test is filed as a bug.
- One that fails with the branch and passes without it refuses the merge, and the refusal names it.
- A test in a file that the branch itself changes gets no second look, and nor does anything but a test (types, lint, a
  build, more than twenty tests at once, a gate that ran out of time). The merge is refused as it always was.

The gate has to say what failed, so this takes a few lines in its script. Both commands run in the merge's own worktree,
with these in their environment:

| Variable          | For                          | What it holds                                                                     |
| ----------------- | ---------------------------- | --------------------------------------------------------------------------------- |
| `A6G_GATE_FAILED` | `gate.full` and `gate.again` | A file to write. One failed test a line: `path/from/the/root.spec.ts › its title` |
| `A6G_GATE_AGAIN`  | `gate.again`                 | A file to read: the tests to run, in the same form                                |

- `gate.full` writes the file only when tests are all that failed. When anything else did, it leaves the file out.
- `gate.full` also runs outside a merge, where `A6G_GATE_FAILED` isn't set.
- `gate.again` exits 0 only when every test it was given passes, and otherwise writes the ones that failed.
- Where a failed test kept others from running (unit tests before the browser's), `gate.again` runs those too, or nobody has.
  `gate.full` can leave itself a note beside the file for that: the folder is there until the worktree goes to another commit.
- `gate.again` also runs on other commits, in a worktree with nothing installed or built. It sets up what it needs, as
  `gate.full` does.

**`gate.together`: several branches in one run.** With `4`, the merge whose turn it is puts up to three that wait behind it on
top of its own, and the gate runs once on all four. When it passes, each lands at its own turn, with every check it always had
but the gate: its reviews, its lane, its count of tests, a hold on its task.

- Only a branch that would have come as far as the gate is taken along, and one that conflicts with those before it isn't.
- When it fails, the branch at fault is left out and the rest go again. `gate.again` is what finds it; without that, half of
  them go again, then the first by itself. So a failure costs up to two more runs, and this pays where most gates pass.
- A branch that failed a gate goes to the next one by itself until it changes.
- If anything else moves the integration branch in between, or one of the four is refused at its turn, those still waiting
  run the gate themselves. The planner's own files don't count.
- The branches between the first and the last were checked with the ones after them, not at the point where each lands.

**Rules**

| Key             | Default                                                  | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policies`      | all outward denied; `secrets` and `dependencies` allowed | Unlock (or deny) a policy: `{"deploy": "allow", "dependencies": "deny"}`. The policies: `deploy`, `cloud`, `hosted-data`, `publish`, `github`, `messages`, `network`, `payments`, `secrets`, `dependencies` (`lib/policies.ts`)                                                                                                                                                                                                                                                                            |
| `never`         | `[]`                                                     | The team's own command rules: `{"rule": "<regex>", "reason": "<what the agent is told>", "example": "<a command it must refuse>"}`. `a6g check` tests each example. A rule is matched against one command at a time (wrappers such as `env`, `npx` and `pnpm --filter … exec` unwrapped), free text included: what `echo` writes, commit messages and issue bodies (the policies' rules for commands leave that text out; their rules for live keys, hosted databases' addresses and webhooks read it too) |
| `commandOwners` | `[]`                                                     | Commands only some roles run: `{"rule": "<regex>", "roles": ["ux-specialist"], "reason": "…"}`. The roles are role names                                                                                                                                                                                                                                                                                                                                                                                   |
| `protect`       | `[]`                                                     | Regexes over paths (from the checkout's root) written by the team's scripts only, such as a test runner's results                                                                                                                                                                                                                                                                                                                                                                                          |

**Context and isolation**

| Key               | Default                                                                                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs`            | `[".a6g/brief.md", ".a6g/notes.md"]`                                                    | What every member reads first. `CLAUDE.md` is always in context                                                                                                                                                                                                                                                                                                                                                                                                               |
| `context`         | `[]`                                                                                    | `{"title": "Journeys", "command": "…"}`: commands whose output the planner sees at every session start (kept short)                                                                                                                                                                                                                                                                                                                                                           |
| `vars`            | `{}`                                                                                    | Extra environment variables for every member, as text: a number or `true`/`false` is turned into text, with a warning. `${home}` and `${run}` are replaced with the checkout and run folder. Names can't start with `A6G_`, which the factory sets, or be `CLAUDE_PROJECT_DIR`, `CLAUDE_CONFIG_DIR`, `CLAUDE_PLUGIN_ROOT` or `CLAUDE_ENV_FILE`, which say where a member runs; Claude Code's tuning variables, such as `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, are the team's to set |
| `isolation`       | `"strict"`                                                                              | `"strict"`: members load only the project's settings (`--setting-sources project`), not your personal skills, plugins or hooks, and members other than the planner see only T3 Code's tools (`--strict-mcp-config`). `"user"` loads your user settings too                                                                                                                                                                                                                    |
| `sandbox`         | `false`                                                                                 | Each member but the planner in a Docker container of its own, reaching only `hosts` and the model: `true`, or `{"image": "node:24-bookworm", "memory": "4g", "cpus": 2, "pids": 1024, "ports": []}`. Needs the factory's own board and a login for each subscription (`a6g subscriptions token`). What it holds and doesn't: [sandbox.md](sandbox.md)                                                                                                                         |
| `backup`          | none                                                                                    | The team in one checked file on a schedule, made by the lead's watchdog: `{"every": "1d", "keep": 14, "to": "/Volumes/Elsewhere/factory"}`. Each part may be left out. `to` is a folder outside the checkout, best on another disk (left out: `~/.a6g/backups/<team>`); one that's missing is a failed backup you're told of, never made. No key is ever in one, and it isn't encrypted. `a6g backup <team>` makes one now; `a6g restore <file> --rehearse` tries one         |
| `watchdog`        | `{"tickEvery": "10m", "stuckAfter": "45m", "pruneAfter": "1h", "doneTickEvery": "24h"}` | How often an idle planner is ticked, when silence counts as stuck, when finished members' worktrees are removed (only clean ones of completed members; an interrupted, failed or cancelled member's are kept a week, and any with work in them stay), and the nightly tick once complete                                                                                                                                                                                      |
| `contact`         | `{"mode": "digest", "every": "4h"}`                                                     | How often the planner's messages reach the operator. `"digest"`: at most one message per `every`, with every open question in it; a subject starting `Urgent:` goes at once, one per `every`; `Done` always goes. `"priority"`: each message goes as soon as the planner sends it. The guard holds the planner's own email to it; the watchdog holds its outbox (`a6g register` again to pass a change to the watchdog)                                                       |
| `startPrompt`     | a standard one                                                                          | The planner's first message                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `t3ProjectId`     | assigned by register                                                                    | Only to reuse an existing T3 Code project; `null` until register assigns one                                                                                                                                                                                                                                                                                                                                                                                                  |
| `legacyInstances` | `{}`                                                                                    | `{"<old instance id>": "<role>"}`, so metrics and limits count members started on instances from before a migration                                                                                                                                                                                                                                                                                                                                                           |

## Roles

Each entry in `roles` takes:

| Key         | Meaning                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `limit`     | At most this many at once (not for the planner). The guard counts them live in T3 Code                                                                                                                                                                              |
| `write`     | Regexes over paths the role may write, or `"*"` for anything. The factory's own files (`.a6g/`, `.claude/settings*.json`, `.claude/hooks/`, `.claude/agents/`) stay closed unless a rule names the path itself, like the planner's default `^\.a6g/lessons\.md$`    |
| `deny`      | Regexes the role may never write, even inside `write`                                                                                                                                                                                                               |
| `branch`    | The role's branch pattern (builders, testers and the scaffolder)                                                                                                                                                                                                    |
| `mcp`       | Outside tools the role may call. The planner has the Gmail tools by default; the guard lets email go only to `owner`                                                                                                                                                |
| `readOnly`  | Changes nothing in the checkout, not even its git state. The default for reviewer, security-reviewer, ux-specialist, innovator, business-lead, approver, councillor, walker, architect, releaser and responder                                                      |
| `compactAt` | (planner) The window T3 Code compacts the planner's context in, in tokens. Left out, it fits what the planner carries: its rules, decisions, lessons and CLAUDE.md, plus 80,000 to work in (160,000 at least). `a6g doctor` says when a registered one is too small |
| `model`     | The model the role runs on: `fable`, `opus`, `sonnet` or `haiku`, or a model id. See [Models](#models)                                                                                                                                                              |
| `minQueue`  | (innovator) The planner starts the innovator whenever fewer than this many ideas (features not yet started) are queued (default 5; 0 leaves it to the planner)                                                                                                      |

The roles are planner, builder, tester, scaffolder, reviewer, security-reviewer, ux-specialist, innovator,
business-lead, approver, councillor, walker, architect, releaser and responder (the reviewer, the security reviewer, the UX
specialist, the innovator, the business lead, the approver, the councillors, the walker, the architect, the releaser and the
responder are read-only). The walker is optional (`"walker": {}`): it goes through the running app as one person, and never
sees the code. It walks a journey as one of the people in its record where [journeys are whole](#whole-journeys), and by
the app checklist's rules anywhere else ([Is the app finished?](ready.md)); a team has the one or the other. The architect is
optional too, for a team whose journeys are whole. The releaser is optional (`"releaser": {}`): it words and checks each release, which
only you put live ([Getting the app to people](release.md)). The responder is optional (`"responder": {}`): it makes what goes wrong in the live app happen again in a test. The councillors are optional (`"councillor": {}`,
limit 5): they're the council, which weighs a question the working agreement would ask before it reaches you, each
from one seat; a question every seat ranks the same way is decided and flagged, and the rest reach you with each
option's score ([the plan](plans/council.md)). The business lead is optional (`"business-lead": {"limit": 1}`): the team's business,
marketing and growth voice. The planner starts it on every feature proposed before the approver decides it, and it
notes its read on the task: who it's for, how people will hear of it, its measure and what it could grow into. It
helps set the direction and the feature strategy, mostly what gets built and never how, and nothing waits for its
read: the approver decides as it would, and technical and innovative work (scaffold, tests, refactors, a solution
more powerful than the ask) is the tech side's call. The planner also asks it
to rank the plan at a cycle's start and alternates its growth passes with the innovator's when ideas run low. The security
reviewer reads a branch for what it lets someone do that they shouldn't; a team with one merges some branches only
once it has passed them (`security`, below). The scaffolder owns the means of checking: it sets up and
keeps the test harness and its manifest (`.a6g/harness.json`, which only its lane names), makes a repository's
skeleton, and claims `scaffold` and `test-infra` tasks (and `test` ones where the team has no tester). Its branches are
`a6g/s<id>-…`, and a team with one has `review.required` default to `["builder", "scaffolder"]`. Their prompts are in the factory
(`plugin/agents/<role>.md`). What one team adds for a role goes in `.a6g/roles/<role>.md`, which is compiled into
that role's prompt.

### The design check-in

A new project's first choices (where it runs, its shape, what it's built on) cost the most to change later, and a
team that builds features before you've seen them has made them for you. With `operator.designCheckIn`, `a6g register`
files one `design` task. While it's open, only `scaffold` and `test-infra` tasks are claimed: the scaffolder builds
the skeleton and the harness and writes the design record, and the planner plans. Then the planner raises the task
as a question, with the design in a few lines and what it recommends, and you answer in the web app, with
`a6g task answer <id> "…"`, or by replying to its message where your replies reach the team (`a6g connect email`):
agreed, or what to change. Agreed, it's done and features start. Changes go back to the scaffolder, and the planner
asks again. Only your answer settles it: the approver doesn't decide it, and the planner can't close one you haven't
answered on the task (a reply it reads for itself in Gmail isn't one: it asks you to answer there).
`a6g task status <id> done` (or `rejected`, for none) from you ends it at any time. It's answered, never approved or rejected: `a6g task approve` and `a6g task reject` refuse it, from you too
(a rejected check-in is one you want none of, so a Reject beside the question would have started the features), and
`a6g serve` shows it with what was asked and a box for your answer.

Waiting costs little: once the foundation is merged and the question is with you, the watchdog ticks the planner
hourly rather than every `watchdog.tickEvery`, and your answer reaches it within a minute whenever it comes.

`a6g init` drafts the check-in where nothing is built yet (only documents, pictures and dot-files). It's never held
with an operator who isn't technical: that team makes the same record, and goes on.

### The working agreement

How readily the team asks you isn't in `team.json`: it's the working agreement, which you set with `a6g agreement
<team>` or on the web app and change while the team runs (the
[README](../README.md#what-it-asks-you-and-what-it-decides-for-you) has the levels and the topics). It's kept in the
team's store, every version of it, and holds from the moment it's recorded. Two settings here bear on it: with
`operator.technical` false, `technical` questions are never asked whatever the agreement says; and `contact` sets
how often a message may reach you until the agreement sets it in its place (`a6g agreement <team> --messages …`). The
design check-in is its own gate: the agreement doesn't route it.

### Ditto and thinking streams

[Ditto](https://github.com/Erik-Koning/Ditto) holds your taste and judgment as your own answers, rules and
corrections, and serves them over MCP to the projects you grant. A team with `ditto` in its rules reads it where
taste decides the work:

- the **planner**, when it decides something in your place, and when it judges which tasks are worth a thinking
  stream;
- the **innovator**, in a thinking stream: on a task the planner marked, it works out from first principles and your
  taste how the thing should function and feel, tests a sketch at first glance, and hands in a concept. The task is
  labelled on the board and in the graph (`stream: wanted`, then `concept in`, then what was built), and nobody
  claims it until the planner settles which is built: the concept, or its retreat, the conventional version.

```json
"ditto": { "roles": ["planner", "innovator"], "notes": true }
```

| Key     | Default               | Meaning                                                                                                                                                                                                              |
| ------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roles` | planner and innovator | The roles that read it: each gets Ditto's read tools in its lane (`whoami`, `get_profile`, `consult`, `get_expertise`). Only roles that work in the team's checkout: a builder, tester or scaffolder can't be named  |
| `notes` | `false`               | Whether those roles may also call `record_note`: what a stream inferred about your taste, or what you decided about a concept. Ditto keeps a note as coming from a secondary source, never as your word (its README) |

Connect it once per team, on the machine the team runs on:

```bash
a6g ditto <team> --grant --server ~/Ditto/mcp/bin/ditto-mcp.js   # add --all for the sensitive categories too
a6g sync <team> && a6g rotate <team>
```

`--grant` makes the team's grant in your Ditto (`a6g-<team>`, bound to the team's checkout; read-only, or notes-only
with `notes: true`) and keeps its token in the Keychain. The token is never printed, and is in no file and no
member's environment: a small launcher (`plugin/mcp/ditto.ts`) reads it when a member's Ditto server starts. Alone,
`a6g ditto <team>` shows what's connected, and `--off` revokes the grant. Ditto's own audit log
(`~/.ditto/audit.log`) records every call a team makes.

What the team can't do: write anything but notes, read Ditto from a worktree, or reach it from a subagent, which has
no lane. Without `ditto`, a thinking stream works from your direction, your decisions, the rubric and your notes, and
says so in its record.

### Whole journeys

With `"journeys": { "whole": true }`, the team finishes journeys, not only tasks:

1. **A record.** The planner writes who is in the journey (those who only wait, or are only told, included), every state
   it can be in (each way it stops, and what happens when a service it needs is down), and for each person in each state
   what they see, can do next and are told. And what varies from one time to the next, with the ordinary values worth
   trying: how many, the least and the most, signed in or not, a second try (`a6g journey record <id> --file
<record.json>`; `a6g journey help record` shows the shape). Code lists every empty cell. A long record is read a part
   at a time: `a6g journey show <id> --as <person>` or `--state <ids>`.
2. **One read each.** Every member with a seat reads it once, from its own ground, and adds what's missing. The planner
   takes or leaves each addition. Until then nobody claims the journey's features; its bugs, tests and chores go ahead.
   A finished journey whose record changes is open again until its panel has passed what it says now.
3. **A test for each state,** tagged `@journey-<id>` and `@state-<state>`. So the team needs an end-to-end suite, and
   closes no journey before it has one. With `"harness": { "journeys": "optional" }` it does without, and nothing but
   the panel stands behind a state.
4. **A panel,** once the work is merged. Walkers sit first: each is told only who they are and what they want, and uses
   the product in a browser of the factory's (`a6g walk`), kept from the code, the plan and the task graph by the guard.
   The browser opens the app and nothing else, and goes no further than its door. To pass, a walker quotes the screen
   that told it it was done, and the command checks the walk came to it, on the journey as it is now. Then the
   tester, the UX specialist, the security reviewer, the scaffolder, the architect and the business lead, whichever the
   team has, each answer one question; the tester passes it only once it has tried each value of what varies. Any of them
   holds the journey with a blocker or a major, and looks again once it's fixed. Later work, a task built again included,
   makes due again only the seats it bears on. Once every seat has passed it, the planner closes it.
5. **Extending it** waits for the architect's note (`a6g task structure`): what to build on, what's refactored first, and
   how a change to stored data is undone. The merge queue refuses a branch that drops or renames stored data until its
   task says how.
6. **An order.** What finishes a journey under way goes first, then what people asked for or met in use, then the rest,
   then new ideas. A new idea is a bet: it names a number, a goal and a day, and comes back on that day to be kept,
   changed or dropped (`a6g task bet`). A day that comes before anybody has the thing is moved, with why
   (`a6g task bet <id> later --until <date>`).

`a6g release status` says what's merged and not promoted, whether its journeys are finished, and which settings the code
reads that production hasn't set, once you've given the names (never the values): `a6g release settings --file
<names.txt>`, or `--none` when it has none yet. It keeps one list for the repository, so for several apps give the names
of all of them. It finds names by reading the code: where the code hands on its whole environment (a schema's parse), it
says where, and those names are yours to check. Past `release.maxTasks`, ideas in a journey already begun still go
ahead, since it's promoted whole. Promoting stays yours.

Two optional roles come with it: `"walker": {"limit": 2}` and `"architect": {"limit": 1}`. Journeys from before the
setting close as they did, until a feature is added to one.

You can turn it on or off for a team that's running: change `journeys.whole` in its `team.json` and run `a6g register`.
Off, no journey waits for a record, a panel or an architect's note any more, and each closes on its tests as before; the
records are kept for if you turn it on again. Take a role away and no journey still open waits for its seat; add one, and
every open journey is read and judged by it too. A journey that's done stays done either way.

It costs a few more sessions for each journey, and the team
merges fewer features; what it saves is finding the same defects later, one by one
([the plan](plans/whole-journeys.md)).

## Models

Each role runs on one model. Left out, the roles that decide what gets built run on Fable, and the roles that build
it and check it on Opus, the scaffolder's foundation among them:

| Role                                                                                                                       | Default            |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| planner, innovator, business-lead, architect                                                                               | `claude-fable-5-2` |
| builder, scaffolder, tester, reviewer, security-reviewer, ux-specialist, approver, councillor, walker, releaser, responder | `claude-opus-5-6`  |

A wrong plan costs every task built on it, so the dearer model goes where a mistake travels furthest; most of a
team's tokens go to building and checking, which stay on Opus. While a subscription has used up Fable's own limit, its
roles on Fable run on Opus until it resets: from the first request Claude turns away at it, which the watchdog reads
in the transcripts on its next run, without waiting for a usage report. To change it:

```json
{
  "model": "opus",
  "roles": {
    "planner": { "model": "fable" },
    "builder": { "limit": 2, "model": "claude-sonnet-5-6" }
  }
}
```

- `roles.<role>.model` is that role's model.
- `model` is the model of every role that names none of its own. A team that sets it, and nothing per role, runs
  every role on it.
- `fable`, `opus`, `sonnet` and `haiku` mean the newest model of the family this version of the factory knows
  (`lib/models.ts`), so they move when you upgrade; a model id is used as written.
- When a newer model of a family is in use on your subscriptions than this version knows (your own sessions count),
  or a team's roles on a short name run an older one than this version's, the watchdog tells you once and
  `a6g doctor` warns until it's put right: a release that knows it, or `a6g upgrade <team>`.

`a6g register` records each role's model and prints them, and `a6g check` shows them in its summary. The planner's
rules carry a table with each member's model, which it passes to T3 Code as `target.model`; the guard refuses a
member started on any other, or on none. A change takes effect at the next `a6g register`: members started after
it run on the new model, and the planner at its next `a6g rotate`.

What a model costs is in `lib/prices.ts`: Fable is 2.5 times Opus per token, and a Claude subscription counts it
against a weekly limit of its own (`a6g subscriptions` shows it). While the subscription a role runs on has used that
up, a role on Fable runs on Opus until it resets, and `a6g status` says so. A model the price table doesn't know still
runs, with a warning, and its tokens count for nothing in `a6g usage` or a budget.

## `pages`

What `a6g pages` checks, and how: the operator's pages, and the settings that could loosen a check (the app's address,
console messages to ignore, the smallest touch target). The team's harness manifest (`.a6g/harness.json`, below) adds
its own pages; `list` may be left out when it does, and `a6g pages` refuses to call nothing done. For a finish line
that's a set of pages, `"finish": "a6g pages done"`.

```json
"pages": {
  "appUrl": "http://localhost:3200",
  "base": "main",
  "content": ["src/app/(concept)/", "src/components/concept/"],
  "allowedChanges": ["^src/app/\\(concept\\)/", "^src/components/concept/"],
  "list": [
    { "id": "landing", "path": "/concept", "title": "Landing", "exclude": ["settings/"] },
    { "id": "settings", "path": "/concept/settings" }
  ],
  "viewports": [{ "id": "desktop", "width": 1440, "height": 900 }],
  "schemes": ["light", "dark"],
  "ignoreConsole": ["/api/auth/get-session"],
  "settleMs": 1500,
  "minTarget": 44
}
```

- **What a page's result depends on:** the files under `content`, minus its own `exclude`, so a change to one
  page doesn't make another's verdict stale.
- **A page:** `id` (letters, digits, `_` and `-`: it names the page's results, screenshots and UX verdict), `path`
  (from `/`), an optional `title`, `exclude`, `as` (the harness's sign-in it's seen with) and `mask` (CSS selectors
  painted over in its screenshots).
- **What a page is excused:** `ignore` (CSS selectors for what every check inside the page leaves out: sideways
  scrolling, axe, touch targets, clipped text and focus) and `schemes` (the colour schemes this page has, in place of
  `pages.schemes`: `["light"]` for a page with no dark variant, which then isn't checked dark, or held to looking
  different there). Only the operator says either: the manifest can't, so to excuse one of the manifest's pages, list
  it here under the same id (with its `path`, `as` and `mask`).

  ```json
  { "id": "orders", "path": "/orders", "as": "staff", "ignore": ["#chat-widget", ".legacy-table"], "schemes": ["light"] }
  ```

- **What's checked:** the HTTP status, that the page ended at the path it was asked for (one that lands on the sign-in
  page says so, and isn't checked as if it were the page), uncaught and console errors, sideways scrolling, axe's
  WCAG A/AA violations, touch targets under `minTarget` on phones (default 24, WCAG 2.2 AA; only what a finger can
  reach, and links in a sentence excepted), text cut off by the box that clips it (text wholly outside it, or with an
  ellipsis or a line clamp, is hidden on purpose), and controls whose focus can't be seen (on the first viewport and
  scheme: each of the first 40 stops is compared, pixel by pixel, focused and not, and the run says how many it walked
  of how many the page has). All in the factory's own Chromium, under the page's own content security policy, once
  the page has been scrolled to the bottom and back so what loads late is there. Screenshots are taken with
  animations off, before the focus walk.
- **Signed in:** a page with `as` is seen with that sign-in, made again by the manifest's `auth` project when its
  saved state is missing or more than 12 hours old (or older than the state's own `auth.maxAgeMin`, checked before
  each page that uses it). A sign-in that fails fails its pages (an old state is never used
  in its place), and `a6g check` and `a6g pages run` refuse an `as` that names no state.
- **`allowedChanges`:** where the branch may differ from `base` (`pages.base`, else the team's `base`). Anything
  else keeps the finish line from holding.
- **Defaults:** viewports are 1440, 1024 and 390 (the phone at device scale 2); schemes are light and dark
  (`no-preference` is the third).

## `harness`

`"harness": { "journeys": "required" }`: a journey is done only while its specs pass, and `a6g finish` (so
`a6g complete`) needs `a6g e2e done`: the suite passed at the integration branch's head, and every journey has a test
tagged `@journey-<id>` that passed. `"optional"` turns both off. Left out (the default), journeys are required once
the team has a suite (the manifest's `e2e`), so a team with a tester and no harness yet closes its journeys as before;
where journeys are whole they always are, since each state of one has a test.

`"lane": ["^tools/e2e/", "^docker-compose\\.test\\.yml$"]`: more paths (regular expressions) that count as test and
harness files. A scaffolder's `test` and `test-infra` branches change only those: tests and their folders (fixtures,
mocks, seeds), test runners' configuration, the suite's set-up files, `.env.test`, its CI workflow, lockfiles,
`.gitignore`, the manifest, and in a `package.json` its `devDependencies` and test scripts (`test`, `e2e:ui`,
`db:seed`). A folder under an app's own routes (`app/`, `pages/`, `routes/`) isn't a test folder, whatever it's
called. A pattern that matches a `package.json` allows all of it. Its `scaffold` branches change what its lane allows.
On a team with the task graph, a scaffolder's branch merges only for its own approved, open task, since that task's
kind decides which of the two it is.

## `security`

Two things: which branches wait for the security reviewer, and the package audit.

### The security reviewer

A team has one when `roles` lists it (`"security-reviewer": { "limit": 1 }`); `a6g init` drafts it for a repository
with sign-in, payments or an API of its own. A team without the role is asked for nothing here. With it, the merge
queue merges these branches only once the security reviewer has passed their tip
(`a6g verdict security <branch> pass --sha <tip>`, which only that role records):

- **One that changes a security path.** The factory's own list goes by a path's words: sign-in and sessions (`auth`,
  `login`, `session`, `password`, `token` pairs like `accessToken`, `oauth`, `jwt`…), permissions (`permission`,
  `role`, `policy`, `guard`, `middleware`, `acl`, `rls`…), money and callers from outside (`payment`, `billing`,
  `checkout`, `stripe`, `invoice`, `refund`, `subscription`, `webhook`) and the data's shape (`migration`), plus every
  `.sql` file and rules file (`.rules`, `.rules.json`). A word is matched whole, in any case and through camelCase
  (`useAuth.ts`, `AuthProvider.tsx`, `api/stripe/webhook.ts`), so `author.ts` and `lesson.ts` aren't on it; tests and
  documents never are.
- **One matching `security.paths`:** your own regexes, which add to that list and match a path as written (tests
  too). An API's own routes belong here (`"paths": ["^app/api/", "^server/routes/"]`): the factory's list leaves
  them out, since not every route decides who sees what. `"builtIn": false` turns the factory's list off and leaves
  only yours.
- **One a reviewer sent on:** `a6g verdict review <branch> approve --security`, for a change that decides who can do
  what in a file no path names. It stays sent for the branch's later rounds.
- **One the security reviewer has judged before.** A branch it sent back with `issues` merges only once it passes,
  whatever the next round changes.

A rebased branch keeps its pass the way it keeps its review: `a6g merge <branch> --rebased-from <the commit passed>`
merges it when `git range-diff` shows the same change. `issues` sends the task back to its builder with the note,
like a review's changes, and counts as a round. The task records why it's the security reviewer's
(`a6g task show <id>`: "needs the security reviewer: it changes …"), `a6g blast` lists the security paths a change
touches, and the planner's context marks each task waiting for one. `a6g check` warns when `security.paths` or
`builtIn` is set on a team with no security reviewer, since nothing then waits for anyone.

Once a cycle, and before a finish line, the planner also starts the security reviewer with no branch, to sweep who
can reach which page and which record across the whole app; what it finds is filed as tasks. That one is the
planner's habit, not a rule: nothing refuses a cycle that skipped it.

### The package audit

`"security": { "audit": false }` turns off the package audit. Left out (the default), the check after merges runs the
package manager's own audit of what ships, beside each lockfile the repository tracks: `npm audit --omit=dev` for a
`package-lock.json`, `pnpm audit --prod` for a `pnpm-lock.yaml`. It runs when a lockfile isn't the one last audited,
and once a week when it is, since advisories arrive for packages that didn't change.

- **What's filed:** one `chore` task per package with an advisory of its own at high or critical, severity major. It
  names the advisories, whether the package is the app's own dependency or comes with another, and what moves the
  app off it. At most five are open at once, the worst first; the rest are filed as those close.
- **Quiet when you've answered:** a rejected finding stays quiet until a new advisory at high or critical names the
  package.
- **What it sends:** the audit asks the registry the install already uses, so the names and versions of the packages
  go to it. Nothing else does.
- **It never fails a merge.** A registry that can't be reached, a manager that isn't installed, or a report that
  can't be read is a line in the check's log (`a6g status`), and the audit is tried again at the next check. A
  `yarn.lock` or `bun.lock` gets one line saying it isn't audited.

`"audit": "all"` does the same for the other languages, each through its ecosystem's own tool, which you install.
`a6g init` drafts it for a repository with one of their manifests; a team that already runs asks for it.

| Lockfile                                   | Tool                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------- |
| `requirements.txt` (pinned), `pylock.toml` | `pip-audit`                                                           |
| `uv.lock`                                  | `uv` (its `audit` command)                                            |
| `go.sum`                                   | `govulncheck`, which says whether the app's code reaches the fault    |
| `Gemfile.lock`                             | `bundle-audit`                                                        |
| `Cargo.lock`                               | `cargo-audit`                                                         |
| `composer.lock`                            | `composer`                                                            |
| `packages.lock.json`                       | `dotnet` (.NET 10, in a folder that has been restored)                |
| `gradle.lockfile`, `pom.xml`               | `osv-scanner`, since neither Maven nor Gradle has an audit of its own |

A tool that isn't installed, or an audit that doesn't work, is one line a day in the check's log, and the app checklist says that lockfile hasn't been
audited. pip-audit, uv and some advisories don't say how bad a fault is: those are taken as high, and the finding says
so. Go's faults are filed when the app's code reaches them. `poetry.lock` and `Pipfile.lock` aren't audited. None of
these installs a package or runs the repository's code.

## Who does each hand-off: `.a6g/handoffs.json`

Work passes from hand to hand: handed in, reviewed, sent back, merged. The map says who acts at each of those points:
the factory's code, the planner, the approver or you. Without a file, a team works as teams always have, and the planner
starts everyone and queues every merge. With one, code can do the routine, and the planner keeps what needs judgment.

A file starts from a **pack** and holds only what differs:

| Pack        | What it does                                                                                              |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `classic`   | The planner does every hand-off. What a team has with no file                                             |
| `flow`      | Code starts reviewers and builders, and queues merges but the risky ones. The planner shapes and decides  |
| `fast`      | `flow`, with the risky merges and passes for ideas too. For prototypes and tools only you use             |
| `regulated` | Code starts reviews; the planner queues merges; a person agrees to a high-risk change before it can merge |
| `upkeep`    | `classic`, and once a week code files package updates and files nothing uses: see [Upkeep](#upkeep)       |

A pack sets the map and nothing else. What often goes with one is yours to turn on:

| With        | Setting                                                                     | What it does                                                                                                        |
| ----------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `fast`      | `"policies": { "previews": "allow" }`, and `preview` in `.a6g/release.json` | Puts every branch in review up to look at ([Previews](release.md#previews))                                         |
| `regulated` | `"tasks": { "trail": true }`                                                | Keeps an audit trail of what people, code, agents and machines did (`a6g audit`). A team in an organisation has one |
| `regulated` | `"approval": { "mode": "operator" }`                                        | Puts every proposal to you, not to the approver                                                                     |
| `regulated` | On the web app, the organisation's Access page: Approve proposals           | Names who approves, answers and gives the checks that are yours, and can ask for two of them                        |

- **See it:** `a6g handoffs <team>` lists it. `a6g handoffs graph <team>` writes it as a BetterDiagrams document, with
  a column per stage of the work and a lane for each who acts.
- **Try it first:** `a6g handoffs try <team> flow` plays the team's own history back against a pack, or a file, and says
  what code would have taken and how long each thing waited. It changes nothing.
- **Change it:** `a6g handoffs use <team> flow` and `a6g handoffs mode <team> half`, or edit the file, or change
  it on the web app, from the team's Settings. Agents can't write it. `a6g handoffs check` lists every problem in it, and
  any step whose script isn't there to run. `history` lists every version there has been, whoever changed the file, and
  `back` puts the one before back; again, and it's the one before that.
- **Hold a pack still:** `"pin": "<hash>"` in the file keeps code from acting on a pack that a new release changed, until you've
  seen it. `a6g handoffs try <team> flow` says what would differ and what its hash is now; `a6g handoffs use <team> flow`
  pins that. Meanwhile the planner does every hand-off, and you're told.

### Turning it on a step at a time

`mode` says how far code goes. A pack that gives code hand-offs starts in `shadow`; `a6g handoffs mode <team>
shadow|half|on|off` moves it, and says what to look at before the next step. Commit the file after each.

| `mode`   | What happens                                                                      |
| -------- | --------------------------------------------------------------------------------- |
| `off`    | The planner does every hand-off                                                   |
| `shadow` | It still does, and code writes down what it would have done                       |
| `half`   | Code takes its hand-offs on odd-numbered tasks, so the two halves can be compared |
| `on`     | Code takes its hand-offs on every task                                            |

`a6g dispatch report <team>` is the evidence: in shadow, whether the team did what code would have, and how much later; in
half, how each half went; where code does its work, what it did and how long that had waited; and always the planner's share of what the team spent. `a6g dispatch <team>` shows what code has
done and what it's waiting on. Two things hold in every mode: code starts nobody past a role's limit, the pace, a pause or a
drain, and nothing merges without every approval it needs on that exact commit.

With `"ticks": "quiet"` the planner is woken only when something waits for it, and hourly; once a day while everything open
waits for you. `flow` sets it, and it starts there when code does its work (`half`, `on`). In your own file it holds in every
mode: what waits for the planner is worked out, and code does none of it.

### What a file can say

```json
{
  "extends": "flow",
  "mode": "on",
  "handoffs": {
    "merge": { "unless": { "risk": ["high"], "path": ["packages/payments/"] } },
    "look-at-pages": {
      "title": "Look at changed pages",
      "from": "done",
      "to": "done",
      "on": "merge.landed",
      "when": { "ui": true },
      "do": ["start ux-specialist"],
      "by": "code"
    }
  },
  "checks": {
    "licences": { "title": "Licences", "before": "merging", "when": { "path": ["package.json"] }, "do": ["run licences"] },
    "privacy": { "title": "Privacy", "before": "merging", "when": { "area": ["accounts"] }, "do": ["start privacy"] }
  },
  "schedules": {
    "packages": { "title": "Look at old packages", "every": "week", "do": ["start scout"], "by": "code" }
  },
  "steps": {
    "licences": { "run": "scripts/licences.sh", "gives": "check", "timeLimitMin": 5 }
  }
}
```

That keeps risky and payment merges with the planner, sends the UX specialist to every page that changed, holds a
branch until two checks of the team's own pass, and starts a role of its own once a week.

**A hand-off:**

| Key                              | What it says                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `on`                             | What happened. The schema lists every event                                                                         |
| `do`                             | What's done about it: an action the factory has, `start <role>`, `run <step>`                                       |
| `by`                             | Who acts: `code`, `planner`, `approver` or `operator`                                                               |
| `when`                           | Only this work: every condition holds (`kind`, `severity`, `area`, `path`, `risk`, `ui`). The rest is the planner's |
| `unless`                         | Work the planner takes instead of code: one condition is enough                                                     |
| `wakeAfterMin`, `wakeAfterTries` | How long, or how often, code tries before the planner is told                                                       |
| `brief`                          | Added to what a member started by it is told                                                                        |
| `from`, `to`, `title`, `note`    | Where it's drawn, and its words                                                                                     |

- **A check** is something more that must hold: `before` `"merging"`, on the exact commit, or before work is
  `"approved"`: a proposal, or a finding (a bug, a UX or a test finding) that goes from triage to approved. A step, a role
  or you (`ask operator`) give it, and code asks for it in every mode. A branch that fails one goes back like a review's
  changes, in the name of whoever gives the check; a proposal or a finding waits for its checks before anyone approves it,
  and one that fails is the planner's to change. One not given within an hour is the planner's to look at. A merge asks for
  each again right before it lands, so one that's taken back meanwhile, or added, still counts. You give yours with `a6g verdict check <check> <branch> pass|issues`, or on the web app under Waiting on you.
- **A path is what the branch changes,** as git has it, once there is a branch; before that, the files its task names.
- **A schedule** sets something off by time: `30m`, `6h`, `day`, `week`, `cycle`, or `10 merges`. One that's the planner's
  (`"by": "planner"`) is in its instructions in every mode, and code tells it as each turn falls due, where code does hand-offs
  or ticks are quiet; otherwise it looks at each tick. `cycle` is at the end of each cycle, so it never comes round on a team
  that works to a finish line (`mode`): `a6g check` says so.
- **On the web app** you add, change and take away a check or a schedule under Settings, **Who does each hand-off**, from the
  steps and roles written here and `ask operator`. A step's command and a role's instructions aren't typed there: they decide
  what runs on the team's Mac, so they stay in this file and in `.a6g/roles/`.
- **What waits for your word** is in `a6g status`, `a6g dispatch` and `a6g task show`, each with the command that gives it.
- **A step that couldn't run gives no verdict.** Its script isn't there or can't be run (exit 126 or 127), or it ran out of time:
  that's never held against the branch. It's run again, and then the planner hears why. Put right, it runs afresh.
- **What would never happen is refused,** with what to say instead: code's hand-off without the action its event exists for
  (`merge` with no `queue merge`), a change to one the factory or someone's judgment does without the map, a planner's hand-off
  that runs a step. To have something more happen, add a hand-off of your own on the same event.
- **A step** is your own command. It runs on a throwaway copy of the commit, with none of the team's or your settings,
  keys or files, no network but the hosts it lists, and a time limit, held by macOS's sandbox (or bubblewrap on Linux; it isn't run at all where
  neither is there). It can give a check (its exit code), findings (a JSON object a line: `title`, `body`, `severity`)
  or a note. It can't merge, approve or start anyone. The script it names (`sh scripts/licences.sh`) is the integration
  branch's, so a branch can't rewrite its own check; what that script loads, and what `npm run …` reads from
  `package.json`, are the branch's, so put those in `protect` where that matters. **What macOS's sandbox can't hold
  back:** a step can see which programs you're running and what they were started with, passwords in their environment
  included, as every program you run can. With no hosts listed it has no way to send that anywhere, and lines that hold a known kind of live
  key are left out of what's kept; but don't run steps beside something started with a secret in its environment.
  **A step may list the hosts it needs** (`"network": ["api.example.com"]`), and reaches those over HTTPS and nothing
  else. It runs the branch's code, so list only hosts you'd trust with anything on this machine that a program can see:
  a host where strangers have accounts can be sent to. On Linux such a step isn't run yet.
  **With [`sandbox`](sandbox.md) on,** every step runs in a container of the team's instead, on macOS and Linux: it sees none
  of your programs, and reaches the hosts it lists and nothing else. It's the members' image, so it has to hold what the
  step needs.
- **Some things stay as they are, whatever the file says.** Triage, approvals, your questions, a stopped member, a
  branch out of review rounds and a refused merge need judgment, so they're refused as code's. The reviews, the
  security review, the gate, the limits and your pause are the merge queue's and the guard's.
- **What goes wrong is said.** A merge whose process died is queued again, then raised to the planner. A member that ends
  twice without doing its work, one that shows nothing for `watchdog.stuckAfterMin`, a task given back twice, and a
  start T3 Code keeps failing (three times in an hour) are the planner's too. A task whose tries are used up gives its
  place to the one behind it, and is code's again once somebody notes it, changes it or approves it again. A member that
  ended because Claude couldn't be reached, or at a usage limit, had no try, as long as that holds the next start; a start that waits on this Mac's load, a subscription or the
  budget isn't handed to the planner for being late. A task that names only files outside a role's lane
  (`roles.<role>.write` and `deny`, and `protect`) is neither claimed by that role nor given to it, and where no role
  that takes its kind may change them, it's the planner's to put right. A team at rest (`idle`, or finished)
  starts nobody until work arrives.
- **A risk nobody gave counts as high.** A review that approves without one goes to the planner where high risk does.

### Upkeep

An app that's built still needs looking after. Two jobs find that work once a week and file it as chores, which the planner
judges like any other finding. Neither changes any code, and a team that's finished is left alone.

- **`file updates`** asks npm or pnpm what's behind. Packages that move together (one repository or scope, and their types)
  are one chore, with what the release notes say breaks. Steps that shouldn't break anything are one chore, once a month at
  most. At most five are open at once, and one you reject stays quiet until there's a further version. What something else
  decides the version of is left alone, and the log says so: `@types/node` past the Node your app says it runs on, and what
  Expo's SDK pins, which `npx expo install --fix` moves once `expo` itself has moved.
- **`file dead code`** lists up to 20 JavaScript, TypeScript and Python files that no other file imports or names, unchanged
  for 30 days. It would rather miss one than name one that's used: pages, scripts, configs and folders something reads whole
  are left out. Each file is named once.

`"extends": "upkeep"` turns both on. On another pack, add them yourself:

```json
{
  "schedules": {
    "updates": { "title": "File the package updates that are due", "every": "week", "do": ["file updates"], "by": "code" },
    "dead-code": { "title": "File the source files nothing uses", "every": "week", "do": ["file dead code"], "by": "code" }
  }
}
```

**What it sends:** the package manager asks the registry your installs use, and GitHub is asked for the release notes of
the packages that are behind, by their repositories' names. It's asked without an account, which allows 60 questions an hour;
a chore whose notes couldn't be read says so. Other languages' updates aren't looked at.

### What the planner still says to a member code starts

- `a6g task note <id> "…" --for reviewer` reaches whoever is started on that task in that role.
- `.a6g/briefs/<role>.md`, the planner's to write where code starts members, is read by every member of that role code starts.
- `a6g task hands-off <id> --reason "…"`, the planner's or yours, takes one task out of code's hands: code starts nobody on
  it, queues no merge of it and stops the one that's waiting to land, and nobody claims it without naming it. What's due on
  it is the planner's to do by hand, and it's told so when you're the one who holds it. The team's own checks still run.
  `a6g task show`, `a6g dispatch` and the web app show the hold and its reason, and `a6g task hands-on <id>` lifts it.
  With `--until <ids>` it's lifted by itself once those tasks are done. If one of them is rejected, the hold stays and says
  that it's yours to lift.

## Roles of your own

A team can add a role to the factory's own. You write what it does, in `.a6g/roles/<name>.md`, and `team.json` says
what it's built on, which is what it _can_ do:

```json
{
  "roles": {
    "docs-writer": { "base": "writes", "summary": "keeps the guides true", "write": ["^docs/"] },
    "privacy": { "base": "judges", "summary": "what personal data a change touches" },
    "scout": { "base": "reads", "summary": "finds packages that are out of date", "model": "sonnet" }
  }
}
```

| `base`   | What it can do                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `reads`  | Looks at the code and the app, and files findings. Changes nothing                                                     |
| `judges` | The same, and gives one of the team's own checks                                                                       |
| `writes` | Takes the tasks the planner means for it (`a6g task edit <id> --role docs-writer`), on its own branch, in `write` only |

One that writes is reviewed on every branch, and can't change the tests that prove a journey. Register the team again
(`a6g register`) after adding one.

## The harness manifest: `.a6g/harness.json`

The team's own means of checking, written by its scaffolder (the only lane that names it), reviewed and merged like
code, and read from the team's checkout. It only adds to the operator's checks and holds no command: the factory runs
the repository's own Playwright with the configuration it names.

```json
{
  "e2e": { "config": "playwright.config.ts", "timeoutMin": 20 },
  "auth": { "project": "auth", "states": { "staff": "e2e/.auth/staff.json", "member": "e2e/.auth/member.json" } },
  "pages": [
    { "id": "account", "path": "/account", "as": "member", "refuses": ["signed-out"] },
    { "id": "admin", "path": "/admin", "as": "staff", "refuses": ["member", "signed-out"], "mask": ["[data-live]"] }
  ],
  "schemes": { "dark": { "htmlClass": "dark" } }
}
```

- **`e2e`:** the suite's Playwright configuration, and how long a whole run may take (default 20 minutes). The
  factory runs `playwright test --config <it>` with the JSON report written outside the checkout, `PLAYWRIGHT_BASE_URL`
  set to the team's app and an `A6G_NAMESPACE` for the run's data. That Playwright needs its own version's browser on
  the machine (`npx playwright install chromium`, which the scaffolder runs); a run whose tests find none counts as
  not run, and says so.
- **`auth`:** the Playwright project in that configuration that signs in and saves each state; pages and specs use
  them by name. `maxAgeMin` gives a state the app ends on its own (an idle sign-out) a shorter life than the 12
  hours, in whole minutes a little under the app's own: `"maxAgeMin": { "member": 15 }`. A page run makes such a state
  again once it's that old, mid-run too, before a page is seen as it or asked to refuse it.
- **`pages`:** pages to check beside the operator's (an id the operator listed stays theirs).
- **`refuses`,** on a page: the sign-in states, and `signed-out`, that must not be served it. `a6g pages` asks for the
  page as each of them, once, and it has to be refused: sent to another path, or answered 401, 403 or 404. A page
  served to one of them fails, and the check after merges files it as a blocker. A session the app has ended is sent
  to sign in wherever it goes, which looks like a refusal, so one counts only from a sign-in the same run showed to
  be live: a page seen as that state lands signed in and is refused signed out (the manifest doesn't load unless
  some page is seen as each state a page refuses). Where nothing shows that, the refusal is "not checked", which
  fails. An app that refuses in place, with a 200 at the same address, can't be told from one that serves the page:
  that's proved by a test.
- **`@access`:** with two or more sign-in states and a suite that ran, a suite with no test tagged `@access` is a gap
  the factory files once, like a journey with no spec: a test that signs in as one user and is refused another's
  records, by their address and through the API. A page check sees where a page ends, not whose data an address gives.
- **`schemes`:** how the app switches to a colour scheme when it doesn't follow the browser's setting: a class on
  `<html>`, `localStorage` entries, or a cookie. A page that looks the same in both fails its check.
- **Checking less is the operator's call.** The merge queue lists the suite (`playwright test --list`) before a
  branch and with it merged, and refuses one that leaves fewer tests that run (in all, or for a journey), or a suite
  that no longer lists. It also refuses a branch that removes a page, the suite or a sign-in from the manifest, takes a
  state out of a page's `refuses`, or changes the suite's configuration there, and one that adds a skip, `.only`,
  expected failure or filter to the suite's files (a listing can't see one inside a test). All unless the operator
  allowed that exact commit:
  `a6g harness allow <branch> --sha <commit> --why "…"`. The refusal tells the planner to raise it on the branch's task
  with the commit (a block with `--allow-commit <branch>@<commit>`), so the operator can allow it from Waiting on you
  on the web app as well: the lead runs the same command for them, with their reason, and answers the task. Where the
  suite can't be listed in the merge's worktree, before the gate or after it, the merge says so and goes on. The check
  after merges measures the same from what ran: a run with fewer tests than the check before it, or more told to skip
  or to fail, is a finding unless a commit between them was allowed.
- **Nobody makes their own proof.** On a team with a tester or a scaffolder, a builder's branch that changes a file
  holding a journey's tests (one that names an `@journey-` tag, or that the listing shows a tagged test in) doesn't
  merge, allowed or not: a flow that changes gets a test task with it.

## The `.a6g/` folder

| Path                    | Who writes it          | What it is                                                                                                                                                                                         |
| ----------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team.json`             | the operator           | The rules                                                                                                                                                                                          |
| `brief.md`              | the operator           | The direction, as long or short as the project needs                                                                                                                                               |
| `direction.md`          | the operator           | Standing direction: what the product is for, who it serves, what wins when goals conflict. The planner derives its product decisions from it. Compiled into every member's prompt                  |
| `handoffs.json`         | the operator           | Who does each hand-off, and the team's own checks, schedules and steps (above). Optional                                                                                                           |
| `notes.md`              | the operator           | What any member needs to know: the environment, commands, conventions, traps                                                                                                                       |
| `rubric.md`, `style.md` | the operator           | Taste: the UX rubric and style guide (listed in `docs`)                                                                                                                                            |
| `roles/<role>.md`       | the operator           | Additions to one role's prompt, or what a role of the team's own does                                                                                                                              |
| `decisions.md`          | the planner            | The product calls it made from the direction (`a6g decision record` writes each line), and the operator's answers with the principle behind each. Compiled into every member's prompt              |
| `briefs/<role>.md`      | the planner            | What every member of that role is told when code starts it                                                                                                                                         |
| `lessons.md`            | the planner            | Durable lessons, compiled into every member's prompt                                                                                                                                               |
| `adapters/`             | the operator           | `env.sh`, `gate.sh`, `after-merge.sh`, and the team's own finish checker if it has one. `a6g check` parses its shell scripts and checks they're committed, and skips dotfiles and editors' backups |
| `.gitignore`            | the factory            | Ignores `run/`                                                                                                                                                                                     |
| `run/`                  | the factory's commands | State, locks, the merge worktree, screenshots, scratch, and a 0.3 files board (imported into the task graph the first time a command opens it)                                                     |

## The task graph's files

With `tasks.store` `"files"`, the run folder (`~/.a6g/runs/<team>/`, outside the checkout, where the watchdog can read
it) holds `tasks/<n>.json`, `requests/r<n>.json`, `cycles/c<n>.json`, `controls/k<n>.json` (your pauses, resumes,
budgets, working agreements and reviews of decisions) and `decisions/d<n>.json` (the decision log): one document each,
written only by the factory's commands (the guard refuses agents the run folder). `a6g task graph` writes
`task-graph.json` there, a BetterDiagrams document to open with `npx @mosphere/better-diagrams`. Stakeholders' names
and addresses are kept beside it, in `~/.a6g/runs/<team>.private/stakeholders/`, which the guard refuses every agent. The plan behind it
is `docs/plans/task-graph.md`.
