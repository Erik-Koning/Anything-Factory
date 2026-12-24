# The test bench

A change of model or prompt feels better or worse. `a6g bench` says which it was: it tries a role on code whose defects
are known, and counts what it found, what it reported that isn't a known defect, and what it cost.

It's the operator's: a run starts Claude sessions and spends money, or a subscription's allowance, so no agent on a team
may start one.

## Cases: `.a6g/bench.json`

`a6g bench import` makes them from the team's finished bugs: the commit each fix was merged on, the files the fix
changed, and the words of the bug's title. Bugs whose fix isn't in this checkout, changed only tests or changed more
than eight files are left out, and it says so. Run it again later and it adds what's new, leaving yours as you wrote
them.

```json
{
  "cases": [
    {
      "id": "t41",
      "commit": "3f9c2e1d0a…",
      "scope": "src/orders",
      "defects": [{ "id": "41", "what": "The total is a cent out", "files": ["src/orders/total.ts"], "words": ["total", "cent", "rounding"] }]
    },
    {
      "id": "empty-menu",
      "commit": "9b1d77c02e…",
      "ask": "Show a message when a day has no menu",
      "done": "npm ci && node --test test/menu.test.ts"
    }
  ]
}
```

| Key       | Meaning                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| `commit`  | The commit before the fix                                                                                               |
| `scope`   | Where to look. The role isn't told what's wrong, or that anything is                                                    |
| `defects` | What was wrong: where (`files`, or folders; `[]` for anywhere) and the `words` a finding of it would use                |
| `ask`     | For a case of work instead of defects: what to do                                                                       |
| `done`    | The command that shows it was done, run in the copy afterwards. It runs what the role wrote, on this machine            |
| `walk`    | For a walker, on a case of defects: `persona` (who they are), `goal` (what they want), `device` (`phone`, or `desktop`) |

**Read an import over before you trust it.** A finding counts as a defect when it names one of its files and uses two of
its words (three, where either side names no file). Words match by how they start. It's a simple rule that can be wrong
both ways, and yours to tune: `a6g bench show r1` lists every finding that matched nothing, and when you add a word to a
case, every run is scored again, the old ones too.

## Runs

```bash
a6g bench run --role reviewer --spend 20                               # as it is today
a6g bench run --role reviewer --prompt new-reviewer.md --spend 20      # with other instructions
a6g bench run --role reviewer --model sonnet --spend 20                # on another model
a6g bench compare r1 r2
```

Without `--spend` it says what it would run, and stops. Each case is one Claude Code session on a scratch copy of the
code at that commit, outside the repository. The copy has no history (the fix would be in it), none of the team's
`.a6g/` files and no secrets files. The session has the file tools and nothing else: no shell, no web, no plugins.

`--spend` limits the whole run. No case may take more than three times its even share, and none starts once the money is
gone. The figures are Claude Code's own estimate, and a session can pass its limit by a little, so a tenth is held back.

`compare` counts only the cases both runs answered. It also says how often a gap that size comes up by chance: with a
handful of cases, one or two defects either way mean nothing.

The roles it tries are the ones that read or write code: reviewer, security reviewer, UX specialist, tester, builder and
scaffolder. And the walker, who has only the app.

## Walkers

`a6g bench run --role walker` brings each case's app up as it was, in an environment of its own, has a walker use it and
takes it down again. It needs `environment.perBranch` in `team.json`, with `compose` or `script`
([branch-environments.md](branch-environments.md)); without it, it says so and stops.

```json
{
  "app": "http://localhost:${APP_PORT}",
  "cases": [
    {
      "id": "t41",
      "commit": "3f9c2e1d0a",
      "defects": [{ "id": "41", "what": "The total is a cent out", "files": [], "words": ["total", "cent", "rounding"] }],
      "walk": { "persona": "someone ordering lunch on a train", "goal": "order two sandwiches and pay", "device": "phone" }
    }
  ]
}
```

- **`app`** says where the app answers, with the environment's ports by name. Leave it out where there's one port.
- **`walk`** is all the walker is told. `a6g bench import` takes the goal from the bug's journey, for you to make plain; a case without
  one is left out. If they need to sign in, say as whom in `persona`: a test sign-in, never a real one.
- **What it has:** the walker's own instructions, and the factory's browser, at the device's size. It has no code, no shell
  and no other files, and it can't open the team's own app, which has the fix.
- **How it's scored:** as the others. A walker knows no file, so a finding is a defect by three of its words.

**What to know before you trust it.** The compose file or script is today's, run on the old code, and so is the snapshot of
the database: a case from before either changed may not come up, and it says why. Each environment counts toward
`most`, so leave room for one. If a run is cut off, its environment goes when its `hours` are up, or with
`a6g env down --branch a6g-bench/<run>-<case>`.
