# Making a release

For whoever keeps Anything Factory: from a finished branch to the site, the Macs and the teams on it. Each step is one
that has gone wrong. Installing and upgrading somebody else's copy is in [administrators.md](administrators.md).

The order matters. The site goes first, since a newer site understands an older Mac, and a Mac may ask a newer site for
what an older one doesn't have. The teams go last, one at a time.

## 1. The checks

```sh
npm test                                     # the factory: types, then every test
npx prettier --check .
cd web && npm test && npm run test:e2e       # the site: types, unit, integration, then in a browser
```

All of CI green on the commit, both systems. It says when a test was left out for want of a browser or a container; a
green run with tests left out isn't green.

If a role's instructions or its default model changed, run the bench ([bench.md](bench.md)) on a team that has cases:
once as the last release had it (`--prompt`, `--model`), once as it is now, and compare the two. It spends money.

## 2. The version

1. The same number in `package.json`, `plugin/.claude-plugin/plugin.json` and `deploy/chart/Chart.yaml` (`appVersion`);
   a test keeps them equal.
2. `CHANGELOG.md`: "Unreleased" gets the number and one line that says what it's about.
3. Commit, merge to `main`, push, and wait for its checks. Tag it `v<version>` and push the tag.

## 3. The site

What it needs new from its database comes first: `web/README.md`, Atlas, and then `npm run create-indexes` as an
operator. A page that reads what its user may not read fails for everyone. 0.10.0 needs one more: `remove` on `machines` in
the task graphs' database, to take a Mac that's gone for good off a team's list.

```sh
cd web
export AWS_PROFILE=<the account's profile>
export A6G_WEB_SENDER=<the address its email comes from>
export A6G_WEB_ALERTS=<who hears when it stops answering>
export BUILDX_BUILDER=a6g-rosetta            # on Apple silicon
# Each stage has an address of its own, so it's given with the stage, never for both.
A6G_WEB_DOMAIN=<dev's domain> npm run deploy -- dev --look      # only looks: what would stop it, all at once
A6G_WEB_DOMAIN=<dev's domain> npm run deploy -- dev
A6G_WEB_DOMAIN=<production's domain> npm run deploy -- production
```

It refuses what has gone wrong before, or would: files nobody committed, a commit that isn't pushed, an AWS account that
has no production site (`A6G_WEB_ACCOUNT` says it's the right one), version 1 of `aws`, Docker asleep, an address that's
another stage's, a deploy that would take a stage's address away, and production without its alarm. After, it asks the site
for its sign-in page and its database, and AWS for the alarm.

Then look yourself: sign in, open a team, open Machines.

**Back:** check out the commit that ran before and deploy it. Data only ever gains, so an older site reads what a newer
one wrote.

## 4. This Mac, and the others

```sh
a6g self-install          # the new version beside the old ones; the commands and the watchdog move to it
a6g doctor
```

On each Mac that runs a team. A team keeps the version it's pinned to until the next step.

**Back:** `a6g versions use <the version before>`.

## 5. The teams

One first, for a day:

```sh
a6g upgrade <team>        # it waits for its members, moves the pin, and commits it
a6g status <team>
```

On a team that several Macs work on, the lead first, then `a6g register` on each of the others. Give none of them a limit
of its own before all of them have it: a factory older than 0.10.0 passes over one, and drops it at its next `a6g budget`.

**Back:** `a6g upgrade <team> --back`.

## Backups

- **A team:** `a6g backup`, on a schedule from its `team.json`, and `a6g restore … --rehearse` to know it works
  ([administrators.md](administrators.md)).
- **The site's accounts** (`a6g_web`: people, their sign-ins, the audit log) are in no team's backup. Keep the database's
  own backups on for the cluster, or take one yourself before a release:

  ```sh
  mongodump --uri "<an operator's connection string>" --db a6g_web --gzip --archive=a6g_web-$(date +%F).gz
  ```

  It holds addresses and password hashes: keep it where you'd keep those. To know that it works, put it back under
  another name and count: `mongorestore --uri … --gzip --archive=<the file> --nsFrom 'a6g_web.*' --nsTo 'a6g_web_try.*'`,
  then drop `a6g_web_try`.
