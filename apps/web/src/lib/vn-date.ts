const VN_DATE_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
// Vietnam has used a fixed UTC+7 offset without daylight saving since 1975.
const VN_OFFSET = "+07:00";
const VN_OFFSET_MS = 25_200_000;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const LOCAL_LENGTH = 16;

/** An ISO instant as the VN calendar date `dd/MM/yyyy`. */
export function formatVnDate(iso: string): string {
  return VN_DATE_PARTS.format(new Date(iso));
}

/** A `<input type="datetime-local">` value (minutes, or seconds with step=1) read as VN wall-clock time, to ISO UTC; null when empty or malformed. */
export function vnLocalToIso(local: string): string | null {
  const match = LOCAL_TIME.exec(local);
  if (match === null) return null;
  const date = new Date(`${local}${match[1] === undefined ? ":00" : ""}${VN_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** An ISO instant as a `datetime-local` value in VN wall-clock time. */
export function isoToVnLocal(iso: string): string {
  return new Date(new Date(iso).getTime() + VN_OFFSET_MS).toISOString().slice(0, LOCAL_LENGTH);
}
