// Which member a command is run for, in words that no session on this machine can make up. A verdict says what may be
// merged, so with the sandbox on it's taken only from its member's own container. The process that holds the channel
// into that container (broker.ts) signs who the member is and which process it is itself; the command checks the
// signature, and that this very process started it: the words are of no use to anyone who reads them.
import { attested, genuine, type Signed } from "../attest.ts";
import type { Team } from "../config.ts";
import { sameProcess, startOf } from "../lock.ts";

interface Asking {
  role: string;
  pid: number;
  started: string | null;
}
type Whose = Pick<Team, "name" | "sandbox">;

// For the environment of a command this process starts for a member.
export const askingFor = (team: Whose, box: string, role: string): { A6G_ASKING: string } => {
  const asking: Asking = { role, pid: process.pid, started: startOf(process.pid) };
  return { A6G_ASKING: Buffer.from(JSON.stringify(attested(team, "asking", box, asking))).toString("base64url") };
};

// Whether this command was started for the member it says it's for, from its container.
export function askedFromBox(team: Whose): boolean {
  const { A6G_BOX: box, A6G_ROLE: role, A6G_ASKING: words } = process.env;
  if (!box || !role || !words) return false;
  try {
    const asking = JSON.parse(Buffer.from(words, "base64url").toString("utf8")) as Signed<Asking>;
    return genuine(team, "asking", box, asking) && asking.role === role && asking.pid === process.ppid && sameProcess(asking.pid, asking.started);
  } catch {
    return false;
  }
}
