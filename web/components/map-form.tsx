"use client";
// A team's map of hand-offs, and the form that changes it: by stage, what happens, who does it, and what the planner
// takes instead of code; then the team's own checks and schedules (map-own.tsx). A rule opens to be changed; what's changed so far is listed at the foot, where it's tried on
// the team's own history (nothing changes, no code) or saved (with a code). The form sends only what was changed, held
// to the map as it is now (lib/tasks/map.ts mapAskOf), which the server and then the team's Mac ask again.
import { useState } from "react";
import { mapAction } from "../app/t/[team]/actions.ts";
import {
  MAP_MODES,
  MAP_STAGES,
  type MapMode,
  type MapRule,
  type MapView,
  type MapWho,
  mapAskOf,
  mapAskWords,
  RISK_LEVELS,
  type RuleAsk,
  TELL_MOST,
} from "../../lib/tasks/map.ts";
import { ActionForm } from "./action-form.tsx";
import { anyDrafts, askOf, NO_DRAFTS, type OwnDrafts, OwnParts } from "./map-own.tsx";
import { MODE_MEANS, MODE_NAMES } from "./map-words.ts";
import { SubmitButton } from "./submit-button.tsx";

const who = (by: string): string => by.toLowerCase();
const WHO_WORDS: Record<MapWho, string> = { code: "Code", planner: "The planner" };

// `closed`: why nothing can be changed just now, where nothing can.
export function MapForm({ team, view, closed }: { team: string; view: MapView; closed: string | null }) {
  const [pack, setPack] = useState(view.pack);
  const [mode, setMode] = useState<MapMode>(view.mode);
  const [rules, setRules] = useState<Record<string, RuleAsk>>({});
  const [drafts, setDrafts] = useState<OwnDrafts>(NO_DRAFTS);
  const ask = { base: view.hash, pack, mode, rules, ...(view.own ? askOf(drafts, view.own) : {}) };
  const held = mapAskOf(ask, view);
  const changes = typeof held === "string" ? [] : mapAskWords(held, view);
  const other = pack !== view.pack;
  const change = (id: string, next: RuleAsk): void => setRules((all) => ({ ...all, [id]: { ...all[id], ...next } }));
  const start = view.packs.find((p) => p.name === pack);
  return (
    <ActionForm action={mapAction} className="stack" keepValues>
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="ask" value={JSON.stringify(ask)} />
      <section className="panel stack" aria-labelledby="map-how">
        <h2 id="map-how">How much code does</h2>
        <fieldset className="choices">
          <legend>The map is</legend>
          {MAP_MODES.map((m) => (
            <label key={m} className="check choice">
              <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} />
              <span>
                <b>{MODE_NAMES[m]}</b> <span className="hint">{MODE_MEANS[m]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor="map-pack">It starts from</label>
          <select
            id="map-pack"
            name="pack"
            value={pack}
            onChange={(event) => {
              setPack(event.target.value);
              setRules({});
              setDrafts(NO_DRAFTS);
            }}
            aria-describedby="map-pack-hint"
          >
            {view.packs.map((p) => (
              <option key={p.name} value={p.name}>
                {p.title}
              </option>
            ))}
          </select>
          <p id="map-pack-hint" className="hint">
            {start?.for}
            {other ? " What this team changed itself stays as it is. To change a single hand-off too, save this first." : ""}
          </p>
        </div>
      </section>
      {MAP_STAGES.map((stage) => {
        const here = view.rules.filter((r) => r.from === stage);
        if (!here.length) return null;
        const id = `stage-${stage.toLowerCase().replaceAll(" ", "-")}`;
        return (
          <section key={stage} className="panel" aria-labelledby={id}>
            <h2 id={id}>{stage}</h2>
            <ul className="plain rows map-rules">
              {here.map((rule) => (
                <Rule
                  key={rule.id}
                  rule={rule}
                  asked={rules[rule.id] ?? {}}
                  changed={typeof held !== "string" && held.rules?.[rule.id] !== undefined}
                  fixed={other || !rule.may.length}
                  change={(next) => change(rule.id, next)}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {view.own ? <OwnParts own={view.own} drafts={drafts} asked={typeof held === "string" ? null : held} set={setDrafts} fixed={other} /> : null}
      <section className={changes.length ? "panel stack map-save" : "panel stack"} aria-labelledby="map-save">
        <h2 id="map-save">What changes</h2>
        {changes.length ? (
          <ul className="small" aria-live="polite">
            {changes.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : (
          <p className="small muted" aria-live="polite">
            {typeof held === "string" && anyDrafts(drafts) ? `Not yet: ${held}.` : "Nothing yet: choose something above."}
          </p>
        )}
        {closed ? <p className="small muted">{closed}</p> : null}
        {changes.length && !closed ? (
          <div className="field">
            <label htmlFor="map-code">
              <span>
                Code from your authenticator <span className="optional">6 digits, to save</span>
              </span>
            </label>
            <div className="code-row">
              <input
                id="map-code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                required
                className="code six"
              />
              <SubmitButton className="primary">Save the map</SubmitButton>
              <SubmitButton className="quiet" name="only" value="try" noCheck>
                Try it on the team&apos;s history first
              </SubmitButton>
            </div>
          </div>
        ) : null}
      </section>
    </ActionForm>
  );
}

function Rule({
  rule,
  asked,
  changed,
  fixed,
  change,
}: {
  rule: MapRule;
  asked: RuleAsk;
  changed: boolean;
  fixed: boolean;
  change: (next: RuleAsk) => void;
}) {
  const by = asked.by ?? who(rule.by);
  const risks = asked.risks ?? rule.risks;
  const tell = asked.tellAfter === undefined ? rule.tellAfter : asked.tellAfter;
  const id = `rule-${rule.id}`;
  const instead = [risks?.length ? `${risks.join(" or ")} risk` : null, rule.except].filter(Boolean).join(", or ");
  return (
    <li id={id} data-by={by}>
      <div className="head">
        <b>{rule.title}</b>
        <span className="chip who">{by === "code" || by === "planner" ? WHO_WORDS[by] : rule.by}</span>
        {changed ? <span className="chip caution">not saved yet</span> : rule.changed ? <span className="chip">this team&apos;s own</span> : null}
      </div>
      <p className="small muted">
        When {rule.on}: {rule.does}
        {rule.to === rule.from ? "" : `. It goes to ${rule.to.toLowerCase()}`}.{rule.only ? ` Only for ${rule.only}.` : ""}
        {by === "code" && instead ? ` The planner takes it for ${instead}.` : ""}
        {by === "code" && tell !== null ? ` The planner hears of one still waiting after ${tell} min.` : ""}
      </p>
      {rule.note ? <p className="small muted">{rule.note}</p> : null}
      {fixed ? null : (
        <details>
          <summary>Change</summary>
          <div className="stack">
            <div className="field">
              <label htmlFor={`${id}-by`}>Who does it</label>
              <select id={`${id}-by`} value={by} onChange={(event) => change({ by: event.target.value as MapWho })}>
                {rule.may.map((w) => (
                  <option key={w} value={w}>
                    {WHO_WORDS[w]}
                  </option>
                ))}
              </select>
            </div>
            {by === "code" && risks ? (
              <fieldset className="choices">
                <legend>The planner takes it instead when the reviewer said the risk is</legend>
                {RISK_LEVELS.map((risk) => (
                  <label key={risk} className="check choice">
                    <input
                      type="checkbox"
                      checked={risks.includes(risk)}
                      onChange={(event) => change({ risks: RISK_LEVELS.filter((r) => (r === risk ? event.target.checked : risks.includes(r))) })}
                    />
                    <span>{risk}</span>
                  </label>
                ))}
              </fieldset>
            ) : null}
            {by === "code" ? (
              <div className="field">
                <label htmlFor={`${id}-tell`}>
                  <span>
                    Tell the planner when it has waited <span className="optional">minutes; empty for never</span>
                  </span>
                </label>
                <input
                  id={`${id}-tell`}
                  type="number"
                  min={1}
                  max={TELL_MOST}
                  step={1}
                  value={tell ?? ""}
                  onChange={(event) => change({ tellAfter: event.target.value === "" ? null : Number(event.target.value) })}
                />
              </div>
            ) : null}
          </div>
        </details>
      )}
    </li>
  );
}
