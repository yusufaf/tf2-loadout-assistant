import type { MouseEvent, ReactNode } from "react";
import { isPlainClick } from "./itemDetail";

/** A same-app link: a plain click stays in the app, anything else is the browser's. */
export default function AppLink({
  href,
  onFollow,
  className,
  children,
}: {
  href: string;
  onFollow: () => void;
  className?: string;
  children: ReactNode;
}) {
  function follow(e: MouseEvent) {
    if (!isPlainClick(e)) return;
    e.preventDefault();
    onFollow();
  }
  return (
    <a href={href} className={className} onClick={follow}>
      {children}
    </a>
  );
}
