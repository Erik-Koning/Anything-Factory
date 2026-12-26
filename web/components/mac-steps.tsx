import type { ReactNode } from "react";
import { UPDATE_FACTORY } from "../server/machine-health.ts";
import { Command } from "./command.tsx";
import { CONNECT_DATABASE, hasSetup, linkAndSetUp, type OtherMac, REPORT_NOW, SET_UP, TURN_ON } from "./mac-standing.ts";

// Which folder to name, the same wherever it's asked for: the factory refuses these three (lib/orders.ts).
export const FOLDER_HINT =
  "Name another folder if you like, but not one in Documents, Desktop or Downloads: macOS keeps those from the watchdog, so a6g refuses them.";

const Step = ({ children, command }: { children: ReactNode; command: string }) => (
  <li>
    <span>{children}</span>
    <Command>{command}</Command>
  </li>
);

const SETS_UP = "It goes through what this Mac needs, asks you for what's missing, and ends with a list of anything that's left.";

// What to run on a linked Mac so that it can be asked to start projects, in order: only the steps this one needs.
export function MacSteps({ mac }: { mac: Pick<OtherMac, "standing" | "database" | "factory"> }) {
  if (mac.standing === "silent")
    return (
      <ol className="setup">
        <Step command={REPORT_NOW}>In a terminal on it, have it report now. It says so if something&apos;s in the way.</Step>
        <Step command="a6g watchdog install">If that went through, this keeps it reporting every five minutes.</Step>
      </ol>
    );
  if (mac.standing === "cut-off")
    return (
      <ol className="setup">
        <Step command={SET_UP}>In a terminal on it, run this. {SETS_UP}</Step>
      </ol>
    );
  const old = mac.standing === "old";
  if (old || hasSetup(mac.factory))
    return (
      <ol className="setup">
        {old ? (
          <Step command={UPDATE_FACTORY}>Update its factory, in the folder you installed it from on that Mac (your clone of Anything Factory).</Step>
        ) : null}
        <Step command={SET_UP}>
          {old ? "Then" : "In a terminal on it,"} run this. {SETS_UP} One of the things it asks is the folder it may start projects in, and it starts them
          nowhere else. {FOLDER_HINT}
        </Step>
      </ol>
    );
  return (
    <ol className="setup">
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
      <Step command={linkAndSetUp(baseURL)}>
        In a terminal on it, run this. It asks what to call the Mac, which your teams&apos; members see, for the task database&apos;s address, and for the
        one folder it may start projects in; then it shows a code, which you approve here. It ends with a list of anything that&apos;s left. {FOLDER_HINT}
      </Step>
    </ol>
  );
}

// For a Mac whose factory doesn't know one of these commands.
export function UpdateFactory() {
  return (
    <details className="how-update">
      <summary>a6g doesn&apos;t know that command?</summary>
      <p>Its factory is too old. Update it in the folder you installed it from on that Mac (your clone of Anything Factory), and nowhere else:</p>
      <Command>{UPDATE_FACTORY}</Command>
    </details>
  );
}
