"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentProps } from "react";

// A link that says when its page, or one under it, is the page open (aria-current), for a key outside the tabs (the
// Direction key), which the styles then mark as a tab is.
export function HereLink({ under, ...props }: ComponentProps<typeof Link> & { under: string }) {
  const path = usePathname();
  const here = path === under || path.startsWith(`${under}/`);
  return <Link {...props} aria-current={here ? "page" : undefined} />;
}
