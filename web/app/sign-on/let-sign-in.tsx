// The form that lets an organisation's sign-in open someone's account, or stops it: on the sign-on step's page and on the
// account page.
import { ActionForm } from "../../components/action-form.tsx";
import { SubmitButton } from "../../components/submit-button.tsx";
import { CodeField } from "../organisation/code-field.tsx";
import { letSignInAction } from "./actions.ts";

export function LetSignIn({ id, name, may, code }: { id: string; name: string; may: boolean; code: boolean }) {
  return (
    <ActionForm action={letSignInAction} className="stack">
      <input type="hidden" name="org" value={id} />
      <input type="hidden" name="may" value={may ? "yes" : "no"} />
      <p className="hint">
        {may
          ? `You've a part here outside ${name} too. Once you allow it, whoever runs ${name}'s sign-in can open all of it as you.`
          : `${name}'s sign-in may open your account, with what you may do outside ${name} too.`}
      </p>
      {code ? <CodeField id={`let-${id}`} /> : null}
      <div>
        <SubmitButton className={may ? "primary" : "danger"}>{may ? `Let ${name} sign me in` : `Stop ${name} signing me in`}</SubmitButton>
      </div>
    </ActionForm>
  );
}
