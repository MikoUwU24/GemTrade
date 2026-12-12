import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { TOUR_STEPS, type TourStep } from "./tour-steps";
import { useOnboarding } from "./use-onboarding";

const MEASURE_INTERVAL_MS = 250;
const HIGHLIGHT_PAD = 6;
const BOTH_SIDES = 2;

interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

function sameBox(first: Box | null, second: Box | null): boolean {
  if (first === null || second === null) return first === second;
  return first.top === second.top && first.left === second.left && first.width === second.width && first.height === second.height;
}

/** Tracks the anchor's box; pages load asynchronously, so it keeps measuring while the step is shown. */
function useAnchorBox(anchor: string | null): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    if (anchor === null) return undefined;
    const measure = () => {
      const element = document.querySelector(`[data-tour="${anchor}"]`);
      const rect = element?.getBoundingClientRect();
      const next = rect ? { top: rect.top - HIGHLIGHT_PAD, left: rect.left - HIGHLIGHT_PAD, width: rect.width + HIGHLIGHT_PAD * BOTH_SIDES, height: rect.height + HIGHLIGHT_PAD * BOTH_SIDES } : null;
      setBox((current) => (sameBox(current, next) ? current : next));
    };
    measure();
    const timer = setInterval(measure, MEASURE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [anchor]);
  return box;
}

/** Navigates once per step (not every time the user wanders off during it); reads the current path at that moment. */
function useStepRoute(step: TourStep | undefined) {
  const router = useRouter();
  const path = step?.path;
  useEffect(() => {
    if (path !== undefined && router.state.location.pathname !== path) void router.navigate({ to: path });
  }, [path, router]);
}

/** Spec §6.3 overlay: highlight box around the step's anchor, "Tiếp" / "Bỏ qua". */
export function OnboardingTour() {
  const onboarding = useOnboarding();
  const index = onboarding?.stepIndex ?? null;
  const step = index === null ? undefined : TOUR_STEPS[index];
  useStepRoute(step);
  const box = useAnchorBox(step?.anchor ?? null);
  if (onboarding === null || index === null || step === undefined) return null;
  const isLast = index + 1 === TOUR_STEPS.length;
  return (
    <div className="fixed inset-0 z-50" data-testid="onboarding-overlay">
      {box ? (
        <div aria-hidden className="pointer-events-none fixed rounded-md ring-4 ring-primary shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" style={box} />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-black/45" />
      )}
      <div role="dialog" aria-modal="true" aria-labelledby="tour-title" className="fixed bottom-6 left-1/2 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 rounded-lg border bg-popover p-4 shadow-lg">
        <p className="text-xs text-muted-foreground">Bước {index + 1}/{TOUR_STEPS.length}</p>
        <h2 id="tour-title" className="text-lg font-semibold">{step.title}</h2>
        <p className="mt-1 text-sm">{step.text}</p>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" onClick={onboarding.finish} className="rounded px-3 py-1.5 text-sm">Bỏ qua</button>
          <button type="button" onClick={isLast ? onboarding.finish : onboarding.next} className="rounded bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">
            {isLast ? "Xong" : "Tiếp"}
          </button>
        </div>
      </div>
    </div>
  );
}
