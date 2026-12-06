import type { SessionPhase } from "@gemtrade/contracts";

const MS_PER_SECOND = 1000;
const DELAY_FORMAT = new Intl.NumberFormat("vi-VN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const PHASE_LABELS: Record<SessionPhase, string> = {
  ATO: "ATO",
  CONT: "Liên tục",
  BREAK: "Nghỉ trưa",
  ATC: "ATC",
  CLOSED: "Đóng cửa",
};

export interface SessionBadgeProperties {
  readonly phase: SessionPhase;
  readonly delayMs?: number | undefined;
}

export function SessionBadge({ phase, delayMs = 0 }: SessionBadgeProperties) {
  const label = PHASE_LABELS[phase];
  const delaySeconds = phase !== "CLOSED" && delayMs > 0 ? DELAY_FORMAT.format(delayMs / MS_PER_SECOND) : null;
  return (
    <span className="inline-flex items-center gap-2 text-xs font-medium whitespace-nowrap">
      <span aria-hidden className={`size-2 rounded-full ${phase === "CLOSED" || phase === "BREAK" ? "bg-muted-foreground" : "bg-up"}`} />
      <span>{label}</span>
      {delaySeconds && <span className="text-muted-foreground">trễ {delaySeconds} s</span>}
    </span>
  );
}
