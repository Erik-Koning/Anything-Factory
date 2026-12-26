"use client";
import { useState } from "react";
import { ActionForm } from "../../../../components/action-form.tsx";
import { Choice, MacsOff, MacTrouble, TrustTick } from "../../../../components/mac-choice.tsx";
import type { OtherMac } from "../../../../components/mac-standing.ts";
import { SubmitButton } from "../../../../components/submit-button.tsx";
import { SubscriptionOrder } from "../../../../components/subscription-order.tsx";
import type { SubscriptionOption } from "../../../../components/subscription-words.ts";
import type { JoinMac, JoinsFrom } from "../../../../server/macs-view.ts";
import { macAction } from "../actions.ts";

export interface JoinOption extends JoinMac {
  subscriptions: SubscriptionOption[];
  // The team's repository isn't its GitHub account's own, so its person says that its code may run there.
  theirs: boolean;
}

// The form that asks one Mac to build for the team: which, whether it may run the team's code, and what it runs on. What
// changes for the team is said last, right over the key.
export function JoinForm({
  team,
  macs,
  others,
  asked,
  from,
  wanted,
  baseURL,
  joins,
}: {
  team: string;
  macs: JoinOption[];
  others: OtherMac[];
  // Those being put on the team now, by name.
  asked: string[];
  from: JoinsFrom;
  // The Mac the page was opened for.
  wanted: string | null;
  baseURL: string;
  // What a Mac is wanted for, for those that can't.
  joins: string;
}) {
  // The Mac chosen stays the one chosen, whatever a refresh of the page brings: another is only ever chosen by hand, and
  // what was said of trusting the code goes with the Mac it was said of.
  const [chosen, setChosen] = useState(() => {
    const first = wanted ? macs.find((mac) => mac.id === wanted) : macs[0];
    return { id: first?.id ?? wanted ?? "", name: first?.name ?? others.find((other) => other.id === wanted)?.name ?? "" };
  });
  const [trusted, setTrusted] = useState(false);
  const mac = macs.find((one) => one.id === chosen.id);
  const choose = (next: JoinOption) => {
    setChosen({ id: next.id, name: next.name });
    setTrusted(false);
  };
  const off = (
    <MacsOff others={others} baseURL={baseURL} wanted={joins} alone="One linked to someone else's is put on a team by them, where they run it." />
  );
  const underWay = asked.length ? (
    <p className="hint">
      {asked.join(" and ")} {asked.length === 1 ? "is" : "are"} being put on the team already.
    </p>
  ) : null;
  if (!macs.length)
    return (
      <div className="stack">
        <p>
          {others.length || asked.length
            ? "None of your other Macs can be asked now. "
            : "Every Mac linked to your account is on the team already, or none is linked. "}
          One that can shows here by itself, within half a minute of its report.
        </p>
        {underWay}
        {off}
      </div>
    );
  return (
    <ActionForm action={macAction} className="stack">
      <input type="hidden" name="team" value={team} />
      <input type="hidden" name="do" value="join" />
      <input type="hidden" name="repo" value={from.repo} />
      <input type="hidden" name="branch" value={from.branch} />
      {mac ? null : (
        <p className="notice attention" role="status">
          {chosen.id ? `${chosen.name || "The Mac this was for"} can't be asked now, so none is chosen.` : "Choose the Mac."}
          {others.some(({ id }) => id === chosen.id) ? " What it needs is with your other Macs, below." : ""}
        </p>
      )}
      <fieldset className={`choices macs${macs.length > 1 ? " pair" : ""}`}>
        <legend>{macs.length > 1 ? `${macs.length} of your Macs can be asked` : "One of your Macs can be asked"}</legend>
        {macs.map((one) => (
          <Choice
            key={one.id}
            name="machine"
            value={one.id}
            checked={one.id === mac?.id}
            onChange={() => choose(one)}
            label={
              <span className="mac-name">
                <b className="code">{one.name}</b>
                <span className={`chip ${one.up ? "ok" : "caution"}`}>{one.up ? "reporting" : "not reporting"}</span>
                {one.trouble.length ? <span className="chip caution">would stop now</span> : null}
              </span>
            }
            hint={
              <>
                Keeps teams&apos; code in <code>{one.dir}</code>
                {one.github ? (
                  <>
                    , on GitHub as <span className="code">{one.github}</span>
                  </>
                ) : (
                  ", not signed in to GitHub"
                )}
                . {one.teams.length ? `Runs ${one.teams.length} team${one.teams.length === 1 ? "" : "s"} now.` : "Runs no team yet."}
              </>
            }
          />
        ))}
      </fieldset>
      {!mac || mac.up ? null : (
        <p className="hint">
          {mac.name} hasn&apos;t reported for a quarter of an hour. The ask waits for it for a day; nothing happens until it&apos;s on with its watchdog
          running.
        </p>
      )}
      {mac ? <MacTrouble what={`Putting ${mac.name} on the team`} trouble={mac.trouble} /> : null}
      {underWay}
      {off}
      {mac?.theirs ? (
        <TrustTick id="join-trusted" repo={from.repo} mac={mac.name} trusted={trusted} needed="needed to go on" onChange={setTrusted}>
          {mac.github ? `It isn't ${mac.github}'s own. ` : ""}Building it installs its packages and runs its scripts and tests there.
        </TrustTick>
      ) : null}
      {mac?.subscriptions.length ? (
        <fieldset className="choices">
          <legend>What it runs on there</legend>
          <SubscriptionOrder
            key={mac.id}
            options={mac.subscriptions}
            initial={[]}
            empty={`its members use ${mac.name}'s own login, which nothing watches`}
          />
        </fieldset>
      ) : null}
      {mac ? (
        <>
          <div className="notice from-then">
            <p>
              {from.first ? (
                <>
                  <b>From then on the team pushes its work to {from.repo}</b>, at each submit and each merge, since that&apos;s how its Macs share it.{" "}
                  {from.lead} is named as the lead in its rules, in a commit on {from.branch}.
                </>
              ) : (
                <>
                  The team&apos;s Macs share its work through <b>{from.repo}</b>, at each submit and each merge, as they do now.
                </>
              )}
            </p>
          </div>
          <div className="field">
            <label htmlFor="join-code">
              <span>
                Code from your authenticator <span className="optional">6 digits</span>
              </span>
            </label>
            <div className="code-row">
              <input
                id="join-code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                required
                className="code six"
              />
              <SubmitButton className="primary">{`Put ${mac.name} on the team`}</SubmitButton>
            </div>
          </div>
        </>
      ) : null}
    </ActionForm>
  );
}
