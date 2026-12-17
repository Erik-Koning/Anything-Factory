"use client";
import { type CSSProperties, useId, useState } from "react";
import { KIND_MEANS, KINDS, LEVEL_MEANS, LEVEL_NAMES, LEVELS, type Level, REACH, releases, stepOf } from "../../lib/tasks/agreement.ts";

const STEPS = LEVELS.length;

// How much the team asks its operator, as one slider: five stops on a dotted track, from asking first to deciding on
// its own, and under it what the chosen stop asks and what it leaves to the team. It posts the stop as `step` (1 to 5),
// which the action reads before `level`: without scripts the key still moves and posts, though the lit stops and the
// readout under it stay where the page was made. A move is said once, by the slider's own value text (the stop's name
// and what it means): the readout isn't a live region, so a screen reader isn't read every row at each key press. `council`: the team has one; with none there's no council to disagree, so that row
// isn't shown. `upTo`: the last stop the team's factory version reads; the ones past it are shown locked, and the
// slider stops there (the action refuses them too, for a form posted without scripts).
export function LevelSlider({
  team,
  initial,
  council,
  upTo = STEPS,
  onLevel,
}: {
  team: string;
  initial: Level;
  council: boolean;
  upTo?: number;
  // Told each stop the slider is moved to.
  onLevel?: (level: Level) => void;
}) {
  const last = Math.max(1, Math.min(STEPS, upTo));
  const [step, setStep] = useState(Math.min(stepOf(initial), last));
  const level = LEVELS[step - 1] ?? initial;
  const id = useId();
  const kinds = KINDS.filter((kind) => council || kind !== "split");
  const asked = kinds.filter((kind) => REACH[level][kind] === "asks").length;
  const move = (to: number): void => {
    const next = Math.max(1, Math.min(last, to));
    setStep(next);
    onLevel?.(LEVELS[next - 1] ?? initial);
  };
  return (
    <fieldset className="choices level-slider">
      <legend className="sr">How much the team asks you</legend>
      <p className="hint" id={`${id}-hint`}>
        Each stop to the right asks you about one kind of question fewer. What it decides in your place is on the record either way.
      </p>
      <div className="slider" style={{ "--step": step, "--steps": STEPS } as CSSProperties}>
        <div className="slider-track" aria-hidden="true">
          <span className="slider-fill" />
          {LEVELS.map((stop, i) => (
            <span
              key={stop}
              className="slider-stop"
              data-on={i < step || undefined}
              data-locked={i + 1 > last || undefined}
              style={{ "--at": i } as CSSProperties}
            />
          ))}
        </div>
        <input
          type="range"
          id={`${id}-level`}
          name="step"
          min={1}
          max={STEPS}
          step={1}
          value={step}
          onChange={(event) => move(Number(event.target.value))}
          aria-label="How much the team asks you"
          aria-valuetext={`${LEVEL_NAMES[level]}, ${step} of ${STEPS}: the team ${LEVEL_MEANS[level]}`}
          aria-describedby={`${id}-hint`}
        />
        <ol className="slider-labels">
          {LEVELS.map((stop, i) => (
            <li key={stop} data-now={i + 1 === step || undefined} style={{ "--at": i } as CSSProperties}>
              {/* The slider itself is what the keyboard moves: these are a pointer's shortcut to a stop. */}
              <button type="button" tabIndex={-1} disabled={i + 1 > last} onClick={() => move(i + 1)}>
                {LEVEL_NAMES[stop]}
              </button>
            </li>
          ))}
        </ol>
        <p className="slider-ends" aria-hidden="true">
          <span>Asks more</span>
          <span>Asks less</span>
        </p>
      </div>
      {/* The level's own name, posted too: what the action falls back to. */}
      <input type="hidden" name="level" value={level} />
      {last < STEPS ? (
        <p className="hint">
          The last {STEPS - last === 1 ? "stop needs" : `${STEPS - last} stops need`} a newer factory version on this team: upgrade it (
          <code>a6g upgrade {team}</code>) and they can be set here.
        </p>
      ) : null}
      <div className="level-now">
        <p className="level-name">
          <b>{LEVEL_NAMES[level]}</b>
          <span className="id">
            {step} of {STEPS}
            {/* Its name for a6g agreement, where that isn't the same word. */}
            {LEVEL_NAMES[level].toLowerCase() === level ? "" : ` · ${level}`}
          </span>
        </p>
        <p>The team {LEVEL_MEANS[level]}.</p>
        <ul className="plain reach">
          {kinds.map((kind) => (
            <li key={kind} data-reach={REACH[level][kind]}>
              <span className="does">{REACH[level][kind] === "asks" ? "Asks you" : "Decides"}</span>
              <span>{KIND_MEANS[kind]}</span>
            </li>
          ))}
        </ul>
        <p className="small muted">
          {asked ? `Asked about ${asked} of these ${kinds.length}.` : "Asked about none of these."} Always yours, at every stop: what only you hold (a key,
          an account, money, a fact about your business), a direction proposal, and any topic you set to always ask below.
        </p>
        {releases(level) ? (
          <p className="notice small">
            At this stop the team also decides what is otherwise always yours: questions of privacy and of its own rules
            {council ? ", and work only you approve where every seat of its council agrees to build it" : ""}. Each one is flagged under Decided for you.
            Overturn one and the team asks you about that topic again, until you next change the agreement.{" "}
            {council
              ? "Work only you approve still comes to you where its council didn't agree to build it."
              : "This team has no council, so work only you approve still comes to you."}{" "}
            A decision unlocks nothing: what only you can unlock (deploying, promoting to production) stays locked until you do.
          </p>
        ) : null}
        {!council && level === "yours-only" ? (
          <p className="small muted">This team has no council, so this stop asks what the one before it does.</p>
        ) : null}
      </div>
    </fieldset>
  );
}
