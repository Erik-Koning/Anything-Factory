// The Macs a team runs on, on its overview, for whoever runs it or sets its rules, each with what's theirs: a line for each, with its part, who is at work there,
// when it was last heard from and what the team spent on it, and behind ⋯ what can be asked of it, each with a code: its
// subscriptions, a limit on what the team spends there, that it takes the lead, or leaves. One that can't be asked says why
// and what to run instead. What was asked last shows on the Mac's own line until it's done, and one being put on the team
// has a line from the moment it's asked. A page of its own (app/t/[team]/macs) puts another Mac on it.
import Link from "next/link";
import { type ReactNode, useId } from "react";
import { forgetMacAction, machineLimitsAction, macAction, withdrawMacAction } from "../app/t/[team]/actions.ts";
import type { Limits } from "../../lib/tasks/controls.ts";
import { macOpen, type MacState, macStepWords, macWithdraws } from "../../lib/tasks/mac.ts";
import { limitDollars } from "../../lib/tasks/spend.ts";
import type { LeadsOwn } from "../../lib/tasks/teams.ts";
import type { JoinsFrom, MacRow, NotNow } from "../server/macs-view.ts";
import { dollars } from "../server/views.ts";
import { listed } from "./mac-standing.ts";
import { ActionForm } from "./action-form.tsx";
import { percentWords } from "./budget-words.ts";
import { Command } from "./command.tsx";
import { JOIN_MARKS, joinMarks } from "./mac-marks.ts";
import { Marks } from "./marks.tsx";
import { NoteText } from "./note-text.tsx";
import { CloseDialog, Dialog, MoreMenu, OpenDialog } from "./overlays.tsx";
import { Refresh } from "./refresh.tsx";
import { SubmitButton } from "./submit-button.tsx";
import { SubscriptionsForm } from "./subscriptions-form.tsx";
import { CodeField } from "./team-controls.tsx";
import { Ago, Chip } from "./ui.tsx";

type Unit = "usd" | "subscription";
// What the viewer may ask here: of the Macs' part in the team, and of its rules (its subscriptions and its limits). An
// organisation may give the two to different people.
interface May {
  run: boolean;
  rules: boolean;
}

export function MacsPanel({
  team,
  rows,
  apart,
  from,
  limits,
  week,
  unit,
  own,
  may,
  ahead,
}: {
  team: { name: string; title: string; roles: string[] };
  rows: MacRow[];
  // What was asked of Macs that aren't on it: those joining, and those that left.
  apart: MacState[];
  from: JoinsFrom | NotNow;
  limits: Limits | null;
  // One subscription's week in dollars, once measured; and what the budget is in, once it says how much.
  week: number | null;
  unit: Unit | null;
  // What only its lead has, by name.
  own: LeadsOwn | null;
  may: May;
  // What a Mac that's asked to join does first, by its id.
  ahead: Record<string, string[]>;
}) {
  const [one] = rows;
  // One that has nothing of its own to say or to change: it leads, it reports, and no limit is on it alone.
  const alone = rows.length === 1 && one?.part === "leads" && !one.quiet && !one.limit && !one.ask && !apart.length;
  const asked = [...rows.flatMap(({ ask }) => ask ?? []), ...apart].some(macOpen);
  return (
    <section className="panel" id="macs" aria-labelledby="macs-h">
      <h2 id="macs-h">Macs{rows.length > 1 ? <span className="muted">{rows.length}</span> : null}</h2>
      {alone ? (
        <p className="small">
          <b className="code">{one.name}</b> runs the team by itself: it leads it, and everyone works there.
        </p>
      ) : rows.length || apart.length ? (
        <ul className="plain rows">
          {rows.map((row, index) => {
            // A name taken over from a Mac that's gone is on two lines until that one is off the list.
            const same = rows.slice(0, index).filter(({ name }) => name === row.name).length;
            const id = `mac-${row.name}${same ? `-${same + 1}` : ""}`;
            return (
              <Row
                key={id}
                id={id}
                team={team}
                row={row}
                lead={rows.find(({ part }) => part === "leads")?.name ?? null}
                {...{ limits, week, unit, own, may }}
              />
            );
          })}
          {apart.map((state) => (
            <li key={state.ask.machine}>
              <div className="head">
                <h3 className="mac-name">
                  <b className="code">{state.ask.name}</b>
                </h3>
                <AskChip state={state} />
              </div>
              <Asked team={team.name} state={state} mayRun={may.run} ahead={ahead[state.ask.machine]} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Which Macs run the team shows here once they say so themselves, at their next run.</p>
      )}
      {may.run ? <AnotherMac team={team.name} from={from} /> : null}
      {asked ? <Refresh every={10} /> : null}
    </section>
  );
}

// The way to put another Mac on the team, or why none can be yet, beside a key that then can't be pressed.
function AnotherMac({ team, from }: { team: string; from: JoinsFrom | NotNow }) {
  if (!("why" in from))
    return (
      <div className="start-actions macs-more">
        <Link className="button" href={`/t/${team}/macs`}>
          Put another Mac on it
        </Link>
      </div>
    );
  return (
    <div className="macs-more">
      <div className="start-actions">
        <button type="button" disabled aria-describedby="another-mac-why">
          Put another Mac on it
        </button>
        <span className="hint" id="another-mac-why">
          {from.why}
        </span>
      </div>
      {from.command ? <Command>{from.command}</Command> : null}
    </div>
  );
}

const PART_SAID: Record<MacRow["part"], string> = { leads: "leads", "stands by": "stands by to lead", builds: "builds" };

function Row({
  id,
  team,
  row,
  lead,
  limits,
  week,
  unit,
  own,
  may,
}: {
  id: string;
  team: { name: string; title: string; roles: string[] };
  row: MacRow;
  lead: string | null;
  limits: Limits | null;
  week: number | null;
  unit: Unit | null;
  own: LeadsOwn | null;
  may: May;
}) {
  const { name } = row;
  const title = team.title || team.name;
  const dialog = (what: string): string => `${id}-${what}`;
  return (
    <li>
      <div className="head">
        <h3 className="mac-name">
          <b className="code">{name}</b>
        </h3>
        <Chip>{PART_SAID[row.part]}</Chip>
        {row.quiet ? <Chip tone="caution">not reporting</Chip> : null}
        {row.full ? <Chip tone="caution">at its limit</Chip> : null}
        <MoreMenu label={`More for ${name}`}>
          {may.rules ? (
            <>
              <OpenDialog target={dialog("subscriptions")} className="menu-item">
                Its subscriptions…
              </OpenDialog>
              <OpenDialog target={dialog("limit")} className="menu-item">
                Limit what it spends…
              </OpenDialog>
            </>
          ) : null}
          {row.part === "leads" || !may.run ? null : (
            <OpenDialog target={dialog("lead")} className="menu-item">
              Make it the lead…
            </OpenDialog>
          )}
          {may.run ? (
            <>
              {may.rules || row.part !== "leads" ? <hr /> : null}
              <OpenDialog target={dialog("leave")} className="menu-item danger">
                Take it off the team…
              </OpenDialog>
            </>
          ) : null}
        </MoreMenu>
      </div>
      <p className="small">
        <AtWorkThere team={team.name} row={row} />
      </p>
      <p className="small muted">
        {row.seen ? (
          <>
            Last heard from <Ago at={row.seen} />
          </>
        ) : (
          "Not heard from yet"
        )}
        <SpentThere row={row} limits={limits} week={week} />
      </p>
      {row.full ? <p className="small">{row.full}</p> : null}
      {row.gone ? <p className="small">{`${name} was ${row.gone}. If it's gone for good, take it off the team, behind ⋯.`}</p> : null}
      {row.ask ? <Asked team={team.name} state={row.ask} quiet={row.quiet} mayRun={may.run} /> : null}

      {may.rules ? (
        <>
          <Dialog id={dialog("subscriptions")} title={`${title}'s subscriptions on ${name}`}>
            <OrWhy no={row.no.subscriptions} label="Save this order">
              <p className="small">
                {row.part === "leads"
                  ? `The Claude subscriptions on ${name}, in the order the team takes them there. Settings has the same order, with what each role runs on now.`
                  : `The Claude subscriptions on ${name}. Its members take them in order, and move to the next when one closes.`}
              </p>
              <SubscriptionsForm
                team={team.name}
                {...(row.part === "leads" || !row.id ? {} : { machine: { id: row.id, name } })}
                roles={row.part === "leads" ? team.roles : Object.keys(row.subscriptions?.roles ?? {})}
                options={row.subscriptions?.available ?? []}
                use={row.subscriptions?.use ?? {}}
              />
            </OrWhy>
          </Dialog>

          <Dialog id={dialog("limit")} title={`What ${title} may spend on ${name}`}>
            <OrWhy no={row.no.limit} label="Set the limit">
              <LimitForm team={team.name} row={row} unit={unit} week={week} id={dialog("limit")} />
            </OrWhy>
          </Dialog>
        </>
      ) : null}

      {row.part === "leads" || !may.run ? null : (
        <Dialog id={dialog("lead")} title={`Make ${name} the lead`}>
          <OrWhy no={row.no.lead} label="Make it the lead">
            <MacForm team={team.name} what="lead" machine={row.id} id={dialog("lead")} label="Make it the lead">
              <p>
                {name} takes over the planner, the reviews and the merges, from what the team has pushed. {lead ?? "The lead before it"} stops leading once
                it sees that, and stands by.
              </p>
              {row.named ? null : (
                <p className="small">
                  First {lead ?? "the lead"} says in the team&apos;s rules that {name} may lead, and pushes that: one line of <code>.a6g/team.json</code>.
                </p>
              )}
              {own && (own.connections.length || own.secrets.length) ? (
                <p className="small">
                  What only {lead ?? "that Mac"} has stays there: {listed([...own.connections.map((c) => `its connection to ${c}`), ...own.secrets])}. The
                  team is without {own.connections.length + own.secrets.length === 1 ? "it" : "them"} until {name} has its own.
                </p>
              ) : null}
            </MacForm>
          </OrWhy>
        </Dialog>
      )}

      {may.run ? (
        <Dialog id={dialog("leave")} title={`Take ${name} off ${title}`}>
          {row.gone ? (
            <Forget team={team.name} name={name} gone={row.gone} id={dialog("leave")} />
          ) : (
            <OrWhy no={row.no.leave} label="Take it off the team">
              <LeaveForm team={team.name} row={row} id={dialog("leave")} />
            </OrWhy>
          )}
        </Dialog>
      ) : null}
    </li>
  );
}

// What a dialog is for, or why it can't be done from here and what to run instead, with its key there but not to press.
function OrWhy({ no, label, children }: { no: NotNow | null; label: string; children: ReactNode }) {
  const id = useId();
  if (!no) return children;
  return (
    <div className="stack">
      <p id={id}>{no.why}</p>
      {no.command ? <Command>{no.command}</Command> : null}
      <div className="inline">
        <button type="button" disabled aria-describedby={id}>
          {label}
        </button>
        <CloseDialog className="quiet">Close</CloseDialog>
      </div>
    </div>
  );
}

function LeaveForm({ team, row, id }: { team: string; row: MacRow; id: string }) {
  const { name } = row;
  // It's leaving once those at work there have finished: all that's left to ask is that they stop.
  const finishing = row.ask?.ask.do === "leave" && macOpen(row.ask);
  return (
    <MacForm team={team} what="leave" machine={row.id} id={id} label={finishing ? "Stop them, and take it off" : "Take it off the team"}>
      {finishing ? (
        <>
          <input type="hidden" name="stop" value="now" />
          <p>It leaves once those at work there have finished. This stops them now, and what they hadn&apos;t handed in is begun again elsewhere.</p>
        </>
      ) : (
        <>
          <p>
            Nobody starts there any more, and what they had claimed goes back to the team. {name} keeps its checkout, with anything in it that isn&apos;t
            pushed, and says where that is. You can put it back on the team from here.
          </p>
          <fieldset className="choices">
            <legend>Those at work there now</legend>
            <label className="check">
              <input type="radio" name="stop" value="finish" defaultChecked />
              <span>Finish what they&apos;re on first</span>
            </label>
            <label className="check">
              <input type="radio" name="stop" value="now" />
              <span>Are stopped now; what they hadn&apos;t handed in is begun again elsewhere</span>
            </label>
          </fieldset>
        </>
      )}
      {row.quiet ? <p className="hint">{name} isn&apos;t reporting now, so it leaves once it&apos;s back, if that&apos;s within a day.</p> : null}
    </MacForm>
  );
}

// One nobody has heard from for a day or longer: it can't be asked to leave, and its record can go.
function Forget({ team, name, gone, id }: { team: string; name: string; gone: string; id: string }) {
  return (
    <ActionForm action={forgetMacAction} className="stack">
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="name" value={name} />
      <p>
        {name} was {gone}, so it can&apos;t be asked to leave. This takes it off the team&apos;s list, and changes nothing on {name}: if it&apos;s on again
        after all, it puts itself back within a few minutes.
      </p>
      <p className="small">
        {name} keeps what it had, the password of the team&apos;s task database among it. If somebody else may have that Mac now, change that password, and
        unlink it under <Link href="/machines">Machines</Link>.
      </p>
      <CodeField id={`${id}-code`} />
      <div className="inline">
        <SubmitButton className="danger">Take it off the team</SubmitButton>
        <CloseDialog className="quiet">Cancel</CloseDialog>
      </div>
    </ActionForm>
  );
}

function MacForm({
  team,
  what,
  machine,
  id,
  label,
  children,
}: {
  team: string;
  what: "leave" | "lead";
  machine: string | null;
  id: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <ActionForm action={macAction} className="stack">
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="do" value={what} />
      <input type="hidden" name="machine" value={machine ?? ""} />
      {children}
      <CodeField id={`${id}-code`} />
      <div className="inline">
        <SubmitButton className={what === "leave" ? "danger" : "primary"}>{label}</SubmitButton>
        <CloseDialog className="quiet">Cancel</CloseDialog>
      </div>
    </ActionForm>
  );
}

function LimitForm({ team, row, unit, week, id }: { team: string; row: MacRow; unit: Unit | null; week: number | null; id: string }) {
  const { name, limit } = row;
  return (
    <ActionForm key={JSON.stringify(limit)} action={machineLimitsAction} className="stack">
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="name" value={name} />
      <p>
        At a limit {name} starts nobody more until the next day or week begins; whoever is at work there finishes, and the team&apos;s other Macs go on.
        The team&apos;s own budget holds as well.
      </p>
      {unit ? null : (
        <fieldset className="choices">
          <legend>In</legend>
          <label className="check">
            <input type="radio" name="unit" value="usd" defaultChecked />
            <span>Dollars, API-equivalent</span>
          </label>
          <label className="check">
            <input type="radio" name="unit" value="subscription" />
            <span>Percent of a subscription&apos;s week: {percentWords(week)}</span>
          </label>
        </fieldset>
      )}
      <div className="inline">
        <label htmlFor={`${id}-daily`}>
          A day
          <input id={`${id}-daily`} name="daily" inputMode="decimal" defaultValue={limit?.daily ?? ""} autoComplete="off" />
        </label>
        <label htmlFor={`${id}-weekly`}>
          A week
          <input id={`${id}-weekly`} name="weekly" inputMode="decimal" defaultValue={limit?.weekly ?? ""} autoComplete="off" />
        </label>
      </div>
      <p className="hint">
        {unit === "usd"
          ? "In dollars, API-equivalent, as the team's budget is. "
          : unit
            ? `In percent of a subscription's week, as the team's budget is: ${percentWords(week)}. `
            : ""}
        Blank for no limit. To have nobody start there, take it off the team.
      </p>
      <CodeField id={`${id}-code`} />
      <div className="inline">
        <SubmitButton className="primary">Set the limit</SubmitButton>
        <CloseDialog className="quiet">Cancel</CloseDialog>
      </div>
    </ActionForm>
  );
}

function AtWorkThere({ team, row }: { team: string; row: MacRow }) {
  const who = row.members.map(([role, n]) => `${n} ${role.replaceAll("-", " ")}${n === 1 ? "" : "s"}`);
  if (!who.length && !row.tasks.length) return "Nobody at work.";
  return (
    <>
      {who.length ? `${listed(who)} at work` : "At work"}
      {row.tasks.map(({ id, title }, index) => (
        <span key={id}>
          {index ? (index === row.tasks.length - 1 ? " and " : ", ") : " on "}
          <Link href={`/t/${team}/tasks/${id}`} title={title}>
            #{id}
          </Link>
        </span>
      ))}
      .
    </>
  );
}

// What the team spent there, against its limit where it has one.
function SpentThere({ row, limits, week }: { row: MacRow; limits: Limits | null; week: number | null }) {
  if (!row.spent && !row.limit) return null;
  const each = [
    [row.spent?.today ?? 0, row.limit?.daily ?? null, "today"],
    [row.spent?.week ?? 0, row.limit?.weekly ?? null, "this week"],
  ] as const;
  return each.map(([spent, cap, when]) => {
    const most = cap === null ? null : limitDollars(cap, limits ?? {}, week);
    return (
      <span key={when}>
        {" · "}
        {dollars(spent)}
        {cap === null ? "" : most === null ? ` (its limit, ${cap}% of a subscription's week, waits for that to be measured)` : ` of ${dollars(most)}`}{" "}
        {when}
      </span>
    );
  });
}

function AskChip({ state }: { state: MacState }) {
  const { step, ask, lost } = state;
  if (lost) return <Chip tone="warn">gone quiet</Chip>;
  if (step === "failed") return <Chip tone="warn">stopped</Chip>;
  if (step === "refused") return <Chip tone="warn">refused</Chip>;
  if (step === "expired") return <Chip tone="warn">not picked up</Chip>;
  if (step === "done") return <Chip>{ask.do === "leave" ? "off the team" : "joined"}</Chip>;
  return <Chip>{ask.do === "join" ? "joining" : ask.do === "leave" ? "leaving" : "taking the lead"}</Chip>;
}

// What a Mac does at each step, once it's at it.
function doing({ step, ask, problem }: MacState): string {
  const { name } = ask;
  switch (step) {
    case "naming":
      return "The team's lead is putting its own name in the team's rules, and pushing them.";
    case "named":
      return `The team's rules name its lead. ${name} goes on within a few minutes.`;
    case "picked-up":
      return `${name} has the ask, and is checking that it can do it.`;
    case "waits":
      return problem ?? `${name} waits until the team's rules name its lead.`;
    case "repository":
      return "Getting the team's code from GitHub.";
    case "register":
      return "Registering the Mac with the team, in a checkout of its own.";
    case "leaving":
      return ask.stop === "now" ? "Stopping those at work there." : "Nobody starts there any more. It leaves once those at work there have finished.";
    case "leading":
      return "Taking over from what the team has pushed.";
    default:
      return "";
  }
}

// What a Mac was asked last and how far it has got, and when it stopped, why and what to do about it.
function Asked({ team, state, mayRun, quiet = false, ahead = [] }: { team: string; state: MacState; mayRun: boolean; quiet?: boolean; ahead?: string[] }) {
  const { ask, step, lost } = state;
  const { name } = ask;
  const over = !macOpen(state) && step !== "done";
  const marks = ask.do === "join" ? joinMarks(state) : null;
  const wanted = ask.do === "join" ? "join the team" : ask.do === "lead" ? "lead the team" : "leave the team";
  const reached = marks && step !== "done" ? JOIN_MARKS[marks.at] : undefined;
  // Taking the ask back: what that does, for one still under way and for one that's over.
  const leaving = ask.do === "leave" && step !== "refused" && step !== "expired";
  const back = leaving ? "Keep it on the team" : over ? "Clear" : "Withdraw";
  return (
    <div className="stack mac-ask">
      {marks ? (
        <Marks
          label={`How far ${name} has got`}
          marks={JOIN_MARKS.map(({ label }, index) => ({ label, state: marks.states[index] ?? "todo" }))}
          reached={reached ? { at: marks.at, label: reached.label } : null}
        />
      ) : null}
      {step === "done" ? (
        <p className="small">
          {macStepWords(state)}, <Ago at={state.at} />.
        </p>
      ) : over ? (
        <>
          <p className="notice error">
            {lost
              ? `${name} was asked to ${wanted}, and hasn't said anything of it for longer than that takes.`
              : step === "expired"
                ? `${name} was asked to ${wanted}, and didn't pick it up within a day, so that was dropped.`
                : (state.problem ?? `${name} was asked to ${wanted}, and stopped without saying why.`)}
            {state.said ? <span className="said">{state.said}</span> : null}
          </p>
          {lost || step === "expired" ? (
            <p className="small">Check that it&apos;s on. To see what it has to do, and how far it got, on {name}:</p>
          ) : state.fix ? (
            <p className="small">{state.fix}</p>
          ) : null}
          {lost || step === "expired" ? (
            <Command>a6g projects</Command>
          ) : state.command ? (
            <Command>{state.command}</Command>
          ) : state.fix?.endsWith(":") ? (
            // It gave one this site doesn't know as the factory's own, so it isn't shown to be pasted; there, it's listed.
            <Command>a6g projects</Command>
          ) : null}
        </>
      ) : step === "waiting" ? (
        <p className="small">
          Asked to {wanted} <Ago at={state.asked} />.{" "}
          {ahead.length ? `${name} does one thing at a time, and this waits behind ${listed(ahead)}.` : `${name} looks every minute.`}
          {quiet ? " It isn't reporting now, so nothing happens until it's on with its watchdog running." : ""}
        </p>
      ) : (
        <p className="small">
          {doing(state)}{" "}
          <span className="muted">
            This step began <Ago at={state.at} />.
          </span>
        </p>
      )}
      {state.notes.length ? (
        <ul className="plain notes small">
          {state.notes.map((note, index) => (
            <li key={index}>
              <NoteText text={note} />
            </li>
          ))}
        </ul>
      ) : null}
      {mayRun && macWithdraws(state) ? (
        <div className="start-actions">
          {over && ask.do === "join" ? (
            <Link className="button s" href={`/t/${team}/macs?machine=${ask.machine}`}>
              Ask it again
            </Link>
          ) : null}
          <ActionForm action={withdrawMacAction}>
            <input type="hidden" name="team" value={team} />
            <input type="hidden" name="of" value={state.control.id} />
            <SubmitButton className="quiet s" label={`${back}: ${name}`}>
              {back}
            </SubmitButton>
          </ActionForm>
          {/* Nobody starts there until it's settled, which the reason it stopped doesn't say. */}
          {leaving && over ? <span className="hint">Nobody starts on {name} until it has left, or you keep it.</span> : null}
        </div>
      ) : null}
    </div>
  );
}
