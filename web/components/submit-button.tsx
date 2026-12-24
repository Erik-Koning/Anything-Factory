"use client";
import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { useActionPending } from "./action-form.tsx";

// A form's submit button, disabled while its server action runs (a plain form's, or an ActionForm's), with a turning
// mark (data-pending, globals.css). `label` is its full name for a screen reader when the words on it are short because
// the row around it says the rest ("Save" beside a person's name and team).
export function SubmitButton({
  children,
  className,
  name,
  value,
  label,
  noCheck = false,
}: {
  children: ReactNode;
  className?: string;
  name?: string;
  value?: string;
  label?: string;
  // Sends the form without what it otherwise requires (a code): for a button that changes nothing.
  noCheck?: boolean;
}) {
  const status = useFormStatus();
  const acting = useActionPending();
  const pending = status.pending || acting;
  return (
    <button
      type="submit"
      className={className}
      name={name}
      value={value}
      aria-label={label}
      formNoValidate={noCheck || undefined}
      disabled={pending}
      aria-disabled={pending}
      data-pending={pending || undefined}
    >
      {pending ? "Working…" : children}
    </button>
  );
}
