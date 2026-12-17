import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment } from "react";
import { ActionForm } from "../../../../components/action-form.tsx";
import { AgreementForm } from "../../../../components/agreement-form.tsx";
import { LevelForm } from "../../../../components/level-form.tsx";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { Ago, Chip, Notice, type SearchParams } from "../../../../components/ui.tsx";
import {
  CONFIDENCE_MEANS,
  contactWords,
  GRADES,
  type Grade,
  isLevel,
  isReserved,
  KIND_MEANS,
  KINDS,
  LEVEL_MEANS,
  LEVEL_NAMES,
  LEVELS,
  type Level,
  REACH,
  releases,
  RESERVED,
  type Route,
  STAKES_MEAN,
  stepOf,
  tableOf,
} from "../../../../../lib/tasks/agreement.ts";
import { GUARDED_TOPICS } from "../../../../../lib/tasks/council.ts";
import { calibrationHints, checkIns, councilTightened } from "../../../../../lib/tasks/decisions.ts";
import { principlesOf } from "../../../../../lib/tasks/principles.ts";
import { can } from "../../../../server/access.ts";
import { agreementHistory, agreementPending, hintSays, levelsRead, messagesFields, readsAgreement, topicRows, toYou } from "../../../../server/decided.ts";
import { agreementOf } from "../../../../server/factory.ts";
import { askedBy } from "../../../../server/views.ts";
import { withdrawPrincipleAction } from "../actions.ts";
import { controlsFor, decisionsFor, readAhead, tasksOf, teamFor } from "../team.ts";

export const metadata: Metadata = { title: "Agreement" };

const DAYS = 30;
// A level's table, as it's read: across, how sure the team is of what you'd choose, the surest first; down, what a
// wrong call would cost.
const ACROSS: readonly Grade[] = ["high", "medium", "low"];
const SURE: Record<Grade, string> = { high: "Sure", medium: "Likely", low: "Unsure" };
const COSTS: Record<Grade, string> = { low: "Low", medium: "Medium", high: "High" };
const DOES: Record<Route, string> = { ask: "asks", tell: "flags", decide: "decides" };

// The three ways a question is graded: the two levels past hands-off grade it as hands-off does.
const GRADED: readonly Level[] = ["hands-on", "balanced", "hands-off"];
const gradedAs = (level: Level): Level => (GRADED.includes(level) ? level : "hands-off");

// A level as five dots, the ones up to it filled: the slider's stops, read at a glance.
function Stops({ level }: { level: Level }) {
  return (
    <span className="level-dots" role="img" aria-label={`Stop ${stepOf(level)} of ${LEVELS.length}`}>
      {LEVELS.map((stop, i) => (
        <span key={stop} data-on={i < stepOf(level) || undefined} />
      ))}
    </span>
  );
}

function Matrix({ level, inForce, title }: { level: Level; inForce: boolean; title: string }) {
  const table = tableOf(level);
  return (
    <div className={inForce ? "matrix-box in-force" : "matrix-box"}>
      <table className="figures matrix">
        <caption>
          <span className="title">{title}</span> {inForce ? <Chip tone="ok">in force</Chip> : null}
        </caption>
        <thead>
          <tr>
            <th scope="col">Stakes</th>
            {ACROSS.map((confidence) => (
              <th key={confidence} scope="col">
                {SURE[confidence]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {GRADES.map((stakes) => (
            <tr key={stakes}>
              <th scope="row">{COSTS[stakes]}</th>
              {ACROSS.map((confidence) => (
                <td key={confidence} data-route={table[stakes][confidence]}>
                  {DOES[table[stakes][confidence]]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The working agreement: how readily the team brings a question to the operator. What's in force, how the check-ins
// have gone, what each level does with a question, the form that changes it (with an authenticator code), and every
// earlier version. Admins only.
export default async function AgreementPage({ params, searchParams }: { params: Promise<{ team: string }>; searchParams: SearchParams }) {
  const { team: name } = await params;
  readAhead(name, "decisions", "controls");
  const { viewer, team } = await teamFor(name);
  if (!can(viewer, "team:control", team.name)) notFound();
  const [controls, decisions, tasks] = await Promise.all([controlsFor(team.name), decisionsFor(team.name), tasksOf(team.name)]);
  const { agreement, control } = agreementOf(controls);
  const reads = readsAgreement(team);
  const operator = team.operator ?? { technical: true };
  const rows = topicRows(agreement, operator);
  // What's left to the council is settled there only where the team has one: with none, it's always asked.
  const council = team.roles.includes("councillor");
  const left = rows.filter((row) => !row.locked && row.setting === "council").map((row) => row.topic);
  const asked = rows.filter((row) => !row.locked && (row.setting === "ask" || (row.setting === "council" && !council))).map((row) => row.topic);
  const never = rows.filter((row) => row.locked === "never" || (!row.locked && row.setting === "decide")).map((row) => row.topic);
  const history = agreementHistory(controls);
  // Where the council only advises since one of its decisions was overturned, until the topic is set again.
  const tightened = councilTightened(decisions, controls);
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const stats = checkIns(decisions, tasks, controls, since);
  // What the operator's own reviews and answers under the agreement in force suggest about it (since it was last
  // changed, within that time); nothing is changed for them.
  // A stop the team's factory version can't be set to isn't one to suggest.
  const hints = reads
    ? calibrationHints(decisions, tasks, controls, agreement, since, { ...operator, council }).filter(
        (hint) => hint.topic !== null || !isLevel(hint.set) || stepOf(hint.set) <= levelsRead(team)
      )
    : [];
  const base = `/t/${team.name}`;
  // Privacy and the team's rules are guarded where a council can tell what a choice moves: with none, or under a
  // hands-on agreement, they're always asked (lib/tasks/council.ts settlesUnder).
  // At the slider's last stop the operator has left all three to the team.
  const released = releases(agreement.level);
  const guards = council && agreement.level !== "hands-on" && !released;
  const guarded = guards ? RESERVED.filter((topic) => GUARDED_TOPICS.includes(topic)) : [];
  const always = released ? [] : RESERVED.filter((topic) => !guarded.includes(topic));
  const kinds = KINDS.filter((kind) => council || kind !== "split");
  // What the operator confirmed with their answers, which the team decides by; and those that ended.
  const principles = principlesOf(tasks, decisions, controls);
  const inForce = principles.filter((p) => !p.ended);
  const ended = principles.filter((p) => p.ended);
  const decides = can(viewer, "proposals:decide", team.name);
  return (
    <>
      <Notice searchParams={searchParams} />
      <p className="lede small">
        How readily the team brings a question to you, and what it decides in your place instead: one of the team&apos;s{" "}
        <Link href={`${base}/settings`}>settings</Link>.
      </p>
      <details className="guide">
        <summary>How this works</summary>
        <p>
          By what a wrong call would cost and how sure it is of what you&apos;d choose, the team asks you, decides and flags the call for your review, or
          decides and records it. Change it whenever the check-ins are too many, too few or about the wrong things.
        </p>
        <p>
          It routes judgments, so two things stay as they are at every level. What only you know or hold (a key, an account, a fact about your business)
          still comes to you, as blocked work in Waiting on you. Who approves the planner&apos;s proposals is the team&apos;s own setting (
          <code>approval</code> in its <code>team.json</code>). How often a message may reach you can be set here too, in place of the team&apos;s own.
        </p>
      </details>
      {reads ? null : (
        <p className="notice">
          This team&apos;s factory version doesn&apos;t read the agreement yet, and keeps no decision log. Upgrade it (<code>a6g upgrade {team.name}</code>
          , then <code>a6g rotate {team.name}</code>) and it can be set here.
        </p>
      )}
      {/* First, the one control most changes are: how much the team asks. */}
      {reads ? (
        <section className="panel" aria-labelledby="asks">
          <h2 id="asks">How much the team asks you</h2>
          <LevelForm team={team.name} level={agreement.level} council={council} stops={levelsRead(team)} />
        </section>
      ) : null}
      {/* Each as tall as what it holds: the figures are short beside what's in force. */}
      <div className="grid uneven">
        <section className="panel" aria-labelledby="in-force">
          <h2 id="in-force">In force</h2>
          <dl className="facts">
            <dt>Level</dt>
            <dd>
              <Stops level={agreement.level} /> <b>{LEVEL_NAMES[agreement.level]}</b>
              {/* Its name for a6g agreement, where that isn't the same word; what it means is said by the slider above. */}
              {LEVEL_NAMES[agreement.level].toLowerCase() === agreement.level ? null : (
                <>
                  {" "}
                  <span className="id">{agreement.level}</span>
                </>
              )}
              {reads ? null : (
                <>
                  {" "}
                  <span className="small">The team {LEVEL_MEANS[agreement.level]}.</span>
                </>
              )}
            </dd>
            <dt>Always asked</dt>
            <dd>{asked.length ? asked.join(", ") : <span className="muted">nothing beyond what&apos;s always yours</span>}</dd>
            {council && left.length ? (
              <>
                <dt>Left to the council</dt>
                <dd>
                  {left.join(", ")}{" "}
                  <span className="small muted">settled when every seat agrees, as a team decision for you to review; asked when they don&apos;t</span>
                </dd>
              </>
            ) : null}
            <dt>Never asked</dt>
            <dd>{never.length ? never.join(", ") : <span className="muted">nothing</span>}</dd>
            <dt>Always yours</dt>
            <dd>
              {always.length ? (
                always.join(", ")
              ) : (
                <>
                  a direction proposal{" "}
                  <span className="small muted">
                    at this level the team decides questions of privacy, its rules and the direction too, each flagged for you to review
                  </span>
                </>
              )}
            </dd>
            {guarded.length ? (
              <>
                <dt>Yours where it moves what you guard</dt>
                <dd>
                  {guarded.join(", ")}{" "}
                  <span className="small muted">
                    its council settles one only when every seat agrees and each finds the choice moves none of it, or follows a principle you confirmed;
                    flagged for you to review, and asked in every other case
                  </span>
                </dd>
              </>
            ) : null}
            <dt>Messages</dt>
            <dd>{agreement.contact ? contactWords(agreement.contact) : <span className="muted">as the team&apos;s own settings say</span>}</dd>
            <dt>Set</dt>
            <dd>
              {control ? (
                <>
                  by {askedBy(control.by)}, <Ago at={control.at} /> <span className="id">({control.id})</span>
                </>
              ) : (
                <span className="muted">
                  Nobody has changed it: this is the default, which {council ? "leaves a change of scope to the council" : "asks about a change of scope"}.
                </span>
              )}
            </dd>
          </dl>
          {stepOf(agreement.level) > levelsRead(team) ? (
            <p className="notice small">
              This team&apos;s factory version ({team.factory}) doesn&apos;t read &ldquo;{LEVEL_NAMES[agreement.level]}&rdquo;: it takes it for its default
              level, Balanced, which asks you more. Set a stop it reads with the slider above, or upgrade the team (<code>a6g upgrade {team.name}</code>
              ).
            </p>
          ) : null}
          {tightened.map((t) => (
            <p key={t.topic} className="notice small">
              The council only advises on <b>{t.topic}</b> for now: you overturned <Link href={`${base}/decided?all=yes#${t.decision}`}>{t.decision}</Link>
              , which it had settled. To let it settle {t.topic} again, leave {t.topic} to the council in the form <a href="#change">below</a> and press
              Change the agreement.
            </p>
          ))}
          {agreementPending(team.status, control) ? (
            <p className="small">
              <Chip tone="caution">waiting for the team&apos;s Mac</Chip> Questions and decisions follow it already; the planner is told within a minute.
            </p>
          ) : null}
          <h3>Standing instructions</h3>
          {agreement.notes ? <p className="text instructions">{agreement.notes}</p> : <p className="muted small">None.</p>}
        </section>
        <section className="panel" aria-labelledby="check-ins">
          <h2 id="check-ins">The last {DAYS} days</h2>
          {stats.asked + stats.decided + stats.flagged + stats.overturned === 0 ? (
            <p className="muted small">Nothing asked of you, and nothing decided for you.</p>
          ) : (
            <ul className="counts">
              <li>
                <b>{stats.asked}</b>
                <span className="small muted">Asked of you</span>
              </li>
              <li>
                <b>{stats.decided}</b>
                <span className="small muted">Decided for you</span>
              </li>
              <li>
                <b>{stats.flagged}</b>
                <span className="small muted">Of those, flagged</span>
              </li>
              <li>
                <b>{stats.overturned}</b>
                <span className="small muted">Overturned</span>
              </li>
            </ul>
          )}
          {/* The council's own numbers: whether its agreement stands in for the operator well is read off these. */}
          {stats.council.held ? (
            <p className="small council-numbers">
              <b>Its council:</b> {stats.council.held} held, {stats.council.settled} settled
              {stats.council.led ? ` (${stats.council.led} of them by the lead planner, where the seats didn't agree)` : ""}
              {stats.council.overturned ? ` (${stats.council.overturned} of them overturned by you)` : ""}, {stats.council.asked} left with you
              {stats.council.sentUp ? ` (${stats.council.sentUp} because a seat said it was yours)` : ""}.
            </p>
          ) : null}
          <p className="small">
            {stats.toReview ? `${stats.toReview} flagged ${stats.toReview === 1 ? "call waits" : "calls wait"} for your review. ` : ""}
            <Link href={`${base}/decided`}>Read what was decided →</Link>
          </p>
        </section>
      </div>

      {principles.length ? (
        <section className="panel" aria-labelledby="principles">
          <h2 id="principles">
            Principles you confirmed <span className="muted">{inForce.length}</span>
          </h2>
          <p className="hint">
            Each came with an answer of yours. The team settles the next question one covers by itself, and flags it for you under{" "}
            <Link href={`${base}/decided`}>Decided for you</Link>. Overturning a decision that followed one ends it; so does withdrawing it here.
          </p>
          {inForce.length ? (
            <ul className="plain rows principles">
              {inForce.map((p) => (
                <li key={p.id}>
                  <p>
                    <span className="id">{p.id}</span> {p.topic ? <Chip tone="">{p.topic}</Chip> : null} {p.text}
                  </p>
                  <p className="small muted">
                    From your answer on <Link href={`${base}/tasks/${p.task}`}>#{p.task}</Link>, <Ago at={p.at} />
                  </p>
                  {decides ? (
                    <ActionForm action={withdrawPrincipleAction}>
                      <input type="hidden" name="team" value={team.name} />
                      <input type="hidden" name="id" value={p.id} />
                      <SubmitButton className="quiet">Withdraw {p.id}</SubmitButton>
                    </ActionForm>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">None in force.</p>
          )}
          {ended.length ? (
            <details className="more">
              <summary>Ended ({ended.length})</summary>
              <ul className="plain rows principles">
                {ended.map((p) => (
                  <li key={p.id}>
                    <p>
                      <span className="id">{p.id}</span> {p.text}
                    </p>
                    <p className="small muted">
                      From <Link href={`${base}/tasks/${p.task}`}>#{p.task}</Link>: {p.ended}.
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      ) : null}

      {hints.length ? (
        <section className="panel" aria-labelledby="hints">
          <h2 id="hints">
            What your reviews and answers suggest <span className="muted">{hints.length}</span>
          </h2>
          <p className="hint">
            From what you reviewed and answered under the agreement in force: since it was last changed, and at most the last {DAYS} days. Nothing changes
            until you change it: the level with the slider <a href="#asks">above</a>, a topic in the form <a href="#change">below</a>.
          </p>
          <ul className="plain rows hints">
            {hints.map((hint) => (
              <li key={`${hint.topic ?? "level"}-${hint.set}`}>
                <p>{hint.why}</p>
                <p className="suggests">
                  <b>{hintSays(hint)}</b>
                  <span className="muted small">
                    {" "}
                    · in the terminal:{" "}
                    <code>
                      a6g agreement {team.name} {hint.flag}
                    </code>
                  </span>
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="levels">
        <h2 id="levels">What each level does with a question</h2>
        <p className="hint">
          Each level asks you about one kind of question fewer than the one before it. <b>asks</b>: you&apos;re asked, and the work it blocks waits.{" "}
          <b>decides</b>: the team decides, on the record, and flags the calls that matter for you to review.
        </p>
        <div className="reaches-box" role="region" aria-label="The levels compared (scrolls sideways on a small screen)" tabIndex={0}>
          <table className="figures reaches" aria-label="What reaches you at each level">
            <thead>
              <tr>
                <th scope="col">Kind of question</th>
                {LEVELS.map((level) => (
                  <th key={level} scope="col" data-now={level === agreement.level || undefined}>
                    {LEVEL_NAMES[level]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {kinds.map((kind) => (
                <tr key={kind}>
                  <th scope="row">{KIND_MEANS[kind]}</th>
                  {LEVELS.map((level) => (
                    <td key={level} data-route={REACH[level][kind] === "asks" ? "ask" : "decide"} data-now={level === agreement.level || undefined}>
                      {REACH[level][kind]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="hint">
          {council
            ? "A question about privacy, the rules or work only you approve goes to the team's council first: where every seat finds the choice moves nothing you guard, it's settled there and flagged, at every level but the first."
            : "This team has no council, so nothing can be told to be agreed: what a council would weigh is asked."}
        </p>
        {/* How a question is graded under each: the workings, folded. */}
        <details className="more graded">
          <summary>How a question is graded</summary>
          <p className="hint">
            Before any of that: down, what a wrong call would cost; across, how sure the team is of what you&apos;d choose. <b>flags</b>: the team decides,
            and puts the call in front of you to review.
          </p>
          <div className="matrices">
            {GRADED.map((level) => (
              <Matrix
                key={level}
                level={level}
                title={level === "hands-off" ? "When unclear, and the two past it" : LEVEL_NAMES[level]}
                inForce={level === gradedAs(agreement.level)}
              />
            ))}
          </div>
          <div className="grid graded-means">
            <dl className="facts small">
              {GRADES.map((stakes) => (
                <Fragment key={stakes}>
                  <dt>{COSTS[stakes]} stakes</dt>
                  <dd>{toYou(STAKES_MEAN[stakes])}</dd>
                </Fragment>
              ))}
            </dl>
            <dl className="facts small">
              {ACROSS.map((confidence) => (
                <Fragment key={confidence}>
                  <dt>{SURE[confidence]}</dt>
                  <dd>{toYou(CONFIDENCE_MEANS[confidence])}</dd>
                </Fragment>
              ))}
            </dl>
          </div>
        </details>
      </section>

      {reads ? (
        <section className="panel" aria-labelledby="change">
          <h2 id="change">Change the rest</h2>
          <p className="hint">Topics, messages, direction proposals and your standing instructions. The level is the slider at the top of this page.</p>
          {/* Kept across a change, which it then shows as it stands, so the change is said in a toast. */}
          <AgreementForm
            team={team.name}
            initial={{
              topics: Object.fromEntries(rows.filter((row) => !isReserved(row.topic)).map((row) => [row.topic, row.setting])),
              notes: agreement.notes,
              ...messagesFields(agreement.contact),
              direction: agreement.direction?.reviews ?? "default",
              directionEvery: String(agreement.direction?.every ?? 3),
            }}
            mode={team.mode}
            never={rows.filter((row) => row.locked === "never").map((row) => row.topic)}
            council={council}
          />
        </section>
      ) : null}

      {history.length ? (
        <section className="panel" aria-labelledby="versions">
          <h2 id="versions">
            Every version <span className="muted">{history.length}</span>
          </h2>
          <p className="hint">Each change is kept, with who made it. A decision names the version it was made under.</p>
          <ul className="plain rows">
            {history.map((version) => (
              <li key={version.control.id} id={version.control.id}>
                <div className="head">
                  <span className="id">{version.control.id}</span>
                  <span className="title">{version.changes.length ? version.changes.join("; ") : "set again, unchanged"}</span>
                  <Chip tone="">{version.agreement.level}</Chip>
                  {version.current ? <Chip tone="ok">in force</Chip> : null}
                </div>
                <p className="small muted">
                  {askedBy(version.control.by)} · <Ago at={version.control.at} />
                </p>
                {version.agreement.notes ? (
                  <details className="more">
                    <summary>Its standing instructions</summary>
                    <p className="text small">{version.agreement.notes}</p>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
