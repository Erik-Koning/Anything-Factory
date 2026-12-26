// How far something a Mac was asked has got: a mark for each of its steps, in order (a project being started, a Mac
// joining a team). On a phone the marks are bars alone, and the step reached is said once, under them.

// A mark's state in a sign as well as a colour, for anyone who can't tell the two bars apart.
const SIGN = { done: "✓", now: "▸", stopped: "✕", off: "■", held: "‖", todo: "" } as const;
export type MarkState = keyof typeof SIGN;
const SAID: Record<MarkState, string> = {
  done: ", done",
  now: ", under way",
  stopped: ", stopped here",
  off: ", stopped here",
  held: ", for you",
  todo: "",
};

// `reached`: which of them it has reached, and that step's name under the bars; null when there's nothing to say.
export function Marks({
  label,
  marks,
  reached,
}: {
  label: string;
  marks: { label: string; state: MarkState }[];
  reached: { at: number; label: string } | null;
}) {
  const state = reached ? (marks[reached.at]?.state ?? "todo") : "todo";
  return (
    <>
      <ol className="marks" aria-label={label}>
        {marks.map((mark) => (
          <li key={mark.label} className={mark.state} aria-current={mark.state === "now" ? "step" : undefined}>
            <span className="dot" aria-hidden="true" />
            <span className="mark-name">
              {SIGN[mark.state] ? (
                <span className="sign" aria-hidden="true">
                  {SIGN[mark.state]}{" "}
                </span>
              ) : null}
              {mark.label}
              <span className="sr">{SAID[mark.state]}</span>
            </span>
          </li>
        ))}
      </ol>
      {reached ? (
        <p className={`marks-now ${state}`} aria-hidden="true">
          {SIGN[state]} Step {reached.at + 1} of {marks.length}: {reached.label}
        </p>
      ) : null}
    </>
  );
}
