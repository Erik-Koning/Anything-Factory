"use client";
// A form whose server action does its work in place: the page stays where it is (the action refreshes its data, never
// navigates), and what came of it is a toast (components/toaster.tsx), not a notice that pushes the page down. On
// success the form is cleared and the dialog or the open part it's in closes; on a refusal what was typed stays, to
// put right. The button that was pressed goes with the form, as a plain submit would send it. In an item that leaves on
// a decision (components/leaving.tsx) the item goes the moment it's sent and the action runs on behind it; a refusal
// brings it back.
import { createContext, type FormEvent, type ReactNode, useContext, useEffect, useRef, useTransition } from "react";
import { type ActionResult, named } from "./action-result.ts";
import { useLeave } from "./leaving.tsx";
import { toast } from "./toaster.tsx";

export type { ActionResult };

const Pending = createContext(false);
// Whether the form around a button is waiting on its action (components/submit-button.tsx).
export const useActionPending = (): boolean => useContext(Pending);

export function ActionForm({
  action,
  children,
  className,
  keepOpen = false,
  keepValues = false,
  label,
}: {
  action: (form: FormData) => Promise<ActionResult>;
  children: ReactNode;
  className?: string;
  // Leave the dialog or open part it's in open after a success.
  keepOpen?: boolean;
  // Leave what's filled in as it stands after a success, but for the code: for a form that shows its own state.
  keepValues?: boolean;
  label?: string;
}) {
  const [pending, start] = useTransition();
  const leave = useLeave();
  // What came of a send, kept until the action and the page it refreshed are in: then the item comes back, if it's
  // still on the page, and after a refusal with the key that was pressed in focus to try again.
  const came = useRef<{ focus: HTMLElement | null } | null>(null);
  useEffect(() => {
    if (pending || !came.current) return;
    leave?.back(came.current.focus);
    came.current = null;
  }, [pending, leave]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(form, submitter instanceof HTMLButtonElement ? submitter : null);
    leave?.go();
    start(async () => {
      let result: ActionResult;
      try {
        result = (await action(data)) ?? {};
      } catch (error) {
        // A redirect is the framework's to follow; anything else is said.
        if (error instanceof Error && /NEXT_REDIRECT/.test(error.message)) throw error;
        result = { error: "That didn't reach the server. Check your connection, then try again." };
      }
      if (result.error) {
        came.current = { focus: submitter instanceof HTMLElement ? submitter : null };
        toast(named(leave?.name, result.error), "error");
        return;
      }
      came.current = { focus: null };
      if (result.ok) toast(result.ok);
      if (keepValues) for (const code of form.querySelectorAll<HTMLInputElement>('input[name="code"]')) code.value = "";
      else form.reset();
      if (!keepOpen) {
        form.closest("dialog")?.close();
        form.closest("details")?.removeAttribute("open");
      }
    });
  };
  return (
    <Pending value={pending}>
      {/* The action as the form's own too: a browser without scripts posts it as a plain form (the page comes back as it
          stands), and React's hidden field names it. With scripts, submit() above runs it and React leaves it be. */}
      <form
        action={action as unknown as (form: FormData) => Promise<void>}
        onSubmit={submit}
        className={className}
        aria-label={label}
        aria-busy={pending || undefined}
      >
        {children}
      </form>
    </Pending>
  );
}
