import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { pendingStep } from "../../server/access.ts";
import { signInsOf } from "../../server/sign-on.ts";
import { getViewer, STEP_PAGE } from "../../server/viewer.ts";
import { SignOutButton } from "../sign-out-button.tsx";
import { GoThrough } from "./go-through.tsx";
import { LetSignIn } from "./let-sign-in.tsx";

export const metadata: Metadata = { title: "Sign in through your organisation" };

// Where a session lands whose person's organisation has them sign in through its own sign-in, when it began another
// way: nothing else opens until they come back through it (server/sign-on.ts).
export default async function SignOnPage() {
  const viewer = await getViewer();
  if (!viewer) redirect("/sign-in");
  const step = pendingStep(viewer);
  if (step !== "sign-on") redirect(step ? STEP_PAGE[step] : "/");
  // Someone with a part elsewhere lets it sign them in first.
  const first = viewer.signOnToLink ? (await signInsOf(viewer)).find((one) => one.asks && !one.linked) : undefined;
  return (
    <div className="narrow stack">
      <h1>Sign in through {viewer.signOnDue}</h1>
      <p>
        {viewer.signOnDue} has its people sign in through its own sign-in, so <b>{viewer.email}</b> opens nothing here another way.
      </p>
      {first ? <LetSignIn id={first.id} name={first.name} may code={viewer.twoFactor} /> : <GoThrough email={viewer.email} />}
      <p>
        <SignOutButton label="Sign out instead" className="linkish" />
      </p>
      <p className="hint">Its sign-in doesn&apos;t work? Ask whoever runs Anything Factory there.</p>
    </div>
  );
}
