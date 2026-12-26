// Why something a Mac was asked stopped, as that Mac says it: labelled as its error, so its words are never taken for the
// site's own; then what to do, and the command, which is only ever one the factory gives (lib/tasks/start.ts startCommand,
// lib/tasks/mac.ts macCommand). What the command that failed printed is a press away, under Details.
import { Command } from "./command.tsx";

// A reason is a sentence or two. One that runs on is cut here, and whole under Details.
const REASON_MAX = 320;
function shortened(text: string): string {
  if (text.length <= REASON_MAX) return text;
  const cut = text.slice(0, REASON_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), REASON_MAX - 40)).trimEnd()}…`;
}

// `asked`: it stopped because someone asked for that, so it's no error, but still the Mac's own words.
export function MacError({
  mac,
  problem,
  said,
  fix,
  command,
  asked = false,
}: {
  mac: string;
  problem: string;
  said: string | null;
  fix: string | null;
  command: string | null;
  asked?: boolean;
}) {
  const reason = shortened(problem);
  // The Mac puts the last lines it was told on one, with a dot between (lib/carrying-out.ts tail): here, each is its own.
  const more = [reason === problem ? "" : problem, said?.replaceAll(" · ", "\n") ?? ""].filter(Boolean);
  // It gave a command this site doesn't know as the factory's own, so that isn't shown to be pasted: at the Mac, it's listed.
  const run = command ?? (fix?.trim().endsWith(":") ? "a6g projects" : null);
  return (
    <div className={`notice mac-error${asked ? "" : " error"}`}>
      <p className="whose">{asked ? `From ${mac}` : `Error from ${mac}`}</p>
      <p className="reason">{reason}</p>
      {fix ? <p className="small">{fix}</p> : null}
      {run ? <Command>{run}</Command> : null}
      {more.length ? (
        <details className="more">
          <summary>
            Details<span className="sr"> of what {mac} said</span>
          </summary>
          {more.map((text, index) => (
            <pre className="said" key={index}>
              {text}
            </pre>
          ))}
          <p className="hint">As it came from {mac}. It isn&apos;t advice: don&apos;t run a command from it that you don&apos;t know.</p>
        </details>
      ) : null}
    </div>
  );
}
