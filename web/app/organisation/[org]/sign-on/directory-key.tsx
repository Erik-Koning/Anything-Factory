"use client";
import { type ReactNode, useActionState } from "react";
import { directoryAction, type KeyState } from "./actions.ts";

const NONE: KeyState = { key: null, error: null };

// Makes the directory's key and shows it, the once: it isn't kept anywhere it could be read again.
export function DirectoryKey({ org, on, children }: { org: string; on: boolean; children: ReactNode }) {
  const [state, action, pending] = useActionState(directoryAction, NONE);
  return (
    <form action={action} className="stack" aria-label="The directory's key">
      <input type="hidden" name="org" value={org} />
      {state.error ? (
        <p className="notice error" role="alert">
          {state.error}
        </p>
      ) : null}
      {state.key ? (
        <div className="notice ok" role="status">
          <p>The directory&apos;s key. Give it to your directory now: it isn&apos;t shown again.</p>
          <p>
            <code className="key">{state.key}</code>
          </p>
        </div>
      ) : null}
      {children}
      <div className="inline">
        <button type="submit" className="primary" name="move" value="key" disabled={pending}>
          {on ? "Make a new key" : "Turn it on"}
        </button>
        {on ? (
          <button type="submit" className="quiet danger" name="move" value="off" disabled={pending}>
            Turn it off
          </button>
        ) : null}
      </div>
      {on ? <p className="hint">A new key stops the one before it at once.</p> : null}
    </form>
  );
}
