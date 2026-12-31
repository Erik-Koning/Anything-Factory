// What the factory needs of the machine it runs on, and nothing else asks which system that is: darwin.ts and linux.ts
// each answer all of it, and index.ts picks the one for this machine.

// One job the system starts by itself, every so many seconds, one run at a time.
export interface Job {
  label: string;
  command: string[];
  cwd: string;
  env: Record<string, string>;
  everySeconds: number;
  log: string;
}

export interface Schedules {
  // Who runs the jobs, as it's called in words and in a log's name.
  name: string;
  // Whether the job's file is there, and whether the system has it loaded.
  installed(label: string): boolean;
  loaded(label: string): boolean;
  // Writes the job and loads it, in place of any it had. What went wrong, or null.
  install(job: Job): string | null;
  remove(label: string): void;
  // What would keep a loaded job from running, for a6g doctor; null when nothing would.
  caution(): string | null;
}

// Where the operator's keys are kept. Nothing puts a secret in a process's arguments.
export interface Secrets {
  read(service: string, account: string): string | null;
  // Why this process can't tell whether a key is kept, in the system's words; null when it can. A key that can't be read
  // since nobody is signed in, or since the login session this process began in is over, isn't one that was never given.
  trouble(service: string, account: string): string | null;
  has(service: string, account: string): boolean;
  store(service: string, account: string, label: string, secret: string): boolean;
  forget(service: string, account: string): void;
  // How safe that is here, for a6g doctor, where it's less than the name suggests; null when there's nothing to say.
  caution(): string | null;
}

// A Docker app: where it keeps its docker CLI, which a job's PATH lacks, and its engine's socket, in the home folder
// unless the path is whole.
export interface DockerApp {
  app: string;
  bin: string;
  sockets: string[];
}
export interface Command {
  command: string;
  args: string[];
}

// T3 Code's own service: the file that says it's one, and the PATH its agents get.
export interface T3Service {
  // What kind of service it is here ("launchd job").
  kind: string;
  file: string;
  installed: boolean;
  path: string;
  // The PATH an agent gets when the service sets none, in words.
  without: string;
}

export interface Platform {
  // This machine, and where its keys are kept, in the words people read: "this Mac", "Keychain".
  here: string;
  vault: string;
  // What to say went wrong when the vault wouldn't keep one.
  vaultFailed: string;
  schedules: Schedules;
  secrets: Secrets;
  notify(title: string, text: string): void;
  openUrl(url: string): void;
  // The Docker apps installed here, how one is started, and the command that starts the engine behind a socket no app
  // owns (null: none does). `cannotStart` says why, where that's known.
  dockerApps: DockerApp[];
  startApp(app: string): void;
  engineCommand(socket: string): Command | null;
  cannotStart(socket: string): string | null;
  // Where node may be by a path that outlives an upgrade of it, and the folders a job's PATH ends with.
  nodePaths: string[];
  binFolders: string[];
  t3Service(): T3Service;
  // A shell command held in (lib/steps.ts): it reads the system and `reads`, nothing else of the person's `home`, writes
  // only in `copy`, and has no network unless it's `open` or has a proxy. The command as it's run, or why it can't be held here.
  hold(command: string, to: Held): { argv: string[] } | { why: string };
  // The processes at work in a folder or under it: one a step left behind, or a program in a worktree that's to go.
  workingIn(folder: string): number[];
  // This person's programs that listen on a port, each with the folder it works in ("" when that isn't said).
  listeningOn(port: number): { pid: number; name: string; folder: string }[];
  // What another of this person's processes was started with, its words and its environment, on one line; "" when it
  // isn't said.
  startedWith(pid: number): string;
  // Whether a process whose parent is this one may have been left by its own, which has ended.
  mayBeLeft(parent: number): boolean;
}
export interface Held {
  copy: string;
  home: string;
  reads: string[];
  // Any host: for the operator's own commands that put the app somewhere (lib/release/run.ts). On a Mac that leaves out
  // what this machine's other programs listen on, but for `ports`.
  open?: boolean;
  ports?: number[];
  // Or one port of this machine and nothing else: the step's own proxy (lib/step-proxy.ts).
  proxyPort?: number;
}
