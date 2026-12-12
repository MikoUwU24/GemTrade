import { useEffect, type RefObject } from "react";
import { isTyping } from "../shortcuts/is-typing";

const SHORTCUT_KEY = "/";

/** Pressing "/" anywhere outside a text field moves the cursor to the search box. */
export function useSlashFocus(reference: RefObject<HTMLElement | null>, enabled = true): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== SHORTCUT_KEY || event.metaKey || event.ctrlKey || isTyping(event.target)) return;
      event.preventDefault();
      reference.current?.focus();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [reference, enabled]);
}
