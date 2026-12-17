// A direction proposal (lib/tasks/direction.ts), where the operator can't miss it: a key at the top right of every page
// of the team (DirectionKey), and a card at the top of its Overview and in the corner of its graph (DirectionCard), each
// opening its review page. With none waiting, the key is a quiet one to the team's Direction page. Server-rendered.
import Link from "next/link";
import { PROPOSAL_WORDS, type Proposal } from "../../lib/tasks/direction.ts";
import type { Task } from "../../lib/tasks/model.ts";
import { HereLink } from "./here-link.tsx";
import { LocalDay } from "./local-moment.tsx";

// The compass: where the product goes. Drawn in the text's colour.
export function CompassIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="compass-icon"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="10" cy="10" r="7.5" />
      <path d="M12.9 7.1 11.2 11.2 7.1 12.9 8.8 8.8Z" />
    </svg>
  );
}

export const directionHref = (team: string, task?: Pick<Task, "id"> | null): string => `/t/${team}/direction${task ? `/${task.id}` : ""}`;

// The key at the top right of the team's pages: prominent while a proposal waits on the operator (`waiting`), a quiet
// one to the Direction page otherwise.
export function DirectionKey({ team, waiting, you }: { team: string; waiting: Task | null; you: boolean }) {
  if (waiting?.proposal?.draft)
    return (
      <HereLink
        under={directionHref(team)}
        className="button s direction-key waiting"
        href={directionHref(team, waiting)}
        aria-label={`${you ? "Review the direction proposal" : "The direction proposal"}: ${waiting.proposal.draft.headline}`}
        title={waiting.proposal.draft.headline}
      >
        <span className="dot" aria-hidden="true" />
        <CompassIcon />
        <span className="direction-word">Direction proposal</span>
      </HereLink>
    );
  return (
    <HereLink
      under={directionHref(team)}
      className="button s direction-key"
      href={directionHref(team)}
      aria-label={`Direction for ${team}`}
      title="Direction"
    >
      <CompassIcon />
      <span className="direction-word">Direction</span>
    </HereLink>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

// What the council made of it, in a few words: how many of its seats put the proposal first.
function councilLine(task: Task): string | null {
  const council = task.council;
  if (!council?.outcome || !council.opinions.length) return null;
  const first = council.opinions.filter((o) => {
    const scores = Object.entries(o.scores);
    const top = Math.max(...scores.map(([, s]) => s));
    return o.scores["a"] === top;
  }).length;
  return `council: ${first} of ${council.opinions.length} for it`;
}

// The card: what it is, the move in a sentence, what's in its case, and the way to its review. `you`: the person looking
// answers it. An accepted one, until it's written into the direction, says it's in force.
export function DirectionCard({ team, task, you, corner = false }: { team: string; task: Task; you: boolean; corner?: boolean }) {
  const p = task.proposal as Proposal | null | undefined;
  const d = p?.draft;
  if (!p || !d) return null;
  const accepted = task.status === "approved" && p.answer;
  return (
    <section className={`direction-card${corner ? " corner" : ""}${accepted ? " accepted" : ""}`} aria-label="Direction proposal">
      <p className="direction-kicker">
        <CompassIcon />
        <span className="kind">{PROPOSAL_WORDS[d.kind]}</span>
        <span className="muted">
          {accepted ? (
            <>
              accepted <LocalDay at={p.answer!.at} />
            </>
          ) : (
            <>
              proposed <LocalDay at={d.at} />
            </>
          )}
        </span>
      </p>
      <p className="direction-headline">{d.headline}</p>
      {accepted ? (
        <p className="small">In force now; the team writes it into its direction and files its first journeys.</p>
      ) : (
        <p className="small muted direction-counts">
          {[plural(d.opportunities.length, "opportunity").replace("opportunitys", "opportunities"), plural(d.risks.length, "risk"), councilLine(task)]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      <Link className={`button${accepted ? "" : " primary"}`} href={directionHref(team, task)}>
        {accepted ? "See what was accepted" : you ? "Review the proposal" : "Read the proposal"}
      </Link>
    </section>
  );
}
