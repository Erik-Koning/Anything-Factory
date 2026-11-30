"use client";
// An item that leaves the page the moment a decision on it is sent (a proposal approved, a question answered, a decision
// reviewed), while the action runs on behind it: the next one is there to read at once. The forms inside
// (components/action-form.tsx, components/answer-form.tsx) say when it goes and when it comes back. A refusal, or a send
// that never reached the server, brings it back as it stands, with the key that was pressed in focus and a toast saying
// why. Once the action is done and the page refreshed, an item that's still on it (sent for research, say) comes back
// showing where it is now; one that left the list is simply gone. A form outside any such item keeps its turning key.
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";

export interface Leave {
  // What a toast calls the item ("#12", "d7"), where its words alone wouldn't say which (components/action-result.ts).
  name: string | null;
  // Out of sight while its decision is sent.
  go(): void;
  // Back in sight; `focus` is the key to put the person back on.
  back(focus?: HTMLElement | null): void;
}

const Leaving = createContext<Leave | null>(null);
// The item a form is in, when it leaves on a decision.
export const useLeave = (): Leave | null => useContext(Leaving);

const inSight = (item: Element | null): boolean => item instanceof HTMLElement && !item.hidden;

// Where the keyboard goes when an item leaves with it inside (the key just pressed, or the note beside it), which would
// otherwise drop it at the top of the page: the heading of the next item still in sight, or of the one before. When it
// was the last of its list, whose section leaves with it (globals.css): the next heading down the page, or the last one
// above.
function nextPlace(item: HTMLElement): HTMLElement | null {
  let beside = item.nextElementSibling;
  while (beside && !inSight(beside)) beside = beside.nextElementSibling;
  if (!beside) {
    beside = item.previousElementSibling;
    while (beside && !inSight(beside)) beside = beside.previousElementSibling;
  }
  let place: HTMLElement | null;
  if (beside instanceof HTMLElement) place = beside.querySelector<HTMLElement>("h3") ?? beside;
  else {
    const around = item.closest("section") ?? item.parentElement;
    const headings = [...document.querySelectorAll<HTMLElement>("main :is(h1, h2)")].filter(
      (heading) => !around?.contains(heading) && heading.getClientRects().length > 0
    );
    place =
      headings.find((heading) => item.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING) ??
      headings.at(-1) ??
      document.querySelector<HTMLElement>("main");
  }
  if (!place) return null;
  if (!place.hasAttribute("tabindex")) place.tabIndex = -1;
  place.focus();
  return place;
}

export function LeavingItem({ id, name, className, children }: { id?: string; name?: string; className?: string; children: ReactNode }) {
  const [gone, setGone] = useState(false);
  const item = useRef<HTMLLIElement>(null);
  // Where the keyboard was put when the item left, and the key to return it to when it comes back refused.
  const landed = useRef<HTMLElement | null>(null);
  const focus = useRef<HTMLElement | null>(null);
  const leave = useMemo<Leave>(
    () => ({
      name: name ?? null,
      go: () => {
        const li = item.current;
        landed.current = li?.contains(document.activeElement) ? nextPlace(li) : null;
        setGone(true);
      },
      back: (key) => {
        focus.current = key ?? null;
        setGone(false);
      },
    }),
    [name]
  );
  useEffect(() => {
    if (gone || !focus.current) return;
    // Only while the person is where its leaving put them: never out of what they've gone on to since.
    const at = document.activeElement;
    if (!at || at === document.body || at === landed.current) focus.current.focus();
    focus.current = null;
  }, [gone]);
  return (
    <Leaving value={leave}>
      <li ref={item} id={id} className={className} hidden={gone || undefined} data-leaving={gone || undefined}>
        {children}
      </li>
    </Leaving>
  );
}
