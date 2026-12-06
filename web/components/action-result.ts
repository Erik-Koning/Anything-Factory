// What an in-place server action says (components/action-form.tsx shows it as a toast): one of these, in words for
// the person.
export interface ActionResult {
  ok?: string;
  error?: string;
}

// A refusal as a toast says it for an item that left the page on its decision (components/leaving.tsx): with the item's
// name before it ("#12", "d7") unless the words name it already. Several can be on their way at once, and the one that
// comes back may be off the screen.
export function named(name: string | null | undefined, error: string): string {
  if (!name) return error;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w#])${escaped}(?!\\w)`).test(error) ? error : `${name}: ${error}`;
}
