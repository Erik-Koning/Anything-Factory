// The authenticator's code, for a change to who may do what (app/organisation/run.ts codeOf).
export function CodeField({ id, required = true }: { id: string; required?: boolean }) {
  return (
    <label htmlFor={id}>
      Code from your authenticator
      <input
        id={id}
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]{6,7}"
        maxLength={7}
        {...(required ? { required } : {})}
      />
    </label>
  );
}

// The same for a form where only some roles take one: it shows once such a role is chosen (globals.css .code-part), by
// the role's own option, marked data-code.
export function CodeForRole({ id }: { id: string }) {
  return (
    <div className="code-part">
      <CodeField id={id} required={false} />
    </div>
  );
}
