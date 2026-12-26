"use client";
// The parts of a choice between a person's linked Macs, the same on Start a project and where another Mac is put on a team:
// a Mac to choose, what the one chosen would stop on now, and those that can't be asked yet, each with why and what to run
// on it, since a choice that's missing without a word reads as a form that's broken.
import { type ReactNode, type SyntheticEvent, useState } from "react";
import type { InTheWay } from "../server/machine-health.ts";
import { Command } from "./command.tsx";
import { OFF_WORDS, type OtherMac, whyOff } from "./mac-standing.ts";
import { LinkMacSteps, MacSteps, UpdateFactory } from "./mac-steps.tsx";
import { Refresh } from "./refresh.tsx";

// One choice of a group: a radio, its name, and what it means, under it.
export function Choice({ label, hint, ...input }: { label: ReactNode; hint: ReactNode } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="check choice">
      <input type="radio" {...input} />
      <span>
        {label}
        <span className="hint">{hint}</span>
      </span>
    </label>
  );
}

// What the Mac chosen would stop on as it stands: `what` would.
export function MacTrouble({ what, trouble }: { what: string; trouble: InTheWay[] }) {
  if (!trouble.length) return null;
  return (
    <div className="notice would-stop" role="status">
      <p>
        {what} would stop now{trouble.length > 1 ? `, for ${trouble.length} reasons. Put them` : ". Put it"} right on it first:
      </p>
      <ul className="plain reasons">
        {trouble.map(({ said, command }) => (
          <li key={said}>
            {said}
            {command ? <Command>{command}</Command> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

// The Macs that can't be asked yet, and one that isn't linked at all. `wanted`: what for (mac-standing.ts whyOff);
// `alone`: what becomes of a Mac linked to someone else.
export function MacsOff({ others, baseURL, wanted, alone }: { others: OtherMac[]; baseURL: string; wanted?: string; alone: string }) {
  // Someone reading what to run on a Mac is about to run it: from then on the page looks for that Mac's report.
  const [looking, setLooking] = useState(false);
  const look = (event: SyntheticEvent<HTMLDetailsElement>) => {
    if (event.currentTarget.open) setLooking(true);
  };
  return (
    <>
      {others.length ? (
        <fieldset className="choices macs-off">
          <legend>
            {others.length === 1 ? "One more is linked, but can't be asked yet" : `${others.length} more are linked, but can't be asked yet`}
          </legend>
          {others.map((mac) => (
            <div key={mac.id} className="mac-off">
              <Choice
                name="machine"
                value={mac.id}
                checked={false}
                disabled
                label={
                  <span className="mac-name">
                    <b className="code">{mac.name}</b>
                    <span className="chip caution">{OFF_WORDS[mac.standing].chip}</span>
                    {mac.up || mac.standing === "silent" ? null : <span className="chip caution">not reporting</span>}
                  </span>
                }
                hint={whyOff(mac, wanted)}
              />
              <details className="more" onToggle={look}>
                <summary>
                  {OFF_WORDS[mac.standing].how} <span className="sr">on {mac.name}</span>
                </summary>
                <MacSteps mac={mac} />
                <p className="hint">{mac.name} can be chosen here by itself once it reports. What you&apos;ve typed stays.</p>
              </details>
            </div>
          ))}
        </fieldset>
      ) : null}
      <details className="more" onToggle={look}>
        <summary>Use a Mac that isn&apos;t listed</summary>
        <LinkMacSteps baseURL={baseURL} />
        <UpdateFactory />
        <p className="hint">Only Macs linked to your own account are here. {alone}</p>
      </details>
      {looking ? <Refresh every={20} forMinutes={20} /> : null}
    </>
  );
}

// That someone else's code may run on the Mac: a tick of its own, which says it's needed until it's there.
export function TrustTick({
  id,
  repo,
  mac,
  trusted,
  needed,
  onChange,
  children,
}: {
  id: string;
  repo: string;
  mac: string;
  trusted: boolean;
  needed: string;
  onChange: (trusted: boolean) => void;
  // What it runs there.
  children: ReactNode;
}) {
  return (
    <label className={`check trust ids${trusted ? "" : " needed"}`} id={id}>
      <input type="checkbox" name="trusted" value="yes" checked={trusted} onChange={(event) => onChange(event.target.checked)} />
      <span>
        I trust the code in <code>{repo}</code> to run on <code>{mac}</code>
        {trusted ? null : <span className="needed-word">{needed}</span>}
        <span className="hint">{children}</span>
      </span>
    </label>
  );
}
