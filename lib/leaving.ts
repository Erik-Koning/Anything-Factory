// Whether this machine is leaving a team it builds for (lib/commands/macs.ts): the run folder's `leaving`, from when it's
// asked until the team is off this machine, or the ask is withdrawn or replaced (lib/macs.ts). Nobody is started here
// meanwhile.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = (run: string): string => join(run, "leaving");
export const leaves = (run: string): boolean => existsSync(file(run));
export function leaving(run: string): void {
  mkdirSync(run, { recursive: true });
  writeFileSync(file(run), "");
}
export const stopLeaving = (run: string): void => rmSync(file(run), { force: true });
