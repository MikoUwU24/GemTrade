import { useEffect, useState } from "react";

// setTimeout overflows above 2^31-1 ms (~24.8 days); longer locks re-arm after this delay.
const MAX_TIMER_MS = 2_147_483_647;

function isUnlocked(unlockAt: string | null): boolean {
  return unlockAt === null || Date.parse(unlockAt) <= Date.now();
}

/**
 * True once `unlockAt` has passed, re-rendering at that moment. The unlock time comes from the
 * server clock, which can run ahead of the browser's, so a one-off check at render would stay locked.
 */
export function useUnlocked(unlockAt: string | null): boolean {
  const [unlocked, setUnlocked] = useState(() => isUnlocked(unlockAt));

  useEffect(() => {
    setUnlocked(isUnlocked(unlockAt));
    if (unlockAt === null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const remaining = Date.parse(unlockAt) - Date.now();
      if (remaining <= 0) {
        setUnlocked(true);
        return;
      }
      timer = setTimeout(arm, Math.min(remaining, MAX_TIMER_MS));
    };
    arm();
    return () => clearTimeout(timer);
  }, [unlockAt]);

  return unlocked;
}
