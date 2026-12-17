// A council's work on a question (lib/tasks/council.ts), as the operator reads it: under one option, what each seat
// made of it; and the whole council in a dialog, with what came of it, the ranking, each seat's reasoning and the lead
// planner's line. Waiting on you opens the first from the mark beside each option; Decided for you opens the second on
// a decision the council settled. Server-rendered: only the dialog and the keys that open it run in the browser.
import type { Council } from "../../lib/tasks/council.ts";
import { earlierWords, fromWhom, lastQuestion, optionView, outcomeWords, seatViews, sentUp, unknowns } from "../server/council-view.ts";
import { Confidence } from "./confidence.tsx";
import { Dialog, OpenDialog } from "./overlays.tsx";

// The council's mark: three people, the middle one forward. Drawn in the text's colour.
export function CouncilIcon() {
  return (
    <svg
      className="council-icon"
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="10" cy="6.2" r="2.5" />
      <path d="M5.4 16c0-2.6 2-4.6 4.6-4.6s4.6 2 4.6 4.6" />
      <circle cx="3.8" cy="8.4" r="1.7" />
      <path d="M1.2 14.8c0-1.6 1-2.9 2.5-3.2" />
      <circle cx="16.2" cy="8.4" r="1.7" />
      <path d="M18.8 14.8c0-1.6-1-2.9-2.5-3.2" />
    </svg>
  );
}

export const councilDialogId = (team: string, task: string, council: Council): string => `council-${team}-${task}-${council.id}`;

// Under one option: who put it forward, how many seats ranked it first, then each seat's score for it and why. `dialog`
// is the whole council's dialog on the same page.
export function OptionBreakdown({ council, optionKey, dialog }: { council: Council; optionKey: string; dialog: string }) {
  const view = optionView(council, optionKey);
  if (!view) return null;
  const { option, ranked, seats, voters, seated } = view;
  // The last question, when it was about this option: what the seats would change, and how many would take it so.
  const last = lastQuestion(council);
  const asked = last?.key === option.key ? last : null;
  return (
    <div className="breakdown">
      <p className="small">
        {option.by === "planner" ? (
          <>One of the planner&apos;s options.</>
        ) : (
          <>
            Added by {fromWhom(option)}: {option.why}
          </>
        )}{" "}
        {voters ? (
          <span className="muted">
            {ranked.firsts.length
              ? `${ranked.firsts.length} of the ${voters} seats that weighed it ranked it first.`
              : `None of the ${voters} seats that weighed it ranked it first.`}
            {voters < seated ? ` ${seated - voters} gave no opinion in time.` : ""}
          </span>
        ) : (
          <span className="muted">No seat gave an opinion in time.</span>
        )}
      </p>
      {asked ? (
        <p className="small last-question">
          <b>Asked last:</b> would each seat take it with {asked.changes.map((x) => `“${x.change}”`).join(" and ")}?{" "}
          {asked.taken
            ? `All ${asked.would.length} would.`
            : `${asked.would.length} of ${asked.would.length + asked.wouldNot.length + asked.silent.length} would.`}
        </p>
      ) : null}
      <ul className="plain seat-scores">
        {seats.map((s) => (
          <li key={s.seat}>
            <span className="sat">
              <span className="seat">{s.name}</span>
              {s.first ? <span className="chip ok">first choice</span> : null}
              <span className="chip" title={`Its scores count ${s.weight} times on a ${council.topic} question`}>
                weight {s.weight}
              </span>
            </span>
            {s.score === null ? (
              <span className="none muted">no opinion in time</span>
            ) : (
              <>
                <b className="score">
                  {s.score}
                  <span className="of">/10</span>
                </b>
                <span className="note">{s.note}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      <OpenDialog target={dialog} className="linkish" stay>
        The whole council, and what each seat reasoned
      </OpenDialog>
    </div>
  );
}

// The whole council, over the page: what came of it, the lead planner's line, the ranking, and each seat's reasoning.
// `you`: the viewer is the operator (an admin), so the words say "yours".
export function CouncilDialog({ id, council, you = true }: { id: string; council: Council; you?: boolean }) {
  const outcome = council.outcome;
  const ranking = [...council.options]
    .map((o) => optionView(council, o.key))
    .filter((v) => v !== null)
    .sort((a, b) => a.place - b.place);
  const weighed = council.opinions.length > 0;
  const earlier = earlierWords(council, you);
  const last = lastQuestion(council);
  const seatList = (seats: string[]): string => seats.join(", ");
  const sent = sentUp(council);
  const unchecked = unknowns(council);
  const lower = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1);
  // The verdict's own words, where there's a verdict to give: a council nobody sat on, or one that stood down, has said
  // what there is to say already.
  const why = outcome && (weighed || outcome.result !== "moot") ? ` ${outcome.why.charAt(0).toUpperCase()}${outcome.why.slice(1)}.` : "";
  return (
    <Dialog id={id} title="How the council weighed it">
      <div className="council-whole">
        <p className="question">{council.headline}</p>
        <p className="small">
          {outcomeWords(council, you)}
          {why}
        </p>
        {/* A seat's word that this one is the operator's, whatever the ranking: why an agreed council didn't settle. */}
        {sent.length ? (
          <ul className="plain sent-up">
            {sent.map((t) => (
              <li key={t.seat}>
                <b>
                  {t.name} said it&apos;s {you ? "yours" : "the operator's"} to decide:
                </b>{" "}
                {t.why}
              </li>
            ))}
          </ul>
        ) : null}
        {!council.settles && council.advises ? <p className="hint">It advised: {council.advises}.</p> : null}
        {council.settles && council.guarded ? (
          <p className="hint">
            Guarded: {council.guarded}. Its agreement settles such a question only where every seat also found its choice moves none of that, or follows a
            principle {you ? "you" : "the operator"} confirmed.{outcome?.held ? ` Here: ${outcome.held}.` : ""}
          </p>
        ) : null}
        {earlier ? <p className="hint">{earlier}</p> : null}
        {outcome?.recommendation ? (
          <dl className="raised">
            <div className="recommends">
              <dt>The lead planner, from the ranking</dt>
              <dd>{outcome.recommendation}</dd>
            </div>
            {outcome.lead ? (
              <div className="why">
                <dt>It adds, as its own view</dt>
                <dd>{outcome.lead}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
        {/* The seats said how their gap could be closed, and each was asked once whether it would take it so. */}
        {last ? (
          <div className="last-question">
            <h3>The last question</h3>
            <p className="small">
              Not every seat ranked ({last.key}) first, and each that didn&apos;t said what would make it their first choice. Every seat was then asked
              whether it would take:
            </p>
            <p className="what">
              <b>({last.key})</b> {last.text}
            </p>
            <ul className="plain changes">
              {last.changes.map((x) => (
                <li key={x.seat}>
                  <span className="muted small">with, from {lower(x.name)}:</span> {x.change}
                </li>
              ))}
            </ul>
            <p className="small">
              {last.taken ? <span className="chip ok">all would</span> : <span className="chip caution">not all would</span>}{" "}
              {[
                last.would.length ? `${seatList(last.would)} would` : "",
                last.wouldNot.length ? `${seatList(last.wouldNot)} wouldn't` : "",
                last.silent.length ? `${seatList(last.silent)} didn't answer` : "",
              ]
                .filter(Boolean)
                .join("; ")}
              .
            </p>
          </div>
        ) : null}
        {unchecked.length ? (
          <div className="unchecked">
            <h3>What the seats couldn&apos;t check</h3>
            <ul className="plain">
              {unchecked.map((u) => (
                <li key={u.seat}>
                  <span className="muted small">{u.name}:</span> {u.what}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <h3>{weighed ? "The ranking" : "The options"}</h3>
        <ol className="plain council-ranking">
          {ranking.map(({ option, ranked }) => (
            <li key={option.key}>
              <span className="what">
                <b>({option.key})</b> {option.text}
              </span>
              {weighed ? <Confidence score={ranked.score} /> : null}
              <span className="small muted where">
                {weighed
                  ? ranked.firsts.length
                    ? `First choice of ${ranked.firsts.join(", ")}`
                    : "No seat's first choice"
                  : "Not scored: no seat gave an opinion"}
                {option.by === "planner" ? "" : ` · added by ${fromWhom(option)}: ${option.why ?? ""}`}
              </span>
            </li>
          ))}
        </ol>
        {weighed ? (
          <p className="hint">
            A score is each seat&apos;s 0 to 10 for the option, weighted by the seat&apos;s weight on a {council.topic} question and by how sure it was,
            out of 100.
          </p>
        ) : null}
        <h3>Each seat</h3>
        <ul className="plain council-seats">
          {seatViews(council).map((s) => (
            <li key={s.seat}>
              <div className="head">
                <span className="title">{s.name}</span>
                <span className="chip">weight {s.weight}</span>
                {s.opinion ? <span className="chip">{s.opinion.confidence} confidence</span> : <span className="chip caution">no opinion in time</span>}
              </div>
              <p className="hint">Weighs {s.lens}.</p>
              {s.opinion ? (
                <>
                  {s.opinion.ground ? (
                    <p className="small ground">
                      <b>Reasons from:</b> {s.opinion.ground}
                    </p>
                  ) : null}
                  <p className="text">{s.opinion.why}</p>
                  <ul className="plain seat-options">
                    {s.opinion.scores.map((o) => (
                      <li key={o.key}>
                        <b className="key">({o.key})</b>
                        <b className="score">
                          {o.score}
                          <span className="of">/10</span>
                        </b>
                        <span className="note">{o.note}</span>
                        <span className="mark">{o.key === s.opinion?.first ? <span className="chip ok">first choice</span> : null}</span>
                      </li>
                    ))}
                  </ul>
                  {s.opinion.reply ? (
                    <p className="small debate">
                      <b>{s.opinion.reply.held ? "Read the others, and held:" : "Read the others, and changed its scores:"}</b> {s.opinion.reply.text}
                      {s.opinion.reply.before ? (
                        <span className="muted">
                          {" "}
                          Before: {s.opinion.reply.before.map((b) => `(${b.key}) ${b.score}`).join(", ")}
                          {s.opinion.reply.sureBefore ? `, ${s.opinion.reply.sureBefore} confidence` : ""}.
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                  {s.opinion.theirs ? (
                    <p className="small debate">
                      <b>Says it&apos;s {you ? "yours" : "the operator's"} to decide:</b> {s.opinion.theirs}
                    </p>
                  ) : null}
                  {s.opinion.unknown ? (
                    <p className="small debate">
                      <b>Couldn&apos;t check:</b> {s.opinion.unknown}
                    </p>
                  ) : null}
                  {s.opinion.keeps ? (
                    <p className="small debate">
                      <b>Its choice moves nothing {you ? "you guard" : "the operator guards"}:</b> {s.opinion.keeps}
                    </p>
                  ) : null}
                  {s.opinion.follows ? (
                    <p className="small debate">
                      <b>Its choice follows {you ? "your" : "the operator's"} principle</b> {s.opinion.follows}
                    </p>
                  ) : null}
                  {s.opinion.reply?.wants ? (
                    <p className="small debate">
                      <b>Would rank ({s.opinion.reply.wants.key}) first with:</b> {s.opinion.reply.wants.change}
                    </p>
                  ) : null}
                  {s.opinion.confirm ? (
                    <p className="small debate">
                      <b>
                        {s.opinion.confirm.accepts
                          ? `Asked last, would take it so changed${s.opinion.confirm.confidence ? ` (${s.opinion.confirm.confidence} confidence)` : ""}:`
                          : "Asked last, wouldn't take it so changed:"}
                      </b>{" "}
                      {s.opinion.confirm.text}
                    </p>
                  ) : null}
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

// The key that opens the whole council's dialog, with its mark: for a decision the council settled.
export function CouncilOpen({ target, children }: { target: string; children: string }) {
  return (
    <OpenDialog target={target} className="quiet s council-open" stay>
      <CouncilIcon />
      {children}
    </OpenDialog>
  );
}
