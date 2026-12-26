"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { showCurrent, showFocused } from "./in-view.ts";
import { LinkPending } from "./link-pending.tsx";

// A team's pages, the current one marked for screen readers too, and how many wait on one (a badge).
export function Tabs({
  links,
  label = "Team",
}: {
  links: { href: string; label: string; exact?: boolean; also?: string[]; count?: number }[];
  // What the pages are of, for a screen reader.
  label?: string;
}) {
  const path = usePathname();
  // On a phone the pages are one row that scrolls sideways: the current one stays in view.
  const row = useRef<HTMLUListElement>(null);
  useEffect(() => showCurrent(row.current), [path]);
  return (
    <nav aria-label={label}>
      <ul className="tabs" ref={row} onFocus={(e) => showFocused(e)}>
        {links.map(({ href, label, exact, also = [], count = 0 }) => {
          const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
          const current = (exact ? path === href : under(href)) || also.some(under);
          return (
            <li key={href}>
              <Link href={href} aria-current={current ? "page" : undefined}>
                <LinkPending />
                {label}
                {count ? (
                  <>
                    {" "}
                    <span className="badge">{count}</span>
                  </>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
