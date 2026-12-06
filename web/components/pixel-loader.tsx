// A team at work, shown as it works: a small matrix of rounded lamps in Claude's clay orange, playing one of the
// pictures in pixel-frames.ts (the planner's asterisk, blocks stacking, a page scanned, a tick drawn, a light going
// round). Drawn on the server and played by CSS alone (globals.css, .px): every frame is a layer of the picture, and one
// keyframe rule shows each in turn. With less motion asked for, it stands still on its REST frame. It says nothing to
// a screen reader: the words beside it do (Working, in this file).
import type { CSSProperties } from "react";
import type { Activity, WorkKind } from "../server/activity.ts";
import { FRAMES, PIXEL_SIZE, type PixelKind, REST } from "./pixel-frames.ts";

// Every cell of the matrix, unlit: the same for every picture, so it's built once.
const GRID = Array.from({ length: PIXEL_SIZE * PIXEL_SIZE }, (_, i) => [Math.floor(i / PIXEL_SIZE), i % PIXEL_SIZE] as const);

// A cell's square, inset from its edges so the lamps stand apart, with rounded corners.
function Cell({ row, col, className }: { row: number; col: number; className?: string }) {
  return <rect className={className} x={col + 0.1} y={row + 0.1} width={0.8} height={0.8} rx={0.24} />;
}

// One frame: its lit and half-lit cells.
function Frame({ rows, index, rest }: { rows: string[]; index: number; rest: boolean }) {
  return (
    <g className={rest ? "f rest" : "f"} style={{ "--i": index } as CSSProperties}>
      {rows.flatMap((line, row) =>
        [...line].flatMap((mark, col) =>
          mark === "#"
            ? [<Cell key={`${row}-${col}`} row={row} col={col} />]
            : mark === "+"
              ? [<Cell key={`${row}-${col}`} row={row} col={col} className="half" />]
              : []
        )
      )}
    </g>
  );
}

// `at`: placed inside a drawing of its own (an SVG, as components/task-graph.tsx draws), at x, y and `size` across.
export function PixelLoader({ kind, size = "m", at }: { kind: PixelKind; size?: "s" | "m" | "l"; at?: { x: number; y: number; size: number } }) {
  const frames = FRAMES[kind];
  return (
    <svg
      className={`px px-${size} px-${kind}`}
      viewBox={`0 0 ${PIXEL_SIZE} ${PIXEL_SIZE}`}
      aria-hidden="true"
      focusable="false"
      {...(at ? { x: at.x, y: at.y, width: at.size, height: at.size, style: { width: at.size, height: at.size } } : {})}
    >
      <g className="off">
        {GRID.map(([row, col]) => (
          <Cell key={`${row}-${col}`} row={row} col={col} />
        ))}
      </g>
      {frames.map((rows, index) => (
        <Frame key={index} rows={rows} index={index} rest={index === REST[kind]} />
      ))}
    </svg>
  );
}

// The picture for each kind of work.
const PICTURE: Record<WorkKind, PixelKind> = { thinking: "spark", building: "build", reviewing: "scan", testing: "check", exploring: "orbit" };
const WORD: Record<WorkKind, string> = { thinking: "Thinking", building: "Building", reviewing: "Reviewing", testing: "Testing", exploring: "Exploring" };

// A team at work, beside its name: the picture of its main work, a word for it, and who is at work for a screen reader
// and on hover.
export function Working({ activity, size = "m" }: { activity: Activity; size?: "s" | "m" | "l" }) {
  return (
    <span className="working" title={activity.said}>
      <PixelLoader kind={PICTURE[activity.main]} size={size} />
      <span className="working-word">{WORD[activity.main]}</span>
      <span className="sr">: {activity.said}</span>
    </span>
  );
}

// The members at work, each with the picture of their kind of work: "2 builders, 1 reviewer". For the Status panel's
// At work, beside which the planner has a line of its own (PlannerState).
export function AtWork({ activity }: { activity: Activity }) {
  return (
    <span className="at-work">
      {activity.who
        .filter(({ kind }) => kind !== "thinking")
        .map(({ kind, words }) => (
          <span key={words} className="at-work-item">
            <PixelLoader kind={PICTURE[kind]} size="s" />
            {words}
          </span>
        ))}
    </span>
  );
}

// The planner's state as its thread reports it, with the asterisk while it's in a turn.
export function PlannerState({ planner }: { planner: string | null | undefined }) {
  if (planner !== "running") return <>{planner ?? "not running"}</>;
  return (
    <span className="at-work-item">
      <PixelLoader kind="spark" size="s" />
      running
    </span>
  );
}
