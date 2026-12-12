const VN_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const DAY_MONTH = /^\d{4}-(\d{2})-(\d{2})$/;

/** Epoch milliseconds as VN wall-clock `HH:mm:ss`. */
export function formatVnTime(epochMs: number): string {
  return VN_TIME.format(new Date(epochMs));
}

/** An ISO calendar date `yyyy-MM-dd` as `dd/MM`. */
export function formatDayMonth(isoDate: string): string {
  const match = DAY_MONTH.exec(isoDate);
  return match === null ? isoDate : `${match[2] ?? ""}/${match[1] ?? ""}`;
}
