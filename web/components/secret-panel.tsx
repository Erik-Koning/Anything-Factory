// A blocked task's secret, on Waiting on you and on the task's page (admins only, server/secrets.ts): where it goes and
// on which Mac, said once; where the newest ask stands, never the value; and the form that sets it
// (components/secret-form.tsx), sealed in the browser. How it's kept, with the key's id to compare at the Mac, is folded.
import type { SecretView } from "../server/secrets.ts";
import { SecretForm } from "./secret-form.tsx";
import { Ago, Chip } from "./ui.tsx";

export function SecretPanel({ team, id, view }: { team: string; id: string; view: SecretView }) {
  const { destination, lead, state } = view;
  const waiting = state?.outcome === "asked" || state?.outcome === "started";
  const stored = state?.outcome === "done";
  const form =
    lead.problem || !lead.machine || !lead.key || !lead.kid ? null : (
      <SecretForm team={team} id={id} destination={destination} machine={lead.machine} sealKey={lead.key} kid={lead.kid} again={state !== null} />
    );
  return (
    <div className="secret-set">
      <p className="goes">
        <b>Goes to:</b> <code>{destination}</code>
        {lead.machine ? (
          <>
            , on <span className="machine">{lead.machine}</span>
          </>
        ) : null}
      </p>
      {state ? (
        <p className="secret-state small" role="status">
          {waiting ? (
            <>
              <Chip tone="caution">set</Chip>{" "}
              {state.outcome === "started" ? `${state.machine} is storing it.` : `Waiting for ${state.machine}, which stores it within a minute.`}
              <span className="muted">
                {" "}
                · <Ago at={state.at} />
              </span>
            </>
          ) : stored ? (
            <>
              <Chip tone="ok">set</Chip> Stored on {state.machine}.
              <span className="muted">
                {" "}
                · <Ago at={state.at} />
              </span>
            </>
          ) : (
            <>
              <Chip tone="warn">not set</Chip> {state.said}
            </>
          )}
        </p>
      ) : null}
      {lead.problem ? <p className="small muted">{lead.problem}</p> : null}
      {waiting ? null : stored && form ? (
        <details className="more set-again">
          <summary>Set it again</summary>
          {form}
        </details>
      ) : (
        form
      )}
      {form && lead.shown ? (
        <details className="more how-kept">
          <summary>How it&apos;s kept</summary>
          <p className="small">
            The value is sealed in your browser to {lead.machine}&apos;s key, <code>{lead.shown}</code> (a6g connect on {lead.machine} shows the same), and
            only that Mac can open it: neither this site nor its database can. Its key is in {lead.machine}&apos;s Keychain, where a program running as you
            there could reach it, the team&apos;s own code included, so trust it as you trust what runs on that Mac. This site keeps the sealed copy for at
            most an hour and deletes it once it&apos;s stored. {lead.machine} runs its own install of the store, never one from the team&apos;s checkout,
            with the value on its input, never in the command, a log or a message; the team&apos;s checkout still says which project or stage it goes to.
            {lead.online ? null : ` ${lead.machine} hasn't reported in the last few minutes: it stores it when it's back, if that's within the hour.`}
          </p>
        </details>
      ) : null}
    </div>
  );
}
