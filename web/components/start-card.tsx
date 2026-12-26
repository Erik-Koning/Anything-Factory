// An ask to start a team (lib/tasks/start.ts), on the Teams page: what was asked, of which Mac, how far it has got,
// and, when it stopped or its Mac went quiet, why, what to do about it and the command to run. Withdrawn while it waits;
// stopped, with a code, while it's under way; asked again or cleared once it's over.
import Link from "next/link";
import { Fragment } from "react";
import { stopStartAction, withdrawStartAction } from "../app/new/actions.ts";
import { GITHUB_REPO, repoOf, STEP_WORDS } from "../../lib/tasks/start.ts";
import { noStop, type Start, startOpen } from "../server/starts.ts";
import { ActionForm } from "./action-form.tsx";
import { Command } from "./command.tsx";
import { CloseDialog, Dialog, OpenDialog } from "./overlays.tsx";
import { MARKS } from "./start-marks.ts";
import { SubmitButton } from "./submit-button.tsx";
import { CodeField } from "./team-controls.tsx";
import { Ago, Chip } from "./ui.tsx";

// A mark's state in a sign as well as a colour, for anyone who can't tell the two bars apart.
const SIGN = { done: "✓", now: "▸", stopped: "✕", off: "■", held: "‖", todo: "" } as const;

// A note the Mac wrote, its repositories as names (owner/name), each a link to it on GitHub.
function NoteText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\b[A-Za-z0-9-]+\/[A-Za-z0-9._-]+[A-Za-z0-9_-])/).map((part, index) =>
        GITHUB_REPO.test(part) ? (
          <a key={index} className="code" href={`https://github.com/${part}`} rel="noreferrer">
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  );
}

// Stopping a start under way, or why it can't be from here, beside a key that then can't be pressed.
function StopStart({ start, why }: { start: Start; why: string | null }) {
  const { ask, team, control } = start;
  const id = `stop-start-${team}`;
  if (why)
    return (
      <div className="start-actions">
        <button type="button" className="danger s" disabled aria-describedby={`${id}-why`}>
          Stop…
        </button>
        <span className="hint" id={`${id}-why`}>
          {why}
        </span>
      </div>
    );
  return (
    <div className="start-actions">
      <OpenDialog target={id} className="danger s" label={`Stop starting ${ask.title}…`}>
        Stop…
      </OpenDialog>
      <Dialog id={id} title={`Stop starting ${ask.title}`}>
        <ActionForm action={stopStartAction} className="stack">
          <input type="hidden" name="team" value={team} />
          <input type="hidden" name="of" value={control.id} />
          <p>
            Within a minute {ask.machineName} ends everything it runs for this start: its setup agent, its checks, and what they brought up. No team is
            registered, and it spends nothing more.
          </p>
          <p className="hint">
            What it has made stays: its files on {ask.machineName}, and anything on GitHub. This card then says where, and gives the command that goes on
            from there; asking again starts it over.
          </p>
          <CodeField id={`${id}-code`} />
          <div className="inline">
            <SubmitButton className="danger">Stop the start</SubmitButton>
            <CloseDialog className="quiet">Cancel</CloseDialog>
          </div>
        </ActionForm>
      </Dialog>
    </div>
  );
}

// `published`: the team has its own row by now, though its start hasn't ended. `stops`: whether its Mac's version reads
// an ask to stop. `ahead`: those its Mac does before it.
export function StartCard({ start, up, published, stops, ahead }: { start: Start; up: boolean; published: boolean; stops: boolean; ahead: Start[] }) {
  const { ask, step, team, lost } = start;
  const ended = step === "failed" || step === "refused" || step === "expired" || lost !== null;
  const { name: folder, create } = repoOf(ask);
  // Set up and paused, as asked: its last mark waits for the operator instead of saying it started.
  const waits = step === "started" && ask.hold === true;
  // Over because someone asked for that: what they wanted, so nothing on it reads as a fault.
  const off = start.calledOff;
  const underWay = startOpen(start) && step !== "waiting";
  const why = underWay ? noStop(start, { reads: stops, published }) : null;
  // Asked to stop, and not too late for it.
  const stopping = why ? null : start.stopping;
  const at = waits ? MARKS.length - 1 : MARKS.findIndex((mark) => mark.step === (step === "failed" ? start.stoppedAt : step));
  const mark = (index: number): keyof typeof SIGN =>
    waits
      ? index < at
        ? "done"
        : "held"
      : step === "started"
        ? "done"
        : at < 0
          ? "todo"
          : index < at
            ? "done"
            : index > at
              ? "todo"
              : step === "failed" || lost
                ? off
                  ? "off"
                  : "stopped"
                : "now";
  const chip = lost
    ? { text: lost === "unlinked" ? "Mac not linked" : "gone quiet", tone: "warn" }
    : step === "waiting"
      ? { text: ahead.length ? "waiting its turn" : "waiting for the Mac", tone: "caution" }
      : step === "expired"
        ? { text: "not picked up", tone: "warn" }
        : step === "failed"
          ? off
            ? { text: "stopped, as asked", tone: "" }
            : { text: "stopped", tone: "warn" }
          : step === "refused"
            ? { text: "refused", tone: "warn" }
            : step === "started"
              ? { text: waits ? "set up, waiting for you" : "started", tone: waits ? "caution" : "ok" }
              : stopping
                ? { text: "stopping…", tone: "caution" }
                : { text: STEP_WORDS[step].toLowerCase(), tone: "ok" };
  const current = at >= 0 ? MARKS[at] : undefined;
  return (
    <li className={`start-card${off ? " off" : ended ? " ended" : waits || stopping ? " held" : ""}`} id={`start-${team}`}>
      <div className="head">
        <h3 className="title">{ask.title}</h3>
        <Chip tone={chip.tone}>{chip.text}</Chip>
      </div>
      <p className="muted small where">
        <span className="code">{team}</span> on <b>{ask.machineName}</b>,{" "}
        {"github" in ask.repo ? (
          <>
            from GitHub <span className="code">{ask.repo.github}</span>
          </>
        ) : (
          <>
            {create ? ("publish" in ask.repo && ask.repo.publish ? "in a new repository, on GitHub too," : "in a new repository") : "in"}{" "}
            <span className="code">{folder}</span>
          </>
        )}
        {step === "waiting" ? null : (
          <>
            {" "}
            · asked <Ago at={start.asked} />
          </>
        )}
      </p>
      <ol className="marks" aria-label={`How far ${ask.title} has got`}>
        {MARKS.map(({ step: name, label }, index) => {
          const state = mark(index);
          return (
            <li key={name} className={state} aria-current={state === "now" ? "step" : undefined}>
              <span className="dot" aria-hidden="true" />
              <span className="mark-name">
                {SIGN[state] ? (
                  <span className="sign" aria-hidden="true">
                    {SIGN[state]}{" "}
                  </span>
                ) : null}
                {state === "held" ? "Waiting" : label}
                <span className="sr">
                  {state === "done"
                    ? ", done"
                    : state === "stopped" || state === "off"
                      ? ", stopped here"
                      : state === "now"
                        ? ", under way"
                        : state === "held"
                          ? ", for you"
                          : ""}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
      {/* On a phone the marks are bars alone: the step they've reached is said once, under them. */}
      {current && (step !== "started" || waits) ? (
        <p className="marks-now" aria-hidden="true">
          {SIGN[mark(at)]} Step {at + 1} of {MARKS.length}: {waits ? "Waiting for you" : current.label}
        </p>
      ) : null}
      {lost === "unlinked" ? (
        <>
          <p className="notice error">
            {ask.machineName} isn&apos;t linked to the site any more, so {step === "waiting" ? "it won't see this" : "it can't be asked how far it got"}.
          </p>
          <p className="small">Link it again to ask it, or ask another Mac. On {ask.machineName}:</p>
          <Command>a6g connect app</Command>
        </>
      ) : lost ? (
        <>
          <p className="notice error">
            {ask.machineName} last said anything of it <Ago at={start.at} />, and no step takes that long.
          </p>
          <p className="small">Check it&apos;s on and awake: if it&apos;s still at it, it goes on by itself. If it isn&apos;t, on {ask.machineName}:</p>
          <Command>{`a6g projects start ${team}`}</Command>
        </>
      ) : step === "waiting" ? (
        <p className="small">
          Asked <Ago at={start.asked} />.{" "}
          {ahead.length ? (
            <>
              It waits behind{" "}
              {ahead.map((other, index) => (
                <Fragment key={other.team}>
                  {index ? ", then " : ""}
                  <a href={`#start-${other.team}`}>{other.ask.title}</a>
                </Fragment>
              ))}
              {ahead.length > 1 ? "," : ""} on {ask.machineName}, which sets up one project at a time. It starts by itself once{" "}
              {ahead.length > 1 ? "those are" : "that's"} done.
            </>
          ) : (
            `${ask.machineName} looks every minute.`
          )}
          {up === false ? ` It isn't reporting now, so nothing starts until it's on with its watchdog running.` : ""}
        </p>
      ) : step === "expired" ? (
        <>
          <p className="notice error">{ask.machineName} didn&apos;t pick it up within a day, so it was dropped.</p>
          <p className="small">Check it&apos;s on and still starts projects. On {ask.machineName}:</p>
          <Command>a6g projects</Command>
        </>
      ) : step === "started" ? (
        waits ? (
          <div className="start-actions">
            <span className="small">Set up and checked, and paused as you asked: nothing runs or spends until you resume it.</span>
            <Link className="button s" href={`/t/${team}`}>
              Open to resume
            </Link>
          </div>
        ) : (
          <p className="small">The team is started. Its row shows below once it has published its settings, at its next run.</p>
        )
      ) : ended ? (
        <>
          {/* Why, in a sentence; then what the command that failed said, in its own words and its own face. */}
          <p className={off ? "notice" : "notice error"}>
            {start.problem ?? "It stopped, and didn't say why."}
            {start.said ? <span className="said">{start.said}</span> : null}
          </p>
          {start.fix ? <p className="small">{start.fix}</p> : null}
          {start.command ? <Command>{start.command}</Command> : null}
        </>
      ) : stopping ? (
        <p className="small">
          Asked to stop <Ago at={stopping.at} />. {ask.machineName} looks every minute.
          {up ? "" : " It isn't reporting now, so it stops once it's back."}
        </p>
      ) : (
        <p className="small">
          {current?.doing}{" "}
          <span className="muted">
            This step began <Ago at={start.at} />.
          </span>
        </p>
      )}
      {/* What the Mac's steps did that you should know: the repository cloned or forked, made on GitHub. */}
      {start.notes.filter((note) => !waits || !note.startsWith("Set up, and waiting")).length ? (
        <ul className="plain notes small">
          {start.notes
            .filter((note) => !waits || !note.startsWith("Set up, and waiting"))
            .map((note, index) => (
              <li key={index}>
                <NoteText text={note} />
              </li>
            ))}
        </ul>
      ) : null}
      {underWay && !stopping ? <StopStart start={start} why={why} /> : null}
      {step === "waiting" || ended ? (
        <div className="start-actions">
          {ended && !published ? (
            <Link className="button s" href={`/new?again=${team}`}>
              Ask again
            </Link>
          ) : null}
          <form action={withdrawStartAction}>
            <input type="hidden" name="team" value={team} />
            <SubmitButton className="quiet s" label={`${ended ? "Clear" : "Withdraw"} ${ask.title}`}>
              {ended ? "Clear" : "Withdraw"}
            </SubmitButton>
          </form>
          {/* The ways out, and how they differ. */}
          {ended && published ? (
            <span className="hint">The team is registered, and its row is below. Clear only removes this card.</span>
          ) : ended ? (
            <span className="hint">
              {start.command && step === "failed" ? "Or ask again" : "Ask again"} {lost === "unlinked" ? "" : `to have ${ask.machineName} start over, `}
              with the form as you left it.{" "}
              {lost === "silent" ? `Clear removes this card, and ends the start if ${ask.machineName} is still at it.` : "Clear only removes this card."}
            </span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
