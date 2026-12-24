# Changing what a team does: for developers

Most of it needs no code of the factory's: a team's hand-offs, checks, steps and roles are files in its own repository. The
reference for each is [team.md](team.md); this is where to start.

## A check of your own

Say every change to `package.json` must pass your licence script before it merges. In `.a6g/handoffs.json`:

```json
{
  "extends": "flow",
  "checks": {
    "licences": { "title": "Licences", "before": "merging", "when": { "path": ["package.json"] }, "do": ["run licences"] }
  },
  "steps": {
    "licences": { "run": "scripts/licences.sh", "gives": "check", "timeLimitMin": 5 }
  }
}
```

`scripts/licences.sh` passes with exit code 0. It runs in a throwaway copy of the commit, with no network and none of your
keys. Commit it to the integration branch, marked as a program (`chmod +x`): a branch can't bring its own. Then:

```sh
a6g handoffs check                       # every problem in the file
a6g handoffs try .a6g/handoffs.json      # what it would have done with the team's own history
git commit -am "Licences are checked"    # it holds from here
```

- **A pack** is the file yours starts from: `classic`, `flow`, `fast`, `regulated`, `upkeep`. Yours holds what differs.
  `templates/packs/` has them, as examples.
- **A step** is your command. It gives a check, findings (one JSON object a line) or a note. It can't merge or approve.
- **A role** is a file, `.a6g/roles/<name>.md`, and a `base` that says what it can do: `reads`, `judges` or `writes`. Register the team
  again after adding one.
- **A schedule** does something every hour, week, cycle or ten merges.

## A program that talks to a team

| You want to                               | Use                                                                                          |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| Read a team, add a request, answer, pause | The web app's API: `/api/v1`, described at `/api/v1/openapi.json`, with a token from Account |
| The same from an assistant here           | `a6g mcp` ([connections.md](connections.md))                                                 |
| Hear when something happens               | Signed webhooks                                                                              |
| Watch it                                  | `a6g status --json`, `/api/v1/status`, OpenTelemetry                                         |

```sh
curl -H "Authorization: Bearer $TOKEN" https://<your site>/api/v1/teams/shop/tasks?status=review
```

## Working on the factory itself

Node runs the TypeScript as it is; there's no build. `README.md` has the layout.

```sh
npm ci
npx tsc -p . && npx prettier --check .
node --test test/lead.test.ts
npm test
```

- A test imports `test/helpers.ts` before anything of the factory's, so that nothing it does reaches your own `~/.a6g`.
- What agents may not do is in `lib/policies.ts` and `lib/guard.ts`. A new rule comes with an example that `a6g check` proves.
- What a system does its own way (secrets, schedules) is in `lib/platform/`.
- A new command or setting goes in `docs/plans/parity.md`. A test holds you to it.

### When stored data changes form

A new optional field needs nothing. For anything else, add a step to `lib/data-steps.ts` and set `a6g.data` in
`package.json` to its number:

```ts
{ to: 2, oldest: 1, what: "every task has an owner", run: async (store) => { /* change each, and answer how many */ } }
```

- **It only adds.** The release before has to work with what it leaves, since a team may go back.
- What it makes useless is dropped a release later, by a step whose `oldest` says so.
- It may be stopped and run again, while the team works: change each document through `update()`, and pass over one already
  done.

### Making a release

Once, make the key, keep it off the machines teams run on, and publish its public half somewhere other than the releases:

```sh
openssl genpkey -algorithm ed25519 -aes256 -out release.key
openssl pkey -in release.key -pubout -out release.pub
```

Then, from a clean checkout of the commit, with `version` the same in `package.json`, `package-lock.json` and
`plugin/.claude-plugin/plugin.json`:

```sh
npm ci --ignore-scripts
node test/prove.ts
A6G_RELEASE_PASSPHRASE=… node deploy/release.ts --key release.key --out <an empty folder>
```

`npm ci` comes first because a release takes the packages as they are on the disk: it checks their versions against
`package-lock.json`, not their files. `test/prove.ts` follows [administrators.md](administrators.md) with a release of that commit, in an empty home. The last command
makes the files and uploads nothing. The same commit gives the same bytes, so someone else can make it again and
compare `SHA256SUMS`.
