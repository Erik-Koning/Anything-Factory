import type { ReactNode } from "react";
import { UPDATE_FACTORY } from "../server/machine-health.ts";
import { Command } from "./command.tsx";
import { CONNECT_AND_REPORT, CONNECT_DATABASE, linkAndTurnOn, type OtherMac, REPORT_NOW, TURN_ON } from "./mac-standing.ts";

// Which folder to name, the same wherever it's asked for: the factory refuses these three (lib/orders.ts).
export const FOLDER_HINT =
  "Name another folder if you like, but not one in Documents, Desktop or Downloads: macOS keeps those from the watchdog, so a6g refuses them.";

const Step = ({ children, command }: { children: ReactNode; command: string }) => (
  <li>
    <span>{children}</span>
    <Command>{command}</Command>
  </li>
);

// What to run on a linked Mac so that it can be asked to start projects, in order: only the steps this one needs.
export function MacSteps({ mac }: { mac: Pick<OtherMac, "standing" | "database" | "way"> }) {
  if (mac.standing === "cut-off")
    return (
      <ol className="setup">
        {(mac.way ?? []).flatMap(({ said, command }) =>
          command
            ? [
                <Step key={command} command={command}>
                  {said}
                </Step>,
              ]
            : []
        )}
        <Step command={REPORT_NOW}>Then have it report that now.</Step>
      </ol>
    );
  if (mac.standing === "silent")
    return (
      <ol className="setup">
        <Step command={REPORT_NOW}>In a terminal on it, have it report now. It says so if something&apos;s in the way.</Step>
        <Step command="a6g watchdog install">If that went through, this keeps it reporting every five minutes.</Step>
      </ol>
    );
  return (
    <ol className="setup">
      {mac.standing === "old" ? (
        <Step command={UPDATE_FACTORY}>Update its factory, in the folder you installed it from on that Mac (your clone of Anything Factory).</Step>
      ) : null}
      {mac.database ? null : (
        <Step command={CONNECT_DATABASE}>
          In a terminal on it, connect it to the task database, where a project started from here keeps its tasks. Skip this if you&apos;ve done it.
        </Step>
      )}
      <Step command={TURN_ON}>Let it start projects, in this one folder and nowhere else, and have it report that now. {FOLDER_HINT}</Step>
    </ol>
  );
}

// The same for a Mac that isn't linked to this account at all.
export function LinkMacSteps({ baseURL }: { baseURL: string }) {
  return (
    <ol className="setup">
      <Step command={linkAndTurnOn(baseURL)}>
        In a terminal on it, link it to your account and let it start projects in this one folder. It asks what to call the Mac, which your teams&apos;
        members see, and shows a code, which you approve here. {FOLDER_HINT}
      </Step>
      <Step command={CONNECT_AND_REPORT}>
        Connect it to the task database, where a project started from here keeps its tasks, and have it report that. Skip this if you&apos;ve done it.
      </Step>
    </ol>
  );
}
