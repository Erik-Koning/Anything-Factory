"use client";
// The operator's answer to a direction proposal (lib/tasks/direction.ts), on its review page: accept it, accept its
// smaller step, not now (for how long), or no (and why). Accepting shows the direction from now on, as the proposal words
// it, to edit before it's accepted; choosing the smaller step puts its wording there, until it's been edited.
import { useState } from "react";
import { directionAnswerAction, directionAskAction } from "../app/t/[team]/actions.ts";
import { ActionForm } from "./action-form.tsx";
import { SubmitButton } from "./submit-button.tsx";

const BUTTON: Record<string, string> = { accept: "Accept it", smaller: "Accept the smaller step", later: "Not now", no: "No" };

export function DirectionAnswer({
  team,
  id,
  seen,
  becomes,
  smaller,
}: {
  team: string;
  id: string;
  seen: string;
  becomes: string;
  smaller: { what: string; becomes: string } | null;
}) {
  const [verdict, setVerdict] = useState("accept");
  const [wording, setWording] = useState(becomes);
  const [edited, setEdited] = useState(false);
  const choose = (next: string) => {
    setVerdict(next);
    if (!edited) setWording(next === "smaller" && smaller ? smaller.becomes : becomes);
  };
  const choices: [string, string, string][] = [
    ["accept", "Accept it", "The direction from now on is the wording below, in force at once."],
    ...(smaller ? [["smaller", "Accept the smaller step", smaller.what] as [string, string, string]] : []),
    ["later", "Not now", "Keep going as now, and propose nothing like it for a while."],
    ["no", "No", "Keep going as now. Say why, and the next proposal takes it in."],
  ];
  const accepting = verdict === "accept" || verdict === "smaller";
  return (
    <ActionForm action={directionAnswerAction} className="stack direction-answer" label="Your answer">
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="seen" value={seen} />
      <fieldset className="choices">
        <legend>Your answer</legend>
        {choices.map(([value, words, hint]) => (
          <label key={value} className="check choice">
            <input type="radio" name="verdict" value={value} checked={verdict === value} onChange={() => choose(value)} />
            <span>
              <b>{words}</b>
              <span className="hint">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {accepting ? (
        <label htmlFor={`wording-${id}`}>
          The direction from now on
          <span className="hint">In your words: edit it before you accept. The team writes it into its direction as it stands here.</span>
          <textarea
            id={`wording-${id}`}
            name="wording"
            rows={4}
            maxLength={1600}
            value={wording}
            onChange={(event) => {
              setWording(event.target.value);
              setEdited(true);
            }}
            required
          />
        </label>
      ) : null}
      {verdict === "later" ? (
        <label htmlFor={`days-${id}`}>
          Propose nothing like it for
          <select id={`days-${id}`} name="days" defaultValue="30">
            <option value="7">a week</option>
            <option value="30">a month</option>
            <option value="90">three months</option>
          </select>
        </label>
      ) : null}
      <label htmlFor={`reason-${id}`}>
        {verdict === "no" ? "Why not (the next proposal reads it)" : "A note for the team (optional)"}
        <textarea id={`reason-${id}`} name="reason" rows={2} maxLength={600} />
      </label>
      <div className="inline">
        <SubmitButton className={accepting ? "primary" : verdict === "no" ? "reject" : undefined}>{BUTTON[verdict]}</SubmitButton>
        <span className="hint">The planner hears within a minute.</span>
      </div>
    </ActionForm>
  );
}

// Asking for a direction pass, with a focus if there's one in mind.
export function DirectionAsk({ team }: { team: string }) {
  return (
    <ActionForm action={directionAskAction} className="stack direction-ask" label="Ask for a direction proposal">
      <input type="hidden" name="team" value={team} />
      <label htmlFor="direction-focus">
        A focus (optional)
        <span className="hint">An area, a kind of person it doesn&apos;t serve yet, a market. Left empty, the team looks at all of it.</span>
        <input id="direction-focus" name="focus" maxLength={200} autoComplete="off" />
      </label>
      <div className="inline">
        <SubmitButton className="primary">Ask for a direction proposal</SubmitButton>
        <span className="hint">The innovator researches it, the business lead reads it, the council weighs it, then it&apos;s here for you.</span>
      </div>
    </ActionForm>
  );
}
