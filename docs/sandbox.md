# Members in containers

Off by default. With `"sandbox": true` in `team.json`, every member but the planner runs in a Docker container of its
own: the same Claude Code, unchanged, started by T3 Code as before, with nothing of this machine in it but its work.
Without it, members run as you do, and the guard is a seatbelt, not a sandbox.

## Turning it on

1. Docker has to be running (Docker Desktop, Colima, Rancher Desktop or an engine on Linux), and it has to see your home
   folder. The board has to be the factory's own (`"board": "tasks"`).
2. In `team.json`: `"sandbox": true`, and `"hosts"`: the hosts members may reach, such as `registry.npmjs.org`. The
   model's API is always reachable; nothing else is. HTTPS only: a package registry or mirror on plain `http://` can't be reached.
3. For each subscription the members run on: run `claude setup-token` signed in to it, then
   `a6g subscriptions token <name>` and paste what it printed.
4. `a6g check`, then `a6g register`. The first time it builds the members' image, which takes a few minutes and
   about 5 GB of the engine's disk.

To go back: take `sandbox` out and register again.

`sandbox` can also be an object:

| Key      | Default              | Meaning                                                                                                |
| -------- | -------------------- | ------------------------------------------------------------------------------------------------------ |
| `image`  | `"node:24-bookworm"` | What members work in: a Debian or Ubuntu image with the tools your project needs. Claude Code is added |
| `memory` | `"4g"`               | Each member's memory, swap included                                                                    |
| `cpus`   | `2`                  | Each member's CPUs                                                                                     |
| `pids`   | `1024`               | How many processes a member may have                                                                   |
| `ports`  | `[]`                 | Ports of this machine members may reach on `localhost`, besides the app's own (`environment.health`)   |

## What a member can't do

| It can't                                 | Because                                                                                                                                                                                                                                              |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read your home folder, keys or shell     | They aren't there. It sees its worktree, the team's `.a6g/` (read-only), the factory (read-only) and a home folder of its own. What a command here reads for it, it reads only where the file really is in the team's checkout, never through a link |
| Read another member's worktree           | It isn't there. Branches are, through git                                                                                                                                                                                                            |
| Read another subscription's login        | Only the one token it runs on goes in                                                                                                                                                                                                                |
| Reach a host that isn't listed           | The container has no network. A process outside opens each connection, by name, on port 443 only, and passes nothing on until the TLS request names that same host. Addresses and this machine's networks are refused                                |
| Become root, or use Docker               | No capability, no way to gain one, a system it can't write, and no Docker socket                                                                                                                                                                     |
| Move the integration branch or another's | It commits to a git folder of its own. Its branches are brought here by a push that checks each object and each name; whose a branch is, is asked of git here. A name that differs only in capitals is refused                                       |
| Have this machine run something of its   | Git here runs no hook and no watcher from a member's checkout, a branch's tree or the merge queue's, T3 Code's git and yours included. A repository whose settings run one of its own files on each file's content gets no containers                |
| Write a verdict, or act as another role  | The records are read-only. `a6g` in the container asks a process outside, which knows the member's role from how it was started, asks the guard, and signs for each verdict who gives it                                                             |
| Forge a review or an allowance           | The command that records one signs it with a key kept with this machine's secrets, and the merge queue, the dispatcher and the checks after a merge take no other. Reviews from before the sandbox was on are asked for again                        |
| Ask about another team, or a folder      | `a6g` there takes the team's own name and nothing else, for every command                                                                                                                                                                            |
| Hold the team up                         | 16 factory commands of its run here at once at most, and a lock of the team's it holds is given back after two hours, whether it lets go or not                                                                                                      |
| Change another conversation              | T3 Code gets the one it started (or the first the session names), in this worktree's folder, and never over a file the container didn't make                                                                                                         |
| Start a member                           | T3 Code's tools aren't there                                                                                                                                                                                                                         |

`test/broker.test.ts` and its neighbours play a member that tries these against the process outside, without Docker;
`test/escape.test.ts` tries to get out of real containers.

## What else runs in a container

A branch's code nobody has reviewed yet runs in one of the team's, or not at all:

- the merge queue's gate, and a branch's migrations;
- **the team's own steps** (`.a6g/handoffs.json`) and a test a responder brings, with only the hosts the step lists.
  Without the sandbox a step is held on this machine, where macOS lets it see what your other programs were started
  with, keys in their environment included;
- **not previews.** One is made by your own script on a branch's code, with the network open and your keys for the
  host. `"previews": "allow"` with the sandbox on is a problem `a6g check` and `a6g doctor` name. A preview from before
  you turned it on is taken down with the integration branch's script.

## What it doesn't cover

- **The planner** runs as you do, under the guard: it starts members and holds the board. A planner that sets out to pass
  for someone else is held by the guard alone.
- **What's merged runs here.** The team's own scripts on the integration branch (`environment.script`, `afterMerge`,
  `finish`, `progress`), the team's suite and page walks after a merge, and your release commands at the commit you agreed
  to. List them under `critical` if you want a second look at each change.
- **A branch's own environment** ([branch-environments.md](branch-environments.md)) runs in containers your compose file
  describes, not in the members' own. They have the network Docker gives them: the internet, and on most engines the ports
  of this machine.
- **What a member reads can leave** through a host you list. The name in the TLS request is checked; what's said inside
  it isn't seen, and a large host's servers can pass a request on to another of its customers. List few, and none a
  stranger can write to.
- **Its own login.** Claude Code and the member's commands run as the same user, so a member that sets out to can read
  the token it runs on. It's good for the model and nothing else of the account's. `a6g subscriptions token <name>
--clear` forgets it here; end it in the account's settings.
  For an API key or a cloud's ([other-routes.md](other-routes.md)) the same holds, and it spends money.
- **Its own words.** A member writes its own conversation, so what T3 Code shows of it is what it says.
- **Containers share the kernel** of the machine they run on: on a Mac, of the engine's virtual machine.
- **Disk.** Nothing limits how much a member writes to `/tmp` or its worktree, and every container of the engine shares
  one disk, your databases' among them: a full one stops them all. A member doesn't start with under 1 GB free, and the
  image isn't made with under 7 GB. Give the engine room.

## What's different for members

- Packages are Linux ones: `worktreeSetup` runs in a container too, so a worktree's `node_modules` isn't for your Mac.
- T3 Code's browser and thread tools aren't there. Members look at pages with `a6g pages shots`, and a walker only with
  `a6g walk look`: it can't click through a journey. A team that relies on walks is better without the sandbox for now.
  With whole journeys it's refused: a panel's walkers need the factory's browser on this machine.
- Your repository's own git hooks (husky and the like) run where the member commits, in its container. In its worktree they
  no longer run for you or T3 Code: the factory turns them off there, in that worktree's settings.
- Submodules, and clones made with `git clone --shared`, aren't supported: `a6g check` says so.
