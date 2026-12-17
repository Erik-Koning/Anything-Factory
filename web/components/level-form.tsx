"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { isLevel, type Level } from "../../lib/tasks/agreement.ts";
import { type LevelFormState, levelAction } from "../app/t/[team]/actions.ts";
import { LevelSlider } from "./level-slider.tsx";
import { toast } from "./toaster.tsx";

// The slider, with its own button: how much the team asks is changed on its own, at once, and the rest of the
// agreement stays as it is. A change is said in a toast; a refusal above the slider, which keeps what was chosen.
export function LevelForm({ team, level, council, stops }: { team: string; level: Level; council: boolean; stops: number }) {
  // The server action itself, so the form also posts without scripts (React names it in a hidden field).
  const [state, action, pending] = useActionState<LevelFormState, FormData>(levelAction, { error: null, level });
  const alert = useRef<HTMLParagraphElement>(null);
  // The key is lit, as Send is, once the slider is at another stop than the one in force.
  const [chosen, choose] = useState<Level>(level);
  useEffect(() => {
    if (state.error) alert.current?.focus();
    if (state.ok) toast(state.ok);
  }, [state]);
  return (
    // Made again from each answer, so the slider starts from what was chosen (React resets a form after its action).
    <form key={JSON.stringify(state)} action={action} className="stack level-form">
      {state.error ? (
        <p className="notice error" role="alert" tabIndex={-1} ref={alert}>
          {state.error}
        </p>
      ) : null}
      <input type="hidden" name="team" value={team} />
      <LevelSlider team={team} initial={isLevel(state.level) ? state.level : level} council={council} upTo={stops} onLevel={choose} />
      <div className="inline">
        <button type="submit" className={chosen === level ? undefined : "primary"} disabled={pending} data-pending={pending || undefined}>
          {pending ? "Setting…" : "Set it"}
        </button>
        <span className="hint">The team follows it from now on; the planner is told within a minute. Nothing else about the agreement changes.</span>
      </div>
    </form>
  );
}
