# Running the factory: for administrators

How to install Anything Factory, keep it well, and get it back. The commands under each heading are run as written by
`test/prove.ts`, in an empty home with nothing of the source on its path, so what's here is what works. Put your own names
where `<…>` stands; `shop` is a team of your own.

## What it needs

- Linux (with systemd) or macOS, and **a user of its own**. Everything runs as that user: nothing here needs root.
- Node 22.18 or later, `git`, `sqlite3` and `tar`.
- [T3 Code](https://github.com/pingdotgg/t3code) running as a service, and Claude Code, signed in. `package.json` (`a6g`)
  has the versions this release supports, and `a6g doctor` says whether yours are.
- On Linux, `loginctl enable-linger <user>`, once: without it that user's services stop at their last sign-out.
- 20 GB free at least: each member at work has a copy of the repository and of what it installs.

## Install

A release is a folder of files: the factory (`.tar.gz`), what's in it (`.cdx.json`), `install.sh`, `SHA256SUMS` and its
signature. Get the **public key** releases are signed with from somewhere other than that folder.

<!-- prove: install -->

```sh
cd <the folder with the release's files>
sh install.sh --key <release.pub>
```

It unpacks nothing until the signature holds and every digest matches. The factory goes into `~/.a6g/versions/<version>`,
beside the ones before it, and `a6g` into `~/.local/bin`: put that on your `PATH`. Then:

```sh
a6g doctor
```

To check the files yourself first, `install.sh` too:

<!-- prove: check -->

```sh
cd <the folder with the release's files>
node -e 'const c = require("crypto"), f = require("fs"); process.exit(c.verify(null, f.readFileSync("SHA256SUMS"), f.readFileSync(process.argv[1]), Buffer.from(f.readFileSync("SHA256SUMS.sig", "utf8"), "base64")) ? 0 : 1)' <release.pub> && echo "signed"
shasum -a 256 -c SHA256SUMS || sha256sum -c SHA256SUMS
```

## A team

<!-- prove: team -->

```sh
a6g init ~/code/shop --no-interview
cd ~/code/shop-a6g
git add .a6g && git commit -m "Anything Factory team: shop"
a6g check
a6g register
a6g start shop
```

`init` drafts the team's rules in `.a6g/`; read them and finish them before the commit ([team.md](team.md) has every
setting; without `--no-interview` an agent asks you and does it). `start` also installs the watchdog, which looks after
every team here once a minute: a systemd user timer on Linux (`ca.a6g.watchdog.timer`), a launchd agent on macOS.

## Is it well?

| Ask                      | For                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| `a6g status`             | a person: each team, its planner and members, what holds it up, its last backup                          |
| `a6g status --json`      | a program: `status` is `ok`, `degraded` or `down`, `wrong` names each thing; it exits 1 when there's any |
| `/status` on the web app | a person who isn't at the machine                                                                        |
| `/api/v1/status`         | a monitor, with an API token (`read`): the site's database and each team; 503 when they're down          |
| `a6g connect heartbeat`  | being told when the whole machine stops, by a service outside it                                         |
| `a6g support`            | whoever helps you: versions, checks, errors and settings in a file, with nothing in it of whose it is    |

A support bundle is written and sent nowhere. It's made only of listed settings and the factory's own sentences, with `…`
where a name, a path, a number that could be anyone's or a task's words were. Read it before you send it.

## Back up

<!-- prove: backup -->

```sh
a6g backup shop --to <a folder on another disk>
```

One file holds the team's tasks, requests, stakeholders, decisions, usage, audit trail, settings, reviews and records. For
one on a schedule, set `"backup": {"every": "1d", "keep": 14, "to": "<a folder on another disk>"}` in `.a6g/team.json` and register
again; you're told when one fails.

- **The code isn't in it.** Git keeps that: have the team push (`push` in team.json). A backup says how many commits are
  on this machine alone.
- **No key is in it.** After a restore you connect them again. A value that looks like a live key is left out of
  whatever holds it, and named. If it's in the audit trail, the whole trail is left out, since one entry can't be taken
  from it.
- **Nor are these:** the organisation's own rules (they belong to the installation), what one machine has for itself
  (threads, what was running, the lead's lease), and the pictures and whole output that checks and walks left. The web
  app's accounts are in its own database, which is yours to back up.
- **It isn't encrypted**, and it has stakeholders' names and addresses. It's readable by its owner alone; keep it somewhere
  you'd keep those.

A backup nobody has restored is a hope. This restores one into a temporary place, holds every document and file against
it, says how long it took and throws the copy away:

<!-- prove: rehearse -->

```sh
a6g restore <the backup> --rehearse
```

## Restore

On a machine with the factory installed and nothing of the team. If the old machine might still run the team, stop it
there first: two would work on one repository.

<!-- prove: restore -->

```sh
git clone -b a6g/next <the repository> ~/code/shop-a6g
a6g restore <the backup> --into ~/code/shop-a6g
cd ~/code/shop-a6g
a6g check
a6g register
a6g start shop
```

It never writes over anything: not a registered team, not a run folder, not a database that has the team's tasks.
Stopped half way, the same command goes on. A team that was paused comes back paused (`a6g resume shop`).

The audit trail comes back entry for entry where the team has none, with one more that says it was restored, so
`a6g audit verify` still holds. If the team took only signed asks and this machine takes any, `restore` says so:
`a6g connect app --signed` before you start it.

## Upgrade, and go back

<!-- prove: upgrade -->

```sh
cd <the folder with the new release's files>
sh install.sh --key <release.pub>
a6g upgrade shop
cd ~/code/shop-a6g && git commit -am "Factory upgraded"
```

Teams move one at a time, each when you say. The members under way finish on the old release. When a release keeps the
data in another form, `upgrade` backs the team up first and stops, with nothing changed, if it can't. The new form is
always one the release before can work with, so this takes the team back, with the work it did meanwhile:

<!-- prove: back -->

```sh
a6g upgrade shop --back
cd ~/code/shop-a6g && git commit -am "Factory put back"
a6g versions use <the version before>
```

The last line moves the machine's own commands and watchdog, once no team is on a later release. One release back is what's
promised; further back is refused where the data no longer fits. Upgrade every machine of a team before you upgrade it
twice.

**To go forward again**, name the later release: `a6g upgrade shop <version>` moves the team. For the machine,
`a6g versions use <version>`, unless you went back to 0.8.38 or earlier: those only list what's installed, whatever you
write after `versions`. From one of those, install the later release again (`sh install.sh --key <release.pub>`, or
`node bin/a6g.ts self-install` in its checkout).

## A second machine that takes over

A team whose tasks are in MongoDB can have a machine stand by. On the lead, in `.a6g/team.json`:

```json
"tasks": { "store": "mongo", "lead": "studio", "standby": ["mini"], "takeOverAfter": "20m" }
```

Run `a6g register` there first: the first lease is only ever the machine's that `tasks.lead` names. `mini` needs all the
lead has: a clone, `a6g connect mongo`, the keys the team uses, and `a6g register` after each change to the rules. If the
lead takes only signed asks, `mini` must too (`a6g connect app --signed`), or it can't take over: `a6g status` on `mini`
says so ahead of time.

What a machine keeps on its own disk isn't shared, so make these again on `mini`: each connection the team has, with its key
(`a6g connect jira --team shop`, say), and the secrets of its releases (`a6g release secret <name>`). `a6g status` on
`mini` names each one it would lead without, and the command that adds it. Signed events only reach the machine your tunnel
or proxy points at: point it at the one that leads. Then:

- With `takeOverAfter`, it takes over by itself once `studio` hasn't been heard from for that long. Without it, you're
  told after 15 minutes, and `a6g start shop --take-over` on `mini` does it.
- Only one machine ever leads. The lead holds a numbered lease in the store, and each merge and each write asks for it. A
  lead that wakes up after another took over can't merge: its push is refused, and what it had committed and not pushed is
  kept on a branch, `<prefix>/left-<machine>-<number>`.
- Which machine leads is asked of the store, whatever a machine's own settings say. While that isn't known, nothing is
  merged and nothing is undone.
- Reviews and checks live on the machine that made them, so the new lead asks for them again for branches in review. On a
  team that merges through its host, what the old lead had open there is withdrawn, and opened again by the new one.
- On a team that takes only signed asks, a new lead goes by what a signature proves. A budget or an agreement you gave at
  the old lead's own terminal has none: you're told which to give again. A pause is kept.
  The same goes for approvals: one given on the web app stands, and one the old lead's own approver gave is put to the
  approver again. An organisation's rules are taken only if the web app signed them, and `a6g status` on `mini` says
  ahead of time if they aren't: save the organisation on the web app, which signs it.
- **A release stays with the machine that put it live**, since its keys and commands are there. `a6g release` on the new
  lead says which one is live and on which machine: `a6g release rollback` there takes it back. Only the lead puts one
  live. If you take one back on the old machine, the new lead isn't told.
- After a takeover, the new lead's chat posts what still waits on you again, and its webhooks may send the last day's
  events a second time, under the same ids.
- **If that machine is gone,** `a6g release rollback --to <commit>` on the new lead takes it back, from your own terminal. It
  runs only the scripts you trusted there and the secrets kept there, so do both ahead of time, on each machine that may
  lead: `a6g release trust`, and `a6g release secret <NAME>` for each one `production` names. It shows which files between the
  two commits change the database, and says what it can't know: whatever else the other machine's deploy changed. You type
  production's name, and it's recorded and watched like any other.
- A machine that no longer leads still removes what its own rehearsal left, and nothing else. Its previews and branch
  environments stay up: `a6g release down <preview>` and `a6g env down --branch <b>` there.
- The old machine stands by when it's back. `a6g start shop --take-over` there gives it the lead again.
- To stop having a standby, take `tasks.standby` out, name the machine that leads now in `tasks.lead`, and `a6g register`
  on that machine first: it lets the lease go. Until it has, no other is registered.
- If the lead is gone for good before `mini` ever stood by, name `mini` in `tasks.lead` and register there.
- What isn't noticed: a lead whose T3 Code is down but whose watchdog still runs. It alerts you, and isn't taken over from.

## Who did this, and who may

On a team with an audit trail, taking over, letting the lease go, restoring, upgrading, going back and `a6g versions use`
each leave an entry. What the factory changes on the way is written as the factory's doing, not yours.

None of them is refused to anyone who can run them on that machine, even where your organisation names who may run its
teams: they're for when the web app, or a machine, is gone, and nobody could be asked. Keep who can sign in to those
machines as short as the list of who may run the teams.

## The web app, and a cluster

The web app is a container of its own (`web/Dockerfile`), and `deploy/chart` is a Helm chart for it and, if you want one in
the cluster, for a team's lead (`deploy/lead/Dockerfile`). **You build the images; none is published, and these two were
written and rendered without being built or run**, so try them somewhere that doesn't matter first.

```sh
helm install factory deploy/chart --set web.image=<image> --set web.url=<https address> --set web.secret=<Secret>
```

`web/server/config.ts` lists what the Secret must hold. The proxy in front has to set the viewer's address in
`x-a6g-viewer-ip`, and `ORIGIN_SECRET` in `x-a6g-origin`: the app refuses a request without it. The lead's pod keeps its
home on a volume and is named `<release>-lead-0`, which is what `tasks.lead` calls it. A new
image adds its release beside the ones there, and each team still moves with `a6g upgrade`, run in the pod. The pod is
started again when its watchdog hasn't gone round for half an hour. It has no Docker, so no `sandbox`, no branch
environments, and no page checks.

## Take it off

`a6g unregister shop` takes a team off and keeps its records. It refuses while something is up that nobody else takes down (a
release being watched, previews, branch environments, what a rehearsal left), and lists it with the command for each;
`--force` leaves it as it is. Its connections and their keys stay on the machine too: it names each, with the command
that ends it. `a6g watchdog remove` stops the watchdog. Then `~/.a6g`, and
`~/.local/bin/a6g`, are all there is; on Linux its keys may also be in `~/.config/anything-factory`.
