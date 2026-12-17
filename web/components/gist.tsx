"use client";
// Why a waiting item is the operator's, the line under its title (components/inbox.tsx): first the one line that
// says so (ask-text.ts whyLead), held to two lines (globals.css), with a "more" after it that opens the team's whole
// reason in its place and then says "less". Where the line itself is cut short, measured in the browser at whatever
// width the page has, a "more" stands over the end of its last line instead.
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

// How a line held to a few lines (.clamp, its count in --lines) stands at the width it has now: "cut" when the hold
// hides more than a line of it; "loose" when it would hide a line or less, which isn't worth a key to open, so the
// line is shown whole; "fits" otherwise.
export type Hold = "fits" | "loose" | "cut";
export function useCut<T extends HTMLElement>(): [RefObject<T | null>, Hold] {
  const line = useRef<T>(null);
  const [hold, setHold] = useState<Hold>("fits");
  useEffect(() => {
    const el = line.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const height = Number.parseFloat(style.lineHeight);
      const kept = Number.parseInt(style.getPropertyValue("--lines"), 10);
      if (!height || !kept) return;
      const lines = Math.round(el.scrollHeight / height);
      setHold(lines <= kept ? "fits" : lines === kept + 1 ? "loose" : "cut");
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [line, hold];
}

// `lead` is the line shown first; `full` the whole reason, where it says more than the line, with the sentence the
// line came from marked in it: opened, the reason takes the line's place, and the eye finds what it had read.
export function WhyYou({ lead, full }: { lead: ReactNode; full: ReactNode | null }) {
  const [open, setOpen] = useState(false);
  const [line, hold] = useCut<HTMLParagraphElement>();
  // The key after the words stays in the line whether or not the cut hides it, so measuring the line never moves it;
  // hidden by the cut, it's out of the keyboard's way, and the one over the line's end takes its place.
  const after = useRef<HTMLButtonElement>(null);
  const over = useRef(false);
  useEffect(() => {
    if (open && over.current) after.current?.focus();
    over.current = false;
  }, [open]);
  const hidden = hold === "cut" && !open;
  return (
    <div className={`gist${open || hold === "loose" ? " open" : ""}`}>
      <p ref={line} className="why-you clamp">
        <b>Why you:</b> {open && full !== null ? full : lead}
        {full !== null || open ? (
          <>
            {" "}
            <button
              ref={after}
              type="button"
              className="linkish gist-more"
              aria-expanded={open}
              tabIndex={hidden ? -1 : undefined}
              aria-hidden={hidden || undefined}
              onClick={() => setOpen(!open)}
            >
              {open ? "less" : "more"}
            </button>
          </>
        ) : null}
      </p>
      {hidden ? (
        <button
          type="button"
          className="linkish gist-more over"
          aria-expanded={false}
          onClick={() => {
            over.current = true;
            setOpen(true);
          }}
        >
          more
        </button>
      ) : null}
    </div>
  );
}
