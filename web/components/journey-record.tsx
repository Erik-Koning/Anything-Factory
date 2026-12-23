import type { JourneyView } from "../server/journey-view.ts";
import { Ago, Chip } from "./ui.tsx";
import { Sideways } from "./sideways.tsx";

// A journey's record on its task's page: who is in it, every state it can be in and what each person meets there, then
// the members who read it and the panel that uses it once it's built.
export function JourneyRecord({ view }: { view: JourneyView }) {
  return (
    <section className="panel" aria-labelledby="record">
      <h2 id="record">The whole journey</h2>
      <p>{view.stands}</p>
      {view.goal ? (
        <p className="small">
          <b>What it&apos;s for:</b> {view.goal}
        </p>
      ) : null}
      {view.states.length ? (
        <Sideways className="journey-record" role="region" aria-label="What each person meets in each state" tabIndex={0}>
          <table className="figures">
            <thead>
              <tr>
                <th scope="col">State</th>
                {view.people.map((p) => (
                  <th key={p.id} scope="col">
                    {p.id}
                    <span className="who small muted">{p.who}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.states.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    {s.what} <Chip tone={s.kind === "stop" || s.kind === "failure" ? "caution" : ""}>{s.kind}</Chip>
                    {s.noTest ? <span className="who small muted">no test: {s.noTest}</span> : null}
                  </th>
                  {s.cells.map((c) => (
                    <td key={c.who}>
                      {c.none === null && !c.said.length ? (
                        <p className="small">
                          <Chip tone="caution">nothing said yet</Chip>
                        </p>
                      ) : c.none === null ? (
                        c.said.map((part) => (
                          <p key={part.label} className="small">
                            <b>{part.label}</b> {part.text}
                          </p>
                        ))
                      ) : (
                        <p className="small muted">not involved: {c.none}</p>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Sideways>
      ) : null}
      {view.missing.length ? (
        <>
          <h3>Missing from it</h3>
          <ul className="small">
            {view.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </>
      ) : null}
      {view.panel.length ? (
        <>
          <h3>Its panel</h3>
          <ul className="plain rows small">
            {view.panel.map((s) => (
              <li key={s.seat}>
                <p>
                  <b>{s.seat}</b> <Chip tone={s.state === "issues" ? "warn" : s.state === "passed" ? "ok" : ""}>{s.words}</Chip>{" "}
                  <span className="muted">{s.asks}</span>
                </p>
                {s.state === "issues" || s.state === "again" ? <p>{s.why}</p> : null}
                {s.did ? (
                  <p className="muted">
                    {s.did}
                    {s.at ? (
                      <>
                        {" · "}
                        <Ago at={s.at} />
                      </>
                    ) : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {view.readers.length || view.gaps.length ? (
        <details>
          <summary>Read before it was built</summary>
          <p className="small">{view.readers.map((r) => `${r.role}: ${r.read ? "read it" : "hasn't yet"}`).join(" · ")}</p>
          <ul className="small">
            {view.gaps.map((g) => (
              <li key={g.id}>
                {g.role}: {g.text}{" "}
                <span className="muted">
                  ({g.state === "open" ? "to settle" : g.state === "taken" ? "added" : `left out${g.why ? `: ${g.why}` : ""}`})
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {view.varies.length ? (
        <details>
          <summary>What differs from one time to the next</summary>
          <ul className="small">
            {view.varies.map((v) => (
              <li key={v.what}>
                {v.what}: <span className="muted">{v.values.join(", ")}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {view.measure ? (
        <p className="small">
          <b>How anyone will know it works:</b> {view.measure}
        </p>
      ) : null}
      {view.leaves.length ? (
        <p className="small">
          <b>Left out on purpose:</b> {view.leaves.join("; ")}
        </p>
      ) : null}
    </section>
  );
}
