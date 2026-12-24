"use client";
// Making an API token: its name, what it may do, on which teams, for how long, and a code. The token comes back once
// and is shown until it's put away.
import { type ReactNode, useActionState, useEffect, useRef, useState } from "react";
import { Command } from "../../../components/command.tsx";
import { makeTokenAction, type TokenFormState } from "./actions.ts";

export function TokenForm({
  scopes,
  teams,
  days,
  children,
}: {
  scopes: { scope: string; says: string }[];
  teams: { name: string; title: string }[];
  days: number[];
  // The code's field, which the page draws.
  children: ReactNode;
}) {
  const empty: TokenFormState = { error: null, token: null, name: "", scopes: ["read"], teams: [], days: 30 };
  const [state, action, pending] = useActionState<TokenFormState, FormData>(makeTokenAction, empty);
  const [kept, setKept] = useState<string | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (state.error || state.token) said.current?.focus();
  }, [state]);
  if (state.token && kept !== state.token)
    return (
      <div className="notice ok" role="status">
        <p tabIndex={-1} ref={said}>
          Your token, shown this once: keep it where the program that uses it keeps its secrets.
        </p>
        <Command>{state.token}</Command>
        <p>
          <button type="button" onClick={() => setKept(state.token)}>
            I&apos;ve kept it
          </button>
        </p>
      </div>
    );
  return (
    // Made again from each answer, so a refused one keeps what was ticked (React resets a form after its action).
    <form key={JSON.stringify(state)} action={action} className="stack">
      {state.error ? (
        <p className="notice error" role="alert" tabIndex={-1} ref={said}>
          {state.error}
        </p>
      ) : null}
      <label>
        What will use it
        <input name="name" required maxLength={40} defaultValue={state.name} autoComplete="off" />
      </label>
      <fieldset className="choices">
        <legend>It may</legend>
        {scopes.map(({ scope, says }) => (
          <label key={scope} className="check">
            <input type="checkbox" name="scope" value={scope} defaultChecked={state.scopes.includes(scope)} />
            <span>{says}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="choices">
        <legend>On</legend>
        {teams.map((t) => (
          <label key={t.name} className="check">
            <input type="checkbox" name="team" value={t.name} defaultChecked={state.teams.includes(t.name)} />
            <span>{t.title || t.name}</span>
          </label>
        ))}
      </fieldset>
      <label>
        For
        <select name="days" defaultValue={state.days}>
          {days.map((n) => (
            <option key={n} value={n}>
              {n} days
            </option>
          ))}
        </select>
      </label>
      {children}
      <div>
        <button type="submit" className="primary" disabled={pending}>
          {pending ? "Making it…" : "Make the token"}
        </button>
      </div>
    </form>
  );
}
