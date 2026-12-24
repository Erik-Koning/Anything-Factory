# For a security review

What the factory's agents can and can't reach, where data goes, where keys are, and what's recorded. It says what's missing
as plainly as what's there. To report a hole: [SECURITY.md](../SECURITY.md).

## The parts

- **The factory** is a command-line program and Claude Code hooks on machines you own. It opens no port, except on
  `127.0.0.1` while you run `a6g serve` (its `--host` can widen that) or have [signed events](connections.md) connected.
- **Agents** are Claude Code sessions that T3 Code starts on those machines, as the user who runs the factory.
- **The web app** is optional: a site you host, with its own database, for people to see teams and answer them. It can't
  reach into a machine. Machines ask it.
- **MongoDB** is optional for one machine and needed for the web app, or for a team on several machines.

There's no service of ours in between, and the factory sends no usage data to anyone. Claude Code and T3 Code are other
companies' programs, with settings of their own for that.

## What agents can reach

There are two levels, and the difference matters:

|                             | As installed                                                                           | With [`sandbox`](sandbox.md)                                      |
| --------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| What holds an agent         | **The guard**: rules on each tool call. A seatbelt for agents that follow instructions | A container per member, and the guard                             |
| Files                       | Refused by rule: secrets, `.env`, other teams, the factory's own files                 | Its worktree. Nothing else of the machine is there                |
| Network                     | Refused by rule in the shell, but for hosts you list. Claude's own web tools can read  | None, but for the model and hosts you list, by a proxy outside it |
| Production, cloud, payments | Refused until you unlock each policy                                                   | The same, and the credentials aren't there                        |
| Its own review or allowance | Refused by rule                                                                        | Signed with a key it can't read                                   |
| A program that sets out to  | **Can get past the guard**: it runs as the user                                        | Is held by the container                                          |

The guard fails closed: a call it can't judge doesn't run. The planner always runs outside the sandbox, as the user. So do
the team's own scripts from the integration branch.

What to put outside the agents' reach, whatever level you run: production credentials (keep them off the machine), branch
protection with a required reviewer, and a source-control token that can do only what the team needs.

### What outsiders can say to an agent

A stakeholder's request, a tracker's ticket, a chat message, an error report: each is shown to agents fenced and marked as
data, with control characters taken out, and only after the planner has judged it. That lowers the chance that planted
instructions are followed. It isn't a proof, which is why the limits above don't depend on it.

## Where data goes

| From      | To                                                   | What                                                                                  | When                             |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------- |
| Agents    | Anthropic, or [the route you chose](other-routes.md) | What Claude Code reads to do its work: code, tasks, command output                    | Always. It's how the work's done |
| The team  | Your Git host                                        | Commits, and pull requests where you turn them on                                     | With `push`                      |
| Install   | Package registries                                   | Names and versions of the project's packages                                          | Installs, and the package audit  |
| The team  | Your MongoDB                                         | Tasks, requests, stakeholders' names and addresses, decisions, usage                  | With `tasks.store` `"mongo"`     |
| A machine | Your web app                                         | Its teams, versions, health, and its subscriptions' names, limits and sign-in address | Once you link it                 |
| The team  | You                                                  | Questions and alerts, by email (Resend) or WhatsApp                                   | Once you connect one             |
| The team  | Your tracker, chat, webhooks, OpenTelemetry          | [connections.md](connections.md) says what each carries                               | Once you connect one             |
| A machine | An uptime service                                    | That it's alive                                                                       | Once you connect one             |
| Nobody    | —                                                    | A support bundle and a backup are files. You decide where they go                     |                                  |

## Keys

| Key                                     | Where it is                                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| The factory's own, and connections'     | macOS Keychain; on Linux the desktop's keyring, or a file encrypted with a key kept elsewhere |
| Claude and Git sign-ins                 | Where Claude Code, `gh` and Git keep them                                                     |
| The app's secrets, set from the web app | Sealed in the browser to the team's machine, which stores them. The site never has the value  |
| Commands in `release.json`              | Sealed to the machine; passed only to the command that names them                             |
| API and MCP tokens                      | Only a hash. Up to 90 days, named teams, listed scopes                                        |
| The web app's                           | Its environment: the database, its auth secret, mail                                          |
| Releases                                | An Ed25519 key its owner keeps. The public half is what the installer is given                |

A program that runs as the user can read what the user can, keys in a keychain included. Give each key no more than its
use needs. Branches with a live key's shape in them don't merge; a secret with no shape of its own isn't seen.

## What's recorded

- **Each task's history**: every move, by which role or person, when, and the commit. `a6g task show <id>`.
- **Each review** and security review, tied to the exact commit. A changed branch needs another.
- **The operator's decisions and allowances**, and what the team decided in their place, with reasons.
- **Each merge**, asked for and refused, in the team's `merges.log`; what code and the watchdog did, in theirs.
- **On the web app**, an audit log: sign-ins, second factors, new addresses, roles, answers, pauses, budgets, secrets set
  (never the value), tokens and what they did, with IP address and device. The app only adds to it and reads it. Kept 400
  days (`AUDIT_RETENTION_DAYS`).

- **An audit trail** of what people, code, agents and machines did, each entry sealed to the one before, for a team in an
  organisation or with `tasks.trail` on. `a6g audit verify` says whether any was changed or taken out.

**What isn't:** the guard's refusals aren't kept in one place; they're in the agent's own thread in T3 Code. The records on
a machine are files its user can change, and only the sandbox signs the ones a merge depends on. Whoever administers the
web app's database can change its audit log. Send copies to a system of your own if you need more. Each Mac on a shared
team has the task graph's credentials, so its user can write approvals and asks there; a team's leading Mac takes only
what the web app signed once you say so (`a6g connect app --signed`).

## A list of controls, by SOC 2's criteria

The factory holds no SOC 2 report, and none of this has been looked at by an auditor. The list is where to start: what
exists, what shows it, and what's yours or missing. Criteria are the AICPA's 2017 trust services criteria, in our words.

| Criterion                                 | What there is                                                                                                               | What shows it                                      | Missing, or yours                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------- |
| **CC1** Control environment               | A constitution and one role each for agents                                                                                 | `CONSTITUTION.md`, `plugin/agents/`                | Yours: people, training, policies. Nothing here covers staff              |
| **CC2** Communication                     | Questions, digests and alerts to a named owner; a way to report a hole                                                      | The inbox, `SECURITY.md`                           | A public status page and notices to customers                             |
| **CC3** Risk assessment                   | Each change has a risk, and what it touches is worked out                                                                   | `a6g blast`, the task's risk                       | A register of the company's risks                                         |
| **CC4** Monitoring of controls            | The guard proves its own rules before a team runs                                                                           | `a6g check`                                        | An outside penetration test: none has been done                           |
| **CC5** Control activities                | Denied by default; you unlock a policy per team                                                                             | `team.json`, in Git                                | A yearly review of what's unlocked                                        |
| **CC6.1** Access to systems               | Roles per team, and an organisation's own; a second factor for admins; the guard, and the sandbox                           | Web unit tests of access, `test/escape.test.ts`    | The sandbox is off until you turn it on                                   |
| **CC6.2, CC6.3** Giving and taking access | Invitations, roles, bans; single sign-on and provisioning for an organisation; a token does no more than its person may now | The audit log                                      | Reviewing access on a schedule                                            |
| **CC6.6** The boundary                    | No way in to a machine; the site answers only its own proxy                                                                 | `ORIGIN_SECRET`, `web/server/origin-check.ts`      | The network around your hosts                                             |
| **CC6.7** Data in transit and leaving     | https for all but `localhost`; hosts you list                                                                               | The guard's rules, the sandbox's proxy             | Backups aren't encrypted; the disk they're on should be                   |
| **CC6.8** Unwanted software               | Releases signed, with digests and a bill of materials; the installer refuses others                                         | `test/release-files.test.ts`                       | Code signing for macOS                                                    |
| **CC7.1** Finding weaknesses              | The package audit of each app; security review of sensitive paths                                                           | Findings on the board                              | The same audit of the factory itself, on a schedule                       |
| **CC7.2** Watching for trouble            | The watchdog, `a6g status --json`, `/api/v1/status`, a heartbeat                                                            | Their output, and your monitor's                   | One place for the guard's refusals; alerts on odd sign-ins                |
| **CC7.3, CC7.4** Incidents                | A pause stops a team; faults in the live app become tasks                                                                   | The task's history                                 | A written plan, and practising it                                         |
| **CC7.5, A1.2, A1.3** Recovery            | Backups on a schedule, a timed rehearsal, a second machine that takes over                                                  | `a6g restore --rehearse`, its line in `a6g status` | A rehearsal on a schedule; the web app's own database is yours to back up |
| **CC8.1** Changes                         | Nothing merges without its checks and a review of that commit; `regulated` adds a person                                    | `merges.log`, the reviews, `a6g handoffs history`  | In other packs, a change can merge with no person having seen it          |
| **CC9.1, CC9.2** Disruption, suppliers    | Limits on spend; going back a release                                                                                       | Budgets, `a6g upgrade --back`                      | Agreements with Anthropic, your cloud and mail provider                   |
| **C1.1, C1.2** Confidential data          | A support bundle that names nobody; retention of the audit log                                                              | `test/support.test.ts`                             | A schedule for deleting a team's data. Unregistering keeps it             |

"What shows it" is evidence that the control exists. An auditor will also want evidence that it worked over months, which
only a factory in use has.
