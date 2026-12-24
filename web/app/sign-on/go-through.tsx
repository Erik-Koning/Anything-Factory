"use client";
import { useState } from "react";
import { throughOrganisation } from "../auth-client.ts";

// The one key of the page above: off to the organisation's own sign-in.
export function GoThrough({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await throughOrganisation(email, "/");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't work; try again.");
      setBusy(false);
    }
  };
  return (
    <>
      {problem ? (
        <p className="notice error" role="alert">
          {problem}
        </p>
      ) : null}
      <div>
        <button type="button" className="primary" onClick={() => void go()} disabled={busy}>
          Go to its sign-in
        </button>
      </div>
    </>
  );
}
