"use client";
import { type ReactNode, useActionState, useEffect, useRef, useState } from "react";
import { type AnswerFormState, answerAction } from "../app/t/[team]/actions.ts";
import { LIMITS } from "../server/access.ts";
import { named } from "./action-result.ts";
import { Confidence } from "./confidence.tsx";
import { useLeave } from "./leaving.tsx";
import { toast } from "./toaster.tsx";

// One of a question's options as the form offers it. Where a council weighed the question: its score, 0 to 100, drawn
// beside it, and `detail`, what each seat made of it (components/council.tsx), opened by the council's mark.
export interface AnswerChoice {
  key: string;
  text: string;
  recommended: boolean;
  score?: number | undefined;
  detail?: ReactNode;
}

const EMPTY: AnswerFormState = { error: null, pick: "", extra: "" };

// The answer to what waits on the operator: one of the options the question offers (the team's recommendation marked,
// and under a council each with its score and the seats' reasoning a tap away), or their own words; or, for one they
// answered already, more words.
// `shown` is the question as this form was drawn (server/inbox.ts shownAs): the action sends an answer to one the
// team changed since back here, with the question as it stands. `mark` is the council's mark, drawn by the page.
export function AnswerForm({
  team,
  id,
  back,
  choices,
  recommendation,
  shown,
  adding = false,
  waits = false,
  mark,
  principle = null,
}: {
  team: string;
  id: string;
  back: string;
  choices: AnswerChoice[];
  recommendation: string | null;
  shown?: string;
  adding?: boolean;
  // No Mac runs the team now (server/views.ts quietSince): the answer waits for one.
  waits?: boolean;
  mark?: ReactNode;
  // The principle the team reads as settling this question and others like it (server/inbox.ts): offered beside its
  // recommendation, for the operator to confirm with a tick, so the team settles the next one like it itself.
  principle?: string | null;
}) {
  // Said in a toast once it's sent: the question leaves the page as it refreshes, this form with it. In an item that
  // leaves on a decision (components/leaving.tsx) it goes the moment it's sent; a refusal, or a send that never reached
  // the server, brings it back with the answer as it was chosen, the key in focus and the reason in a toast.
  const leave = useLeave();
  const key = useRef<HTMLButtonElement>(null);
  // What came of a send, kept until the action and the page it refreshed are in (as components/action-form.tsx).
  const came = useRef<{ focus: HTMLElement | null } | null>(null);
  const [state, action, pending] = useActionState(async (previous: AnswerFormState, form: FormData) => {
    let next: AnswerFormState;
    try {
      next = await answerAction(previous, form);
    } catch (error) {
      if (error instanceof Error && /NEXT_REDIRECT/.test(error.message)) throw error;
      next = {
        error: "That didn't reach the server. Check your connection, then try again.",
        pick: String(form.get("pick") ?? ""),
        extra: String(form.get("extra") ?? ""),
      };
    }
    came.current = { focus: next.error ? key.current : null };
    if (next.error && leave) toast(named(leave.name, next.error), "error");
    else if (next.ok) toast(next.ok);
    return next;
  }, EMPTY);
  useEffect(() => {
    if (pending || !came.current) return;
    leave?.back(came.current.focus);
    came.current = null;
  }, [pending, leave]);
  const [pick, setPick] = useState(state.pick);
  const [typed, setTyped] = useState(state.extra.trim() !== "");
  // Words beside a chosen option are a line to open: the options are the answer, and most need nothing added.
  const [noting, setNoting] = useState(false);
  // The option whose council breakdown is open, one at a time.
  const [weighed, setWeighed] = useState<string | null>(null);
  const words = useRef<HTMLTextAreaElement>(null);
  const offered = !adding && (choices.length > 0 || recommendation !== null);
  const recommendedChoice = choices.some((c) => c.recommended);
  const own = !offered || pick === "other";
  // The key takes the solid once there's an answer to send: a page of questions has one solid, on the one being
  // answered, not one under each.
  const ready = own ? typed : pick !== "";
  // The team's principle goes with its recommendation as it stands: offered once that's the answer, with nothing added.
  const recommendedKey = choices.find((c) => c.recommended)?.key ?? (recommendation ? "recommended" : null);
  const confirms = Boolean(principle) && offered && pick !== "" && pick === recommendedKey && !typed;
  const writing = own || noting || typed;
  useEffect(() => {
    if (pick === "other" || noting) words.current?.focus();
  }, [pick, noting]);
  const field = `answer-${id}${adding ? "-more" : ""}`;
  return (
    <form action={action} onSubmit={() => leave?.go()} className="answer stack">
      {/* In an item that leaves, the toast says it aloud; the words stay here beside the question that came back. */}
      {state.error ? (
        <p className="notice error" role={leave ? undefined : "alert"}>
          {state.error}
        </p>
      ) : null}
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="back" value={back} />
      {shown ? <input type="hidden" name="shown" value={shown} /> : null}
      {offered ? (
        <fieldset className="choices options">
          <legend className="sr">Your answer to #{id}</legend>
          {choices.map((c) => {
            const panel = `weighed-${team}-${id}-${c.key}`;
            const open = weighed === c.key;
            return (
              <div key={c.key} className={`option${c.detail ? " by-council" : ""}`}>
                <label className="check choice">
                  <input type="radio" name="pick" value={c.key} required defaultChecked={state.pick === c.key} onChange={() => setPick(c.key)} />
                  <span className="says">
                    <b>({c.key})</b> {c.text}
                    {c.recommended ? (
                      <>
                        {" "}
                        <span className="chip ok">recommended</span>
                      </>
                    ) : null}
                  </span>
                  {c.score === undefined ? null : <Confidence score={c.score} />}
                </label>
                {c.detail ? (
                  <>
                    <button
                      type="button"
                      className="quiet council-open"
                      aria-label={`How the council weighed (${c.key})`}
                      title={`How the council weighed (${c.key})`}
                      aria-expanded={open}
                      aria-controls={panel}
                      onClick={() => setWeighed(open ? null : c.key)}
                    >
                      {mark}
                    </button>
                    <div id={panel} className="weighing" hidden={!open}>
                      {c.detail}
                    </div>
                  </>
                ) : null}
              </div>
            );
          })}
          {recommendation && !recommendedChoice ? (
            <div className="option">
              <label className="check choice">
                <input
                  type="radio"
                  name="pick"
                  value="recommended"
                  required
                  defaultChecked={state.pick === "recommended"}
                  onChange={() => setPick("recommended")}
                />
                <span className="says">
                  <b>Go with the recommendation:</b> {recommendation} <span className="chip ok">recommended</span>
                </span>
              </label>
            </div>
          ) : null}
          <div className="option">
            <label className="check choice other">
              <input type="radio" name="pick" value="other" required defaultChecked={state.pick === "other"} onChange={() => setPick("other")} />
              <span className="says">Something else: I&apos;ll say what below</span>
            </label>
          </div>
        </fieldset>
      ) : null}
      {writing ? (
        <>
          <label htmlFor={field}>
            {offered ? (own ? "Your answer" : "Anything to add (optional)") : adding ? `Add to your answer on #${id}` : `Your answer to #${id}`}
          </label>
          <textarea
            id={field}
            ref={words}
            name="extra"
            rows={offered && !own ? 2 : 4}
            maxLength={LIMITS.note}
            required={own}
            defaultValue={state.extra}
            onChange={(event) => setTyped(event.target.value.trim() !== "")}
            placeholder={
              own ? "What you decided, and the principle behind it if there is one: the planner records both" : "A condition, a change to it, or why"
            }
          />
        </>
      ) : (
        <button type="button" className="linkish add-note" onClick={() => setNoting(true)}>
          Add a note
        </button>
      )}
      {confirms ? (
        <label className="check principle">
          <input type="checkbox" name="principle" value="1" />
          <span className="says">
            <b>Decide ones like this yourselves from now on.</b> The team settles the next question this covers and flags it for you to review:{" "}
            <q>{principle}</q>
          </span>
        </label>
      ) : null}
      <div className="inline">
        {/* While it's on its way, the question it answers is out of sight (components/leaving.tsx); outside one, the key turns. */}
        <button ref={key} type="submit" className={ready ? "primary" : undefined} disabled={pending} data-pending={pending || undefined}>
          {pending ? "Sending…" : adding ? `Add to the answer on #${id}` : `Send the answer on #${id}`}
        </button>
        <span className="hint">
          {waits ? "It reaches the planner once a Mac runs the team again." : `The planner gets it within a minute and moves #${id} on.`}
        </span>
      </div>
    </form>
  );
}
