import { useShortcuts } from "./shortcut-context";
import { ShortcutHelpDialog } from "./ShortcutHelpDialog";
import { useGlobalShortcuts } from "./use-global-shortcuts";

/** Mounted once in the app shell, inside ShortcutProvider. */
export function GlobalShortcuts() {
  const shortcuts = useShortcuts();
  useGlobalShortcuts(shortcuts);
  if (shortcuts === null) return null;
  return <ShortcutHelpDialog open={shortcuts.helpOpen} onOpenChange={shortcuts.setHelpOpen} />;
}
