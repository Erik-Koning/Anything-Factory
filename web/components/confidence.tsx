// A council's score for an option, 0 to 100, as a short bar and its figure: the fill is the only colour, and the
// figure says it in digits. Used beside an option in the answer form (a client part) and in the council's own views.
export function Confidence({ score }: { score: number }) {
  const n = Math.min(100, Math.max(0, Math.round(score)));
  return (
    <span className="confidence">
      <span className="meter" aria-hidden="true">
        <span style={{ width: `${n}%` }} />
      </span>
      <b>{n}</b>
      <span className="unit">confidence</span>
    </span>
  );
}
