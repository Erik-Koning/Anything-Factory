// The task graph as SVG, from the factory's own layout (lib/tasks/graph.ts): a band per journey (and one for tasks in
// none), a box per task in columns by how many tasks come first, a line per dependency, fitted to the width it has.
// Each box is coloured as the key says (components/graph-key.tsx), gives its title on up to two lines, says where the
// task stands and who it came from (the operator's own work tagged), and opens the task. What the team decided in the
// operator's place is drawn with it: a rounded box with what was decided and the day, after the work it comes after
// and before the task it was decided on and the work that followed; the line between those runs through it. Ideas not
// approved yet that nothing waits on go in a row of their own under their band's steps, so they don't widen it. On a
// phone it's a list in order (graph-steps.tsx).
import type { ReactNode } from "react";
import { atWorkNow, type Decided, decidedBy, layout, originOf, underWay } from "../../lib/tasks/graph.ts";
import { journeyDue, type Task } from "../../lib/tasks/model.ts";
import { drawnIn, GraphKey } from "./graph-key.tsx";
import { GraphSteps, keyClass, NeedsYouIn, standing } from "./graph-steps.tsx";
import { LocalDay } from "./local-moment.tsx";
import { PixelLoader } from "./pixel-loader.tsx";
import { clip } from "./ui.tsx";

// Wide enough for a title of about 30 characters a line, two lines, and a line such as "being built · from you".
const BOX_W = 264;
const BOX_H = 66;
const COL_W = BOX_W + 40;
const ROW_H = BOX_H + 14;
const PAD = 14;
const BAND_TOP = 36;
const BAND_GAP = 14;
const LINE = 34;
// The row of ideas under a band's steps: a word, then small boxes, a title and who it came from.
const IDEAS_TOP = 26;
const IDEA_H = 58;
// A decision's lane, above the band's steps: the question, what was decided on two lines, and the day.
const DECISION_H = 148;
// Under the lane, a strip the decisions' lines run along before turning down to their tasks.
const LANE_H = DECISION_H + 28;

// A line through the corners given, turning each one on a small curve.
function route(points: [number, number][]): string {
  const [first, ...rest] = points;
  let d = `M${first![0]} ${first![1]}`;
  for (let i = 0; i < rest.length; i++) {
    const [x, y] = rest[i]!;
    const next = rest[i + 1];
    if (!next) {
      d += ` L${x} ${y}`;
      break;
    }
    const [px, py] = i === 0 ? first! : rest[i - 1]!;
    const r = Math.min(8, Math.abs(x - px) / 2 || 8, Math.abs(y - py) / 2 || 8, Math.abs(next[0] - x) / 2 || 8, Math.abs(next[1] - y) / 2 || 8);
    const inX = x - Math.sign(x - px) * r;
    const inY = y - Math.sign(y - py) * r;
    const outX = x + Math.sign(next[0] - x) * r;
    const outY = y + Math.sign(next[1] - y) * r;
    d += ` L${inX} ${inY} Q${x} ${y} ${outX} ${outY}`;
  }
  return d;
}

// A title on two lines at most, broken between words; the second cut short if it must be.
function twoLines(text: string, first: number): [string, string] {
  if (text.length <= first) return [text, ""];
  const cut = text.lastIndexOf(" ", first);
  const at = cut > first * 0.5 ? cut : first;
  return [text.slice(0, at), clip(text.slice(at).trim(), LINE)];
}

// Text on up to `most` lines of about `width` characters, broken between words; the last cut short if it must be.
function wrap(text: string, width: number, most: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest && out.length < most - 1 && rest.length > width) {
    const cut = rest.lastIndexOf(" ", width);
    const at = cut > width * 0.5 ? cut : width;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(clip(rest, width));
  return out;
}

export function TaskGraph({
  tasks,
  decisions = [],
  origin,
  you,
  taskHref,
  decisionHref,
  working,
}: {
  tasks: Task[];
  decisions?: Decided[];
  origin: (task: Task) => string;
  you: boolean;
  taskHref?: (task: Task) => string;
  decisionHref?: (decision: Decided) => string;
  // The tasks someone is on now (server/activity.ts workingNow); else those built under a live lease.
  working?: ReadonlySet<string>;
}) {
  const { bands, placed, decided } = layout(tasks, { decisions });
  const onNow = (t: Task): boolean => (working ? working.has(t.id) : atWorkNow(t));
  if (!placed.length && !bands.some((b) => b.journey)) return <p className="empty">No tasks yet: the planner adds work as it plans.</p>;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const where = new Map<string, { x: number; y: number }>();
  // Each band's strip under its decisions' lane.
  const stripOf = new Map<string, number>();
  // The steps' own columns and rows below the decisions' lanes, the ideas left out.
  const steps = (band: string) => placed.filter((p) => p.band === band && !p.loose);
  const lanesOf = new Map(bands.map((b) => [b.id, b.lanes]));
  // A band with a decision over its first column moves over by half a column, for the decision to hang before it.
  // A decision hangs straight over its column: no band needs room made at its left.
  const shift = (_band: string) => 0;
  const colsOf = (band: string) => Math.max(1, ...steps(band).map((p) => p.col + 1), ...decided.filter((p) => p.band === band).map((p) => p.col + 1));
  // Room at the right for a decision's lines to what it led to, which leave by its side.
  const width =
    Math.max(...bands.map((b) => PAD * 2 + shift(b.id) + colsOf(b.id) * COL_W - (COL_W - BOX_W))) + (decided.some((p) => p.led.length) ? 40 : 0);
  const perRow = Math.max(1, Math.floor((width - PAD * 2 + 40) / COL_W));
  const drawnBands: { id: string; y: number; h: number; label: string; sum: string; ideas: number | null }[] = [];
  const ideasOf = new Map<string, Task[]>();
  let y = 0;
  for (const band of bands) {
    const ideas = placed.filter((p) => p.band === band.id && p.loose).map((p) => p.task);
    ideasOf.set(band.id, ideas);
    const lanes = lanesOf.get(band.id) ?? 0;
    const rows = Math.max(0, ...steps(band.id).map((p) => p.row + 1 - lanes));
    const top = BAND_TOP + lanes * LANE_H;
    stripOf.set(band.id, y + top - 14);
    const grid = rows ? rows * ROW_H - (ROW_H - BOX_H) : 0;
    const ideasAt = top + grid + (rows ? 12 : 0);
    const ideaRows = Math.ceil(ideas.length / perRow);
    const h = (ideas.length ? ideasAt + IDEAS_TOP + ideaRows * (IDEA_H + 8) - 8 : top + Math.max(grid, lanes ? 0 : BOX_H)) + PAD;
    const inBand = placed.filter((p) => p.band === band.id);
    const j = band.journey;
    const sum = [
      j ? (journeyDue(j, tasks) ? "due its verification" : j.status) : null,
      inBand.length ? `${inBand.filter((p) => p.task.status === "done").length} of ${inBand.length} done` : "no tasks yet",
      j ? origin(j) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    drawnBands.push({ id: band.id, y, h, label: band.label, sum, ideas: ideas.length ? y + ideasAt : null });
    const x0 = PAD + shift(band.id);
    for (const p of inBand.filter((p) => !p.loose)) where.set(p.task.id, { x: x0 + p.col * COL_W, y: y + top + (p.row - lanes) * ROW_H });
    ideas.forEach((t, i) => where.set(t.id, { x: PAD + (i % perRow) * COL_W, y: y + ideasAt + IDEAS_TOP + Math.floor(i / perRow) * (IDEA_H + 8) }));
    // A decision, by its own id (d7: no task has one like it), in its lane, hung before its task's column.
    for (const p of decided.filter((p) => p.band === band.id)) where.set(p.decision.id, { x: x0 + p.col * COL_W, y: y + BAND_TOP + p.row * LANE_H });
    y += h + BAND_GAP;
  }
  const height = Math.max(1, y - BAND_GAP);
  const line = (source: string, target: string, className: string) => {
    const from = where.get(source);
    const to = where.get(target);
    if (!from || !to) return [];
    const [x1, y1, x2, y2] = [
      from.x + BOX_W,
      from.y + BOX_H / 2,
      to.x,
      to.y + (byId.get(target) && placed.find((p) => p.task.id === target)?.loose ? IDEA_H / 2 : BOX_H / 2),
    ];
    return [{ key: `${source}-${target}`, className, d: `M${x1} ${y1} C${x1 + 24} ${y1}, ${x2 - 24} ${y2}, ${x2} ${y2}` }];
  };
  // Down from a decision to the strip under its lane, along it to the gutter before the task, down that and into the
  // task's left side, high up: it crosses no box. Every line in a band has a path of its own, start to end: its own
  // point along the decision's foot, its own height in the strip, its own place in the gutter. One with another
  // decision under it leaves by its side and passes it.
  const paths = (band: string) =>
    decided
      .filter((q) => q.band === band)
      .sort((a, b) => a.col - b.col || a.row - b.row)
      .flatMap((q) => [...q.on, ...q.led].filter((id) => where.has(id)).map((id) => `${q.decision.id}>${id}`));
  const down = (p: (typeof decided)[number], target: string, className: string, i: number, of: number) => {
    const from = where.get(p.decision.id);
    const to = where.get(target);
    const base = stripOf.get(p.band);
    if (!from || !to || base === undefined) return [];
    // Straight under it, the first box in that column: a short drop, middle to middle.
    const col = placed.find((q) => q.task.id === target);
    const under = col && col.col === p.col && !col.loose && !placed.some((q) => q.band === p.band && !q.loose && q.col === col.col && q.row < col.row);
    if (under) {
      const x = from.x + BOX_W / 2;
      return [{ key: `${p.decision.id}-${target}`, className, d: `M${x} ${from.y + DECISION_H} L${x} ${to.y}` }];
    }
    const k = paths(p.band).indexOf(`${p.decision.id}>${target}`);
    const strip = base - 12 + k * 7;
    const over = decided.some((q) => q.band === p.band && q.col === p.col && q.row > p.row);
    // What it led to, out of its right side.
    const led = !className.includes("decided-on");
    // Into the top of the task, clear of the work's own arrows into its side, over the gap above it.
    const into = to.x + 18 + (k % 4) * 14;
    const hook = to.y - 5 - (k % 2) * 4;
    const gutter = to.x - 10 - k * 8;
    // Out of the left of its foot, clear of what's written at its right.
    const foot = from.x + BOX_W * (0.12 + i * 0.14);
    const start: [number, number][] =
      over || led
        ? [
            [from.x + BOX_W, from.y + DECISION_H / 2],
            [from.x + BOX_W + 10 + i * 8, from.y + DECISION_H / 2],
            [from.x + BOX_W + 10 + i * 8, strip],
          ]
        : [
            [foot, from.y + DECISION_H],
            [foot, strip],
          ];
    return [
      {
        key: `${p.decision.id}-${target}`,
        className,
        d: route([...start, [gutter, strip], [gutter, hook], [into, hook], [into, to.y]]),
      },
    ];
  };
  const lines = [
    ...placed.flatMap(({ task }) => task.after.flatMap((dep) => line(dep, task.id, "dep"))),
    // Dashed to the tasks it was about, solid to the work that followed from it: every one it names.
    ...decided.flatMap((p) => {
      const mine = [...p.on.map((id) => [id, "dep from-decision decided-on"] as const), ...p.led.map((id) => [id, "dep from-decision"] as const)];
      return mine.flatMap(([id, className], i) => down(p, id, className, i, mine.length));
    }),
  ];
  const linked = (href: string | undefined, label: string, body: ReactNode) =>
    href ? (
      <a href={href} aria-label={label}>
        {body}
      </a>
    ) : (
      body
    );
  const tag = you ? "You" : "Operator";
  return (
    <>
      <div className="graph-drawing">
        {/* Said once, folded to a line: the page above it already calls the operator to what waits. */}
        <NeedsYouIn tasks={tasks} decisions={decisions} you={you} taskHref={taskHref} decisionHref={decisionHref} fold />
        <div className="graph">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox={`0 0 ${width} ${height}`}
            style={{ maxWidth: width }}
            role="img"
            aria-label="The task graph: the list below says the same in order"
          >
            <defs>
              <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path className="arrowhead" d="M0 0 L8 4 L0 8 z" />
              </marker>
              <marker id="arrow-decision" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                <path className="arrowhead from-decision" d="M0 0 L8 4 L0 8 z" />
              </marker>
            </defs>
            {drawnBands.map((b) => (
              <g key={b.id}>
                <rect className="band" x="0.5" y={b.y + 0.5} width={width - 1} height={b.h - 1} rx="8" />
                <text className="band-label" x={PAD} y={b.y + 23}>
                  {clip(b.label, 60)}
                  <tspan className="band-sum"> {b.sum}</tspan>
                </text>
                {b.ideas !== null ? (
                  <text className="ideas-label" x={PAD} y={b.ideas + 16}>
                    Not approved yet, and nothing waits on {ideasOf.get(b.id)!.length === 1 ? "it" : "them"}
                  </text>
                ) : null}
              </g>
            ))}
            {lines.map((l) => (
              <path
                key={l.key}
                className={l.className}
                d={l.d}
                markerEnd={l.className.includes("from-decision") ? "url(#arrow-decision)" : "url(#arrow)"}
              />
            ))}
            {decided.map((p) => {
              const d = p.decision;
              const at = where.get(d.id) ?? { x: 0, y: 0 };
              const [asked, asked2] = twoLines(d.question, LINE);
              // The answer whole, on up to three lines: it's what the operator reviews.
              const [said = "", more = "", more3 = "", more4 = ""] = wrap(`→ ${d.decision}`, LINE, 4);
              const review = d.review?.verdict ?? (d.route === "tell" ? "to review" : null);
              const y = (n: number) => at.y + 19 + n * 16;
              const lines2 = [asked2 ? 1 : 0, (more ? 1 : 0) + (more3 ? 1 : 0) + (more4 ? 1 : 0)];
              return (
                <g key={d.id} className={`node decision${d.review?.verdict === "overturned" ? " overturned" : ""}`}>
                  {linked(
                    decisionHref?.(d),
                    `Team decision ${d.id}: ${d.question}`,
                    <>
                      <title>{`${d.id} ${d.question} → ${d.decision} (team decision by ${decidedBy(d)})`}</title>
                      <rect x={at.x} y={at.y} width={BOX_W} height={DECISION_H} rx="16" />
                      <text x={at.x + 16} y={y(0)}>
                        {asked}
                      </text>
                      {asked2 ? (
                        <text x={at.x + 16} y={y(1)}>
                          {asked2}
                        </text>
                      ) : null}
                      <text className="said" x={at.x + 16} y={y(1 + lines2[0]!) + 2}>
                        {said}
                      </text>
                      {more ? (
                        <text className="said" x={at.x + 26} y={y(2 + lines2[0]!) + 2}>
                          {more}
                        </text>
                      ) : null}
                      {more3 ? (
                        <text className="said" x={at.x + 26} y={y(3 + lines2[0]!) + 2}>
                          {more3}
                        </text>
                      ) : null}
                      {more4 ? (
                        <text className="said" x={at.x + 26} y={y(4 + lines2[0]!) + 2}>
                          {more4}
                        </text>
                      ) : null}
                      <text className="sub" x={at.x + 16} y={y(3 + lines2[0]! + lines2[1]!) + 5}>
                        {clip(
                          [
                            p.on.length ? `about ${p.on.map((t) => `#${t}`).join(", ")}` : null,
                            p.led.length ? `led to ${p.led.map((t) => `#${t}`).join(", ")}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · "),
                          LINE + 6
                        )}
                      </text>
                      <text className="sub" x={at.x + 16} y={y(2 + lines2[0]! + lines2[1]!) + 5}>
                        <LocalDay at={d.at} svg /> · {clip(decidedBy(d), 18)}
                        {review ? <tspan className={review === "to review" ? "review" : undefined}> · {review}</tspan> : null}
                      </text>
                    </>
                  )}
                </g>
              );
            })}
            {placed
              .filter((p) => p.loose)
              .map(({ task: t }) => {
                const at = where.get(t.id) ?? { x: 0, y: 0 };
                const from = originOf(t) === "operator" ? (you ? "from you" : "from the operator") : origin(t);
                return (
                  <g key={t.id} className={`node idea ${keyClass(t, byId)}`}>
                    {linked(
                      taskHref?.(t),
                      `#${t.id} ${t.title}`,
                      <>
                        <title>{`#${t.id} ${t.title} (not approved yet · ${from})`}</title>
                        <rect x={at.x} y={at.y} width={BOX_W} height={IDEA_H} rx="6" />
                        {(() => {
                          const [first, second] = twoLines(`#${t.id} ${t.title}`, LINE);
                          return (
                            <>
                              <text x={at.x + 12} y={at.y + 18}>
                                <tspan className="id">{first.slice(0, t.id.length + 1)}</tspan>
                                {first.slice(t.id.length + 1)}
                              </text>
                              {second ? (
                                <text x={at.x + 12} y={at.y + 33}>
                                  {second}
                                </text>
                              ) : null}
                              <text className="sub" x={at.x + 12} y={at.y + (second ? 50 : 36)}>
                                {clip(from, LINE + 4)}
                              </text>
                            </>
                          );
                        })()}
                      </>
                    )}
                  </g>
                );
              })}
            {placed
              .filter((p) => !p.loose)
              .map(({ task: t }) => {
                const at = where.get(t.id) ?? { x: 0, y: 0 };
                const state = standing(t, byId, you);
                const mine = originOf(t) === "operator";
                const from = mine ? null : origin(t);
                const [first, second] = twoLines(`#${t.id} ${t.title}`, mine ? LINE - 5 : LINE);
                const idLength = t.id.length + 1;
                // Someone on it now: Claude's asterisk at work before where it stands, as the task graph's cards have it.
                const going = onNow(t);
                const subY = at.y + (second ? 54 : 44);
                return (
                  <g key={t.id} className={`node ${keyClass(t, byId)}${underWay(t) ? " under-way" : ""}`}>
                    {linked(
                      taskHref?.(t),
                      `#${t.id} ${t.title}`,
                      <>
                        <title>{`#${t.id} ${t.title} (${[state, t.kind, from ?? (you ? "from you" : "from the operator")].join(" · ")})`}</title>
                        <rect x={at.x} y={at.y} width={BOX_W} height={BOX_H} rx="6" />
                        <rect className="bar" x={at.x} y={at.y} width="4" height={BOX_H} rx="2" />
                        <text x={at.x + 14} y={at.y + 19}>
                          <tspan className="id">{first.slice(0, idLength)}</tspan>
                          {first.slice(idLength)}
                        </text>
                        {second ? (
                          <text x={at.x + 14} y={at.y + 35}>
                            {second}
                          </text>
                        ) : null}
                        {going ? <PixelLoader kind="spark" at={{ x: at.x + 12, y: subY - 11, size: 14 }} /> : null}
                        <text className="sub" x={at.x + (going ? 31 : 14)} y={subY}>
                          <tspan className="state">{t.status === "done" ? `✓ ${state}` : clip(state, 42)}</tspan>
                          {from && state.length < 26 ? ` · ${clip(from, (going ? 37 : 40) - state.length)}` : ""}
                        </text>
                        {mine ? (
                          <g className="you">
                            <rect x={at.x + BOX_W - 8 - tag.length * 7 - 8} y={at.y + 7} width={tag.length * 7 + 8} height="16" rx="8" />
                            <text x={at.x + BOX_W - 8 - (tag.length * 7 + 8) / 2} y={at.y + 19} textAnchor="middle">
                              {tag}
                            </text>
                          </g>
                        ) : null}
                      </>
                    )}
                  </g>
                );
              })}
          </svg>
        </div>
        <GraphKey drawn={drawnIn(tasks, decisions, { working })} you={you} hint={taskHref ? "Click a box to open it." : undefined} />
      </div>
      <GraphSteps tasks={tasks} decisions={decisions} origin={origin} you={you} taskHref={taskHref} decisionHref={decisionHref} working={working} />
    </>
  );
}
