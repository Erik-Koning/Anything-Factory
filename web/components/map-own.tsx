"use client";
// A team's own checks and schedules, as part of the form that changes its map (map-form.tsx): each can be changed or taken
// away, and a new one made, from the steps and roles the team has already (lib/tasks/map-own.ts). What a step runs and what
// a role is told aren't written here, since they decide what runs on the team's Mac: the page says which files they are.
import { useState } from "react";
import {
  type Before,
  beforeWords,
  type CheckChange,
  everyWords,
  type MapOwn,
  type MayDo,
  OWN_LIMITS,
  type OwnAsk,
  ownId,
  type ScheduleChange,
  takesNote,
} from "../../lib/tasks/map-own.ts";
import { RISK_LEVELS } from "../../lib/tasks/map.ts";

// What's changed so far: of those there are, by name, and the new ones, in the order they were added.
export interface OwnDrafts {
  checks: Record<string, CheckChange | null>;
  schedules: Record<string, ScheduleChange | null>;
  newChecks: CheckChange[];
  newSchedules: ScheduleChange[];
}
export const NO_DRAFTS: OwnDrafts = { checks: {}, schedules: {}, newChecks: [], newSchedules: [] };
export const anyDrafts = (d: OwnDrafts): boolean =>
  Object.keys(d.checks).length + Object.keys(d.schedules).length + d.newChecks.length + d.newSchedules.length > 0;

// The ask they make: each new one under a name from its title.
export function askOf(drafts: OwnDrafts, own: MapOwn): OwnAsk {
  const named = <T extends { title?: string }>(changes: Record<string, T | null>, added: T[], has: object, or: string): Record<string, T | null> => {
    const all: Record<string, T | null> = { ...changes };
    for (const one of added) all[ownId(one.title ?? "", [...Object.keys(has), ...Object.keys(all)], or)] = one;
    return all;
  };
  const checks = named(drafts.checks, drafts.newChecks, own.checks, "check");
  const schedules = named(drafts.schedules, drafts.newSchedules, own.schedules, "schedule");
  return { ...(Object.keys(checks).length ? { checks } : {}), ...(Object.keys(schedules).length ? { schedules } : {}) };
}

export function OwnParts({
  own,
  drafts,
  asked,
  set,
  fixed,
}: {
  own: MapOwn;
  drafts: OwnDrafts;
  // What they come to, once it all holds up: a change back to what it was is none.
  asked: OwnAsk | null;
  set: (next: (before: OwnDrafts) => OwnDrafts) => void;
  // Nothing here can be changed just now: another starting point is saved on its own.
  fixed: boolean;
}) {
  return (
    <>
      <section className="panel stack" aria-labelledby="map-checks">
        <h2 id="map-checks">This team&apos;s own checks</h2>
        <p className="small muted">
          Something more that has to hold. Code asks for each, whatever is chosen above, and what it covers waits until it&apos;s given.
        </p>
        <ul className="plain rows map-rules">
          {Object.entries(own.checks).map(([id, now]) => {
            const change = drafts.checks[id];
            const c = { ...now, ...change };
            const says = change?.do ? (own.may[c.before].find((m) => m.do === change.do)?.says ?? c.does) : now.does;
            return (
              <Item
                key={id}
                id={`check-${id}`}
                kind="check"
                title={c.title}
                line={[
                  `${beforeWords(c.before)}: ${says}`,
                  c.path.length ? `only for files under ${c.path.join(" or ")}` : "",
                  c.risk.length ? `only for ${c.risk.join(" or ")} risk` : "",
                  now.also ? `only for ${now.also}` : "",
                ]}
                note={c.brief}
                state={change === null ? "gone" : (asked ? asked.checks?.[id] : change) ? "changed" : "as it is"}
                fixed={fixed}
                take={(gone) =>
                  set((d) => {
                    const { [id]: _was, ...rest } = d.checks;
                    return { ...d, checks: gone ? { ...rest, [id]: null } : rest };
                  })
                }
              >
                <CheckFields
                  id={`check-${id}`}
                  c={c}
                  now={{ do: now.do, says: now.does }}
                  own={own}
                  change={(next) => set((d) => ({ ...d, checks: { ...d.checks, [id]: { ...d.checks[id], ...next } } }))}
                />
              </Item>
            );
          })}
          {drafts.newChecks.map((c, i) => (
            <New key={i} kind="check" title={c.title} drop={() => set((d) => ({ ...d, newChecks: d.newChecks.filter((_, n) => n !== i) }))}>
              <CheckFields
                id={`new-check-${i}`}
                c={{ title: "", before: "merging", do: "", path: [], risk: [], brief: null, ...c }}
                now={null}
                own={own}
                change={(next) => set((d) => ({ ...d, newChecks: d.newChecks.map((was, n) => (n === i ? { ...was, ...next } : was)) }))}
              />
            </New>
          ))}
        </ul>
        {fixed ? null : (
          <div>
            <button
              type="button"
              className="s"
              onClick={() => set((d) => ({ ...d, newChecks: [...d.newChecks, { title: "", before: "merging", do: "ask operator" }] }))}
            >
              Add a check
            </button>
          </div>
        )}
      </section>
      <section className="panel stack" aria-labelledby="map-schedules">
        <h2 id="map-schedules">Set off by time</h2>
        <p className="small muted">Each starts within a minute of being saved, and again each time it comes round.</p>
        <ul className="plain rows map-rules">
          {Object.entries(own.schedules).map(([id, now]) => {
            const change = drafts.schedules[id];
            const s = { ...now, ...change };
            const says = change?.do ? (own.may.schedule.find((m) => m.do === change.do)?.says ?? s.does) : now.does;
            return (
              <Item
                key={id}
                id={`schedule-${id}`}
                kind="schedule"
                title={s.title}
                line={[`${everyWords(s.every)}: ${says}`]}
                note={s.brief}
                state={change === null ? "gone" : (asked ? asked.schedules?.[id] : change) ? "changed" : "as it is"}
                fixed={fixed}
                take={(gone) =>
                  set((d) => {
                    const { [id]: _was, ...rest } = d.schedules;
                    return { ...d, schedules: gone ? { ...rest, [id]: null } : rest };
                  })
                }
              >
                <ScheduleFields
                  id={`schedule-${id}`}
                  s={s}
                  now={{ do: now.do, says: now.does }}
                  own={own}
                  change={(next) => set((d) => ({ ...d, schedules: { ...d.schedules, [id]: { ...d.schedules[id], ...next } } }))}
                />
              </Item>
            );
          })}
          {drafts.newSchedules.map((s, i) => (
            <New key={i} kind="schedule" title={s.title} drop={() => set((d) => ({ ...d, newSchedules: d.newSchedules.filter((_, n) => n !== i) }))}>
              <ScheduleFields
                id={`new-schedule-${i}`}
                s={{ title: "", every: "week", do: "", brief: null, ...s }}
                now={null}
                own={own}
                change={(next) => set((d) => ({ ...d, newSchedules: d.newSchedules.map((was, n) => (n === i ? { ...was, ...next } : was)) }))}
              />
            </New>
          ))}
        </ul>
        {fixed ? null : (
          <div>
            <button
              type="button"
              className="s"
              onClick={() => set((d) => ({ ...d, newSchedules: [...d.newSchedules, { title: "", every: "week", do: "notify" }] }))}
            >
              Add a schedule
            </button>
          </div>
        )}
        <p className="small muted">
          What a step runs and what a role is told aren&apos;t written here, because they decide what runs on the team&apos;s Mac. They&apos;re files in
          the team&apos;s repository: a step&apos;s command is in <code>.a6g/handoffs.json</code>, under <code>steps</code>, and a role&apos;s instructions
          are in <code>.a6g/roles/</code>. Once one is there, it can be chosen here.
        </p>
      </section>
    </>
  );
}

function Item({
  id,
  kind,
  title,
  line,
  note,
  state,
  fixed,
  take,
  children,
}: {
  id: string;
  kind: string;
  title: string;
  line: string[];
  note: string | null;
  state: "gone" | "changed" | "as it is";
  fixed: boolean;
  take: (gone: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <li id={id}>
      <div className="head">
        <b>{title}</b>
        {state === "gone" ? <span className="chip warn">taken away once saved</span> : null}
        {state === "changed" ? <span className="chip caution">not saved yet</span> : null}
      </div>
      <p className="small muted">
        {line
          .filter(Boolean)
          .join(", ")
          .replace(/^./, (c) => c.toUpperCase())}
        .
      </p>
      {note ? <p className="small muted">{note}</p> : null}
      {fixed ? null : state === "gone" ? (
        <button type="button" className="quiet s" onClick={() => take(false)} aria-label={`Keep ${title}`}>
          Keep it
        </button>
      ) : (
        <details>
          <summary>Change</summary>
          <div className="stack">
            {children}
            <div>
              <button type="button" className="quiet danger s" onClick={() => take(true)} aria-label={`Take away ${title}`}>
                Take this {kind} away
              </button>
            </div>
          </div>
        </details>
      )}
    </li>
  );
}
function New({ kind, title, drop, children }: { kind: string; title: string | undefined; drop: () => void; children: React.ReactNode }) {
  return (
    <li>
      <div className="stack" role="group" aria-label={title?.trim() || `A new ${kind}`}>
        <div className="head">
          <b>{title?.trim() || `A new ${kind}`}</b>
          <span className="chip caution">not saved yet</span>
        </div>
        {children}
        <div>
          <button type="button" className="quiet s" onClick={drop}>
            Leave this {kind} out
          </button>
        </div>
      </div>
    </li>
  );
}

const Title = ({ id, title, change }: { id: string; title: string; change: (next: { title: string }) => void }) => (
  <div className="field">
    <label htmlFor={`${id}-title`}>Name</label>
    <input id={`${id}-title`} value={title} maxLength={OWN_LIMITS.title} autoComplete="off" onChange={(event) => change({ title: event.target.value })} />
  </div>
);
// `now`: what it does as the map has it, which stays to be chosen though it isn't one that can be offered.
function Does({
  id,
  label,
  value,
  now,
  may,
  change,
}: {
  id: string;
  label: string;
  value: string;
  now: MayDo | null;
  may: MayDo[];
  change: (next: { do: string }) => void;
}) {
  const other = now && !may.some((m) => m.do === now.do) ? now : null;
  return (
    <div className="field">
      <label htmlFor={`${id}-do`}>{label}</label>
      <select id={`${id}-do`} value={value} onChange={(event) => change({ do: event.target.value })}>
        {other ? <option value={other.do}>{other.says}</option> : null}
        {may.map((m) => (
          <option key={m.do} value={m.do}>
            {m.says}
          </option>
        ))}
      </select>
    </div>
  );
}
function Note({ id, does, brief, change }: { id: string; does: string; brief: string | null; change: (next: { brief: string | null }) => void }) {
  if (!takesNote(does)) return null;
  return (
    <div className="field">
      <label htmlFor={`${id}-brief`}>
        <span>
          What it says <span className="optional">what to look at, if that isn&apos;t plain from its name</span>
        </span>
      </label>
      <textarea
        id={`${id}-brief`}
        rows={2}
        maxLength={OWN_LIMITS.brief}
        value={brief ?? ""}
        onChange={(event) => change({ brief: event.target.value || null })}
      />
    </div>
  );
}

function CheckFields({
  id,
  c,
  now,
  own,
  change,
}: {
  id: string;
  c: Required<Omit<CheckChange, "add">>;
  now: MayDo | null;
  own: MapOwn;
  change: (next: CheckChange) => void;
}) {
  // As it's typed: a list only once it's read.
  const [path, setPath] = useState(c.path.join(", "));
  return (
    <>
      <Title id={id} title={c.title} change={change} />
      <div className="field">
        <label htmlFor={`${id}-before`}>It holds</label>
        <select
          id={`${id}-before`}
          value={c.before}
          onChange={(event) => {
            const before = event.target.value as Before;
            // What can't give this one, or isn't known by then, is chosen again.
            change({
              before,
              ...(own.may[before].some((m) => m.do === c.do) ? {} : { do: "ask operator" }),
              ...(before === "approved" && c.risk.length ? { risk: [] } : {}),
            });
          }}
        >
          <option value="merging">{beforeWords("merging")}</option>
          <option value="approved">{beforeWords("approved")}</option>
        </select>
      </div>
      <Does id={id} label="Who or what gives it" value={c.do} now={now} may={own.may[c.before]} change={change} />
      <div className="field">
        <label htmlFor={`${id}-path`}>
          <span>
            Only for files under <span className="optional">folders or files, with commas between; empty for all work</span>
          </span>
        </label>
        <input
          id={`${id}-path`}
          value={path}
          autoComplete="off"
          onChange={(event) => {
            setPath(event.target.value);
            change({
              path: event.target.value
                .split(",")
                .map((p) => p.trim())
                .filter(Boolean),
            });
          }}
        />
      </div>
      {c.before === "merging" ? (
        <fieldset className="choices">
          <legend>Only when the reviewer said the risk is (none ticked: whatever it is)</legend>
          {RISK_LEVELS.map((risk) => (
            <label key={risk} className="check choice">
              <input
                type="checkbox"
                checked={c.risk.includes(risk)}
                onChange={(event) => change({ risk: RISK_LEVELS.filter((r) => (r === risk ? event.target.checked : c.risk.includes(r))) })}
              />
              <span>{risk}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <Note id={id} does={c.do} brief={c.brief} change={change} />
    </>
  );
}

const UNITS = { m: "minutes", h: "hours", day: "day", week: "week", cycle: "cycle", merges: "merges" } as const;
type Unit = keyof typeof UNITS;
const partsOf = (every: string): { n: string; unit: Unit } => {
  const [, n = "", unit = ""] = /^(\d*)\s*(m|h|merges)$/.exec(every) ?? [];
  return unit ? { n, unit: unit as Unit } : { n: "", unit: (every in UNITS ? every : "week") as Unit };
};
const everyOf = (n: string, unit: Unit): string => (unit === "m" || unit === "h" ? `${n}${unit}` : unit === "merges" ? `${n} merges` : unit);
const FIRST: Partial<Record<Unit, string>> = { m: "30", h: "6", merges: "10" };

function ScheduleFields({
  id,
  s,
  now,
  own,
  change,
}: {
  id: string;
  s: Required<Omit<ScheduleChange, "add">>;
  now: MayDo | null;
  own: MapOwn;
  change: (next: ScheduleChange) => void;
}) {
  const { n, unit } = partsOf(s.every);
  const counted = FIRST[unit] !== undefined;
  return (
    <>
      <Title id={id} title={s.title} change={change} />
      <div className="inline">
        <div className="field">
          <label htmlFor={`${id}-unit`}>Every</label>
          <select
            id={`${id}-unit`}
            value={unit}
            onChange={(event) => {
              const next = event.target.value as Unit;
              change({ every: everyOf(FIRST[next] ?? "", next) });
            }}
          >
            {(Object.keys(UNITS) as Unit[]).map((u) => (
              <option key={u} value={u}>
                {FIRST[u] ? `so many ${UNITS[u]}` : UNITS[u]}
              </option>
            ))}
          </select>
        </div>
        {counted ? (
          <div className="field">
            <label htmlFor={`${id}-n`}>How many {UNITS[unit]}</label>
            <input
              id={`${id}-n`}
              type="number"
              min={unit === "m" ? 15 : 1}
              max={unit === "merges" ? 999 : 9999}
              step={1}
              value={n}
              onChange={(event) => change({ every: everyOf(event.target.value, unit) })}
            />
          </div>
        ) : null}
      </div>
      <Does id={id} label="What it does" value={s.do} now={now} may={own.may.schedule} change={change} />
      <Note id={id} does={s.do} brief={s.brief} change={change} />
    </>
  );
}
