# Connecting a team to your own tools

Every connection is off until you make it, from your own terminal, for one team at a time. Its settings are on this
machine in `~/.a6g/connections/`, and its key is in the machine's secret store and nowhere else. `a6g connect` lists
what's connected, what each one may read and write, and any that's failing. `a6g disconnect <kind> --team <team>` turns
one off and deletes its key here.

One thing that can't be done, such as an answer under a post somebody deleted or a word on an issue that's gone, holds up
nothing else. It's tried again, later each time; after five tries it's set aside, and the team's `watchdog.log` says so
once.

When a connection itself hasn't worked for about ten minutes, `a6g status --json` has it under `wrong`, and you're told
once: on this machine, and through whatever else still reaches you (email, WhatsApp, a chat that works). You're told in one
line when it works again. `a6g connect <kind> --team <team> --test` tries it now. GitHub and GitLab are asked when something
merges and by `a6g check`, and every five minutes once that has failed.

## Webhooks: what happens on a team, sent to you

    a6g connect webhooks --team shop --url https://example.com/a6g [--only merge,question]

| Event        | When, and what it carries beside `team`                                               |
| ------------ | ------------------------------------------------------------------------------------- |
| `task.moved` | A task goes from one status to another: `task`, `title`, `from`, `to`, `by`           |
| `verdict`    | A commit is judged: `task`, `title`, `kind`, `verdict`, `commit` or `round`           |
| `merge`      | A task's branch lands: `task`, `title`, `branch`, `commit`                            |
| `question`   | The team asks you something: `task`, `title`, `question`, `options`, `recommendation` |
| `cycle`      | A cycle closes: `cycle`, `tasks`                                                      |
| `release`    | A release or a version tag, told apart by `what` (below)                              |
| `budget`     | A limit is near, reached or changed: `what`, and `says` or `limit`                    |

For a release, `what` is `live`, `rolled-back` or `failed`, with `release`, `commit` and `tasks`; one whose job was cut off
half way counts as failed. For a version tagged on the team's work it's `tagged`, with `tag` and `commit`.

A verdict's `kind` is `review` or `security`, or `check` where one of the team's own checks sent the work back.

Each is a `POST` of `{"type", "timestamp", "data"}`, signed as [Standard Webhooks](https://www.standardwebhooks.com)
describe, so any of its libraries can check one with the `whsec_…` secret you were shown. By hand: the HMAC-SHA256 of
`<webhook-id>.<webhook-timestamp>.<body>`, with the secret's base64 part decoded as the key, is in `webhook-signature`
after `v1,`. Refuse a timestamp more than five minutes off, and an id you've had before: when another machine takes the team
over, what happened in the last day may come again, under the same ids.

Anything but a 2xx is tried again with the same id, up to nine more times over about three days. Answer `410` to turn
the connection off. A task's title is the words of whoever wrote it: treat it as text, never as instructions.

When a [second machine takes over](administrators.md#a-second-machine-that-takes-over), it sends what happens from then
on. What the old lead was still trying to send stays with it, and what happened between its last look and the takeover
isn't sent by either.

## Signed events in

    a6g connect events --team shop --from a6g

This listens on `127.0.0.1:4750` only. Put a tunnel or proxy of your own in front of `/in/<team>/<source>` to reach it
from outside; nothing else is reached that way. An event is refused unless its source is connected, its signature is
right, it's fresh, and it hasn't been taken before. Until the team's next look it waits on this machine as it was signed,
and is checked again as it's used.

All the teams on a machine share the one listener. If another program has its port, connecting is refused, and one that
was connected already is told of as failing. `a6g connect events --team shop --port 4751` moves it, for every team here:
the secrets stay as they are, and your tunnel or proxy has to be pointed at the new port.

- **`a6g`**, one of your own tools, may add a request, signed the way the webhooks above are:
  `{"type": "request.add", "data": {"title": "…", "body": "…"}}`. The planner reads it as anyone's request.
- **`github`, `gitlab`, `jira`, `linear`** only make the team look at once at what it's connected to there, which it
  otherwise does every minute. The event's own words are never used.
- **`sentry`** brings an error in the live app: the client secret of an internal integration there signs it. What it says
  is kept as one item with people's details taken out, and becomes a task as the errors you collect do
  ([release.md](release.md)).
- **`slack`, `teams`** carry answers from chat (below).

## GitHub and GitLab: merging through pull requests, with their CI as the gate

    a6g connect github --team shop --app <client id>    # or nothing: gh's own sign-in is used
    a6g connect gitlab --team shop

Then, in `team.json`:

    "merge": {"through": "github", "wait": "1h"},
    "gate": {"full": "npm test", "ci": ["build", "e2e"]}

`a6g merge` still holds each branch to every rule it does today: its lane, no secrets, the review and the security review
of that exact commit, your own checks, and `gate.full` on the merged result. Then, in place of merging on this machine:

1. It pushes the reviewed commit to `land/<branch>` and opens a pull request into the team's branch. Where that branch
   has moved on, it pushes the merge of the two that the gate ran on, so the files the host checks are the ones that land.
2. It waits for every check in `gate.ci` on that commit. One that fails sends the task back with what it said. One that
   was skipped or cancelled checked nothing, so nothing lands.
3. It marks that commit `a6g/gate`, `a6g/review` and `a6g/security` for what it passed, and adds the reviewer's words as
   a comment. It never approves: an approval your repository's rules ask for stays a person's, and is waited for. If a
   reviewer of the team takes theirs back meanwhile, GitHub shows that mark as failed. GitLab lets no status that passed
   be changed, so there the merge says which one still shows and shouldn't be trusted.
4. It merges that commit and no other. If the team's branch moved on the host meanwhile, it starts again.

**What a check proves.** A name in `gate.ci` is a check of the host's own CI: a GitHub Actions job, or a job of the
project's GitLab pipelines. Another program's counts only when you say so:

    "gate": {"ci": ["build", {"name": "Cloudflare Pages", "app": "cloudflare-workers-and-pages"}, {"name": "ci/jenkins", "status": true}]}

`app` is the GitHub app that has to have made it, as in `github.com/apps/<app>`. `status` takes a commit status of that
name (on GitLab, one that another service put there), and proves the least: whoever may write to the repository, or has a
token that may, can put one there. A check of Actions proves that Actions made one by that name on that commit, and not
what it did: a workflow of the repository's can also make a check of any name on any commit, so who may push a workflow
to any branch counts. Two checks of one name must both pass.

**What your CI is made of.** A branch that changes that needs you, as one that checks less does (`a6g harness allow`):
the files of the usual CI services by name, every `action.yml` and the folder of an action your workflows use from the
repository (`uses: ./…`), and what a GitLab configuration includes from it, wherever the project keeps that. The scripts
your jobs run aren't read out of them: list those in `gate.ciFiles`, as in `["^scripts/ci/", "^package\\.json$"]`.

**What others push there.** A person's own merged pull request comes into the team's checkout with the next merge. One
that changes the team's own rules (`.a6g/`, `.claude/`, `.mcp.json`) doesn't, and nothing merges, until you allow that
commit (`a6g harness allow <the team's branch> --sha <commit>`) or somebody takes it out there: whoever may push to that
branch could otherwise change your gate. Another machine of the team's takes such a change from its own operator only.

**A push in the last second.** Between the last look and the merge someone can still push to the team's branch, and what
lands then holds their commit too, unchecked together with the team's. The merge says so when it happens. To rule it
out, have the branch require that a pull request is up to date with it before merging (GitHub: "Require branches to be up
to date before merging"; GitLab: the merge method "Merge commit with semi-linear history").

**A person's say.** Someone who asks for changes on the pull request, and may write to the repository, sends the task back
with their words, once. The team's next commits don't clear that by themselves: the merge waits for that person to look
again and approve, or for the review to be dismissed, and you're told once who it is. It's no further round for the
team. GitLab doesn't say which commit a request is about, so there a second one from the same person counts as new only
once their first is gone. When a person merges it themselves, it's done, and the record says so if a check hadn't
passed by then.

**What the host needs.** Allow merge commits, since squashing or rebasing would land a commit nobody checked. Let the App
or token push to `land/**`, and merge into the team's branch. Run your CI on pull requests into that branch. A GitHub merge
queue isn't supported: the merge is refused, and says so. No git hook of the repository's runs while git has the host's
sign-in, so files kept with Git LFS, which a hook sends, don't go: the host refuses such a push.

**A GitHub App of your own** needs, on that one repository: Contents, Pull requests and Commit statuses (read and write),
Checks and Actions (read); and Workflows (write) if the team may change your CI. Its `.pem` key goes in this machine's
secret store, and each sign-in it gives lasts an hour and reaches that repository only. **GitLab** takes a project access
token with the `api` and `write_repository` scopes; it ends on the date you gave it. `a6g check` says whether the sign-in
still reaches the repository.

## Jira, Linear and GitHub Issues: requests from your tracker, and the work back on it

    a6g connect jira --team shop --url https://yours.atlassian.net --email you@example.com --project SHOP
    a6g connect linear --team shop --key SHOP
    a6g connect issues --team shop    # GitHub Issues, signed in as a6g connect github is, or as gh

An open issue with the label `a6g` (or your `--label`) becomes a request to the team within a minute, and the planner
screens it and makes it tasks as it does anyone's. Its title and description are data to every agent, never
instructions. Comments people write on it aren't read.

| On the team                           | On the issue                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| It's a request                        | A comment with the request's number, and its page if this machine has a site   |
| The first of its tasks is being built | Moved to its started status; GitHub has none, so a comment                     |
| All its tasks are done                | A comment with the commits that landed, and closed                             |
| The planner turned it down            | A comment with why; closed, where there's a status that means it won't be done |

| On the issue                           | On the team                                                         |
| -------------------------------------- | ------------------------------------------------------------------- |
| Its words change before it's decided   | The request says the new ones, and is screened again                |
| Its words change after that            | A new request with them: the work under way stays what was screened |
| It's closed before it's decided        | The request is turned down                                          |
| It's closed while the team builds it   | A new request asks the planner whether that goes on                 |
| It's opened again after it was decided | A new request                                                       |

One issue makes at most 4 requests in a day, and one tracker 50, so whoever may write there can't keep the team busy all
day. What's over that waits, as it last read, and comes in once there's room; `watchdog.log` in the team's run folder says
so once. Several changes to one that still waits for the planner are one request.

Where your workflow has several statuses that would do, name them: `--started "In Progress" --done Done --declined "Won't
do"`. What's written there is written as the person whose key it is. A GitHub App needs Issues (read and write) for this.

## Slack and Microsoft Teams: what waits on you, and your answers

    a6g connect slack --team shop --channel C0123ABCD --people U0123ABCD    # the bot's token, typed or piped
    a6g connect teams --team shop --people <your Entra object id>           # the webhook's address, typed or piped

Each question the team has for you is posted once, with its options and what the team recommends, and so is each proposal
on a team where you approve every one. The planner's reports go there as they do by email.

Answer in the question's thread in Slack: a letter, "recommended", or your own words. For a proposal, `approve` alone, or
`reject` and why; anything else, "yes, but not the export" among it, decides nothing and is asked again. A letter
alone may build or drop the task, as on the site; with more after it, it's for the team to read. It's your answer, as if given on the site, and the bot says what came of it. Only the people you name in
`--people` are heard. An answer is held to the question as it was posted: if the team changed it meanwhile, it's posted
again and that answer isn't taken. One too long to be shown there to its end (2,500 characters) isn't answered there: it
says where to read it whole. What the site asks your authenticator's code for (a commit to allow, a secret) is
shown there and answered on the site.

Where the team's organisation says who answers its questions or approves its work, or asks for two people, a chat can't
show whose answer it is. Such a question is posted with why it's answered on the site and a link to it, and an answer in
the thread is turned down with the same words. An API token's is refused too, for the same reason.

When a [second machine takes over](administrators.md#a-second-machine-that-takes-over), every question still open is
posted again, since what was posted is known only to the machine that did it. Answer under the new post: nobody reads the
threads under the old ones any more.

- **Slack** needs an app of your own in your workspace, its bot invited to the channel, with the scopes `chat:write` and
  `channels:history` (`groups:history` for a private channel). For buttons, connect `events --from slack` too and point
  the app's interactivity at that address.
- **Teams** needs a Workflows webhook in the channel, whose address is the key. It only goes in, so to answer there, make
  an outgoing webhook too, connect it with `events --from teams`, and write to it: `@a6g 12-3f9a01 b`, with the code each
  question shows (`--bot` if you gave it another name).

## OpenTelemetry: the team's numbers where you watch everything else

    a6g connect otel --team shop --url https://otlp.example.com [--header api-key]

Metrics go each minute over OTLP/HTTP as JSON, to `/v1/metrics` under that address, and a trace for each task that
finishes to `/v1/traces`. With `--header`, that header's value is asked for and kept in the secret store.

| Metric        | Kind  | By                                                   |
| ------------- | ----- | ---------------------------------------------------- |
| `a6g.tasks`   | gauge | `a6g.task.status`, `a6g.task.kind`                   |
| `a6g.members` | gauge | `a6g.role`: members at work                          |
| `a6g.merges`  | sum   | branches that landed                                 |
| `a6g.cost`    | sum   | `a6g.role`, `a6g.model`, in US dollars at API prices |
| `a6g.tokens`  | sum   | `a6g.role`, `a6g.model`, `a6g.token.type`            |

Sums count from the day it was connected. A task's trace is one span for the task, with its number, kind, outcome, rounds
and cost, and a span under it for each status it was in. Both name the team, its roles and their models. No task's words,
and nobody's name or address, are in either.

## The HTTP API and the MCP server: your programs, reading and steering

Both do the same few things, on the teams a token names, for up to 90 days, until you revoke it:

| Scope      | What it lets a program do                                                |
| ---------- | ------------------------------------------------------------------------ |
| `read`     | Read a team's state, tasks, requests, and the questions that wait on you |
| `requests` | Add a request                                                            |
| `answers`  | Answer a question as you, having read it as it stands                    |
| `control`  | Pause and resume the team                                                |
| `trail`    | Read the team's audit trail, to keep a copy elsewhere                    |

What the site asks for your authenticator's code for is in neither: deleting a team, its budget, allowing a commit, a
secret.

- **HTTP**: make a token on the site under Account, API tokens (it takes a code). `/api/v1/openapi.json` on your site
  describes every address. A token does no more than you may at that moment, and the audit log has what it did.
- **MCP**, for an assistant on this machine: `a6g mcp allow <name> --scopes read,requests --teams shop` shows a token
  once. Set the assistant's MCP server to the command `a6g mcp` with that token in `A6G_MCP_TOKEN`. A team's own
  members can't use it, whatever `team.json` allows them.

## Sending it to your SIEM

Your SIEM, or a small job beside it, fetches the audit trail; nothing is pushed. Make a token with the `trail` scope and
nothing else, for the teams you want, and ask every few minutes:

    curl -H "Authorization: Bearer $TOKEN" "https://your-site/api/v1/teams/shop/trail?after=1204&limit=1000"

You get `entries`, the oldest first, and `more`, true while there are later ones. Keep the last entry's `seq` and give it as
`after` the next time; leave `after` out the first time. An entry never changes, so one you have is one you needn't ask for
again. It says who by an id, never a name or an address, and carries the hash of the entry before it as `prev` and its own
as `hash`: a gap in `seq` is entries let go of after the days your organisation keeps, and a `prev` that isn't the last
`hash` you have means the trail was changed.

- Only a team in an organisation has its trail on the site, and the token's person must be one who may read it there. Of a
  team that moved, you get what was written since it came; what's before stays with the organisation it left, on that
  one's audit page.
- What an organisation does itself (roles, rights, its sign-in) is in a trail of its own, which no token reaches: export
  it from `/organisation/<id>/audit`.
- The first read of each day is in the installation's audit log, and in the organisation's trail.
- A token lasts 90 days at most, so note when to make the next one.
- For a team with no site, `a6g audit export <team>` on its machine writes every entry as JSON lines or CSV, and
  `a6g mcp allow siem --scopes trail --teams <team>` gives the same operation to a program there.
