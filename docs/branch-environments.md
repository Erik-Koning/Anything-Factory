# An environment for each branch

Off by default. A team has one environment (`a6g env up`), used one run at a time. With `environment.perBranch` in
`team.json`, a branch can also have one of its own: the team's compose file or script brought up on a fresh checkout of
the branch, on ports of its own, with a copy of the database and the branch's migrations run on the copy.

```json
"environment": {
  "perBranch": {
    "compose": "docker-compose.yml",
    "ports": ["APP_PORT", "DB_PORT"],
    "vars": { "DATABASE_URL": "postgres://app:app@localhost:${DB_PORT}/shop" },
    "database": { "engine": "postgres", "service": "db", "snapshot": ".a6g/snapshots/dev.sql", "data": "made-up" },
    "migrate": "npm ci && npm run migrate",
    "migrations": ["^db/migrations/"]
  }
}
```

The planner runs `a6g env up --branch <b>` and `a6g env down --branch <b>`; `a6g env status` lists the ones that are up.
One goes when its branch merges, when its branch is gone, or when its time is up, while the team is paused too.

| Key            | Default         | Meaning                                                                                                                                                                                       |
| -------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compose`      | none            | A compose file in the checkout. Paths in it are read from the branch's checkout; the file itself is the integration branch's                                                                  |
| `script`       | none            | Instead of `compose`: a command run from the team's checkout with `up`, then `load <snapshot>`, and `down` at the end. `A6G_ENV` is a name for this one, `A6G_ENV_TREE` the branch's checkout |
| `ports`        | `[]`            | Variables that each get a free port of `range`, for the compose file (`"${APP_PORT}:3000"`), the script and `migrate`                                                                         |
| `range`        | `"42000-42999"` | Where those ports come from. Teams on one machine never get the same one                                                                                                                      |
| `vars`         | `{}`            | The team's own variables for them, with the ports as `${NAME}`. With `migrate` and a server's database, the one that says where the copy is has to be here, on one of `ports`                 |
| `database`     | none            | `engine` (`postgres`, `mysql`, `mongodb` or `sqlite`), `snapshot`, `data` and, with compose, the `service` it's loaded into. For SQLite, `file` is where the copy goes in the checkout        |
| `migrate`      | none            | Runs the branch's migrations on the copy. The checkout is fresh, so it installs what it needs. With the sandbox on it runs in a container                                                     |
| `migrations`   | `[]`            | Patterns of paths. A branch that changes one merges only once its migrations ran on a copy at that commit                                                                                     |
| `most`         | `2`             | How many are up at once                                                                                                                                                                       |
| `hours`        | `24`            | How long each stays                                                                                                                                                                           |
| `timeLimitMin` | `30`            | How long each command of one may take: its `up`, its load, its migrations                                                                                                                     |

**The snapshot is yours to make, and holds made-up or scrubbed data only.** `data` says which, and nothing runs without
it. The factory can't check it for you. Name a file in the checkout, or anywhere on this machine:

- Postgres: `pg_dump` as SQL, or its custom format (`-Fc`)
- MySQL: `mysqldump <database>`
- MongoDB: `mongodump --archive`
- SQLite: the database file

A file ending `.gz` is unzipped on the way in (not for SQLite). The names and passwords in the compose file are read as
the official images take them (`POSTGRES_USER`, `MYSQL_ROOT_PASSWORD` and so on).

**Only what you name goes in.** The script, `migrate` and the compose file get the ports, `vars`, `PATH`, `HOME` and the like,
and nothing else of your shell: a `DATABASE_URL` set there would send a branch's migrations to it. If `migrate` needs a
token (a private npm registry), name it in `vars`.

**The compose file is made the branch's own.** Paths in it are the branch's checkout. A volume or network with a `name`
or `external: true` becomes a new, empty one under the branch's project; `container_name` is dropped; and the image a
service builds is named by the project, not by its `image`. What reaches further is refused, and the message says which
line: a folder or file outside the checkout, a volume's `driver_opts`, `privileged`, this machine's network, processes or
devices, and any setting the factory doesn't know. The files yours extends or includes are the team's too.

A branch's containers are built from its own files, so its code runs in them. A branch with a link that leads out of the
checkout gets no environment, and it's looked at again once its migrations have run. A `.env` it brings isn't read for the
compose file. With the sandbox on, a service can't write a folder that another one is given a part of, and the
repository has to be one the sandbox covers ([sandbox.md](sandbox.md)).

**It goes down the way it came up,** also when `team.json` has changed since: compose by its project, or the same script told
the same variables.

**A command that hangs is stopped** at `timeLimitMin`, with all it started. You're told, and what was up of it is taken down.
You're also told once of one that won't come down: it's tried again each hour, and counts as up until then. Once you've
taken it down yourself, `a6g env down --branch <b> --gone` strikes it off. That's the operator's.
