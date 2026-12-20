"use client";
// The form that sets a secret a team is blocked on (components/secret-panel.tsx draws it). The value is typed into a
// field with no name, so no form ever carries it, not even one posted without scripts; on Set it's sealed here in the
// browser to the team's lead (lib/tasks/sealed.ts), and only what comes out goes to the server with the code. Once
// it's sent the field is emptied; nothing here keeps it, and the page that comes back says only where it stands.
import { type FormEvent, useRef, useState, useTransition } from "react";
import { setSecretAction } from "../app/t/[team]/secret-actions.ts";
import { type SealKey, seal, valueProblem } from "../../lib/tasks/sealed.ts";
import { toast } from "./toaster.tsx";

export function SecretForm({
  team,
  id,
  destination,
  machine,
  sealKey,
  kid,
  again = false,
}: {
  team: string;
  id: string;
  destination: string;
  machine: string;
  sealKey: SealKey;
  kid: string;
  again?: boolean;
}) {
  const [pending, start] = useTransition();
  const value = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const [code, setCode] = useState("");
  const field = `secret-${team}-${id}`;
  // The key takes the solid once there's a secret and a code to send.
  const ready = typed && /^\d{6}$/.test(code.replace(/\s+/g, ""));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const typedValue = value.current?.value ?? "";
    const problem = valueProblem(typedValue);
    if (problem) {
      toast(`#${id}: ${problem}`, "error");
      value.current?.focus();
      return;
    }
    start(async () => {
      let result: { ok?: string; error?: string };
      try {
        const at = new Date().toISOString();
        const sealed = await seal(sealKey, typedValue, { team, task: id, destination, at, kid });
        const data = new FormData();
        data.set("team", team);
        data.set("id", id);
        data.set("destination", destination);
        data.set("kid", kid);
        data.set("at", at);
        data.set("sealed", JSON.stringify(sealed));
        data.set("code", code);
        result = (await setSecretAction(data)) ?? {};
      } catch (error) {
        if (error instanceof Error && /NEXT_REDIRECT/.test(error.message)) throw error;
        result = { error: "It wasn't sent: this browser couldn't seal it, or the server didn't answer. Check your connection, then try again." };
      }
      if (result.error) {
        toast(`#${id}: ${result.error}`, "error");
        return;
      }
      if (value.current) value.current.value = "";
      setTyped(false);
      setCode("");
      form.reset();
      if (result.ok) toast(result.ok);
    });
  };
  return (
    // No action of its own: without scripts nothing is posted, and with them only the sealed secret is.
    <form method="post" onSubmit={submit} className="secret-form" aria-label={`Set the secret #${id} waits on`}>
      <label htmlFor={field}>
        The secret
        <input
          id={field}
          ref={value}
          type="password"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore="true"
          data-lpignore="true"
          data-bwignore="true"
          required
          onChange={(event) => setTyped(event.target.value !== "")}
        />
      </label>
      <label htmlFor={`${field}-code`}>
        Code from your authenticator
        <input
          id={`${field}-code`}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      <div className="inline">
        <button
          type="submit"
          className={ready ? "primary" : undefined}
          disabled={pending}
          data-pending={pending || undefined}
          aria-label={pending ? undefined : `Set the secret for #${id}`}
        >
          {pending ? "Sealing…" : again ? "Set it again" : "Set"}
        </button>
        <span className="hint">Sealed in this browser for {machine}: the site never sees it.</span>
      </div>
    </form>
  );
}
