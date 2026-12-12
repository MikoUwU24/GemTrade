/** True when the key event comes from a text field, so single-key shortcuts must not fire. */
export function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null
  );
}

/** True when a dialog has focus or a modal is open: page shortcuts would act on the page hidden behind it. */
export function isInDialog(target: EventTarget | null): boolean {
  const fromDialog = target instanceof HTMLElement && target.closest('[role="dialog"], [role="alertdialog"]') !== null;
  return fromDialog || document.querySelector('[aria-modal="true"]') !== null;
}
