const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const VN_TIME_ZONE = "Asia/Ho_Chi_Minh";

const DAY_FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: VN_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const TIME_FORMAT = new Intl.DateTimeFormat("vi-VN", { timeZone: VN_TIME_ZONE, hour: "2-digit", minute: "2-digit", hour12: false });
const DATE_FORMAT = new Intl.DateTimeFormat("vi-VN", { timeZone: VN_TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric" });

/** VN calendar day as yyyy-mm-dd. */
function vnDay(date: Date): string {
  return DAY_FORMAT.format(date);
}

function previousDay(isoDay: string): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, "yyyy-mm-dd".length);
}

/** Relative time in Vietnamese by the VN calendar day ("10 phút trước", "hôm qua 17:12", "05/03/2030"). */
export function formatNewsTime(publishedAt: string, now: Date): string {
  const published = new Date(publishedAt);
  const minutes = Math.floor((now.getTime() - published.getTime()) / MS_PER_MINUTE);
  const day = vnDay(published);
  const today = vnDay(now);
  if (day === today) {
    if (minutes < 1) return "vừa xong";
    if (minutes < MINUTES_PER_HOUR) return `${String(minutes)} phút trước`;
    return `${String(Math.floor(minutes / MINUTES_PER_HOUR))} giờ trước`;
  }
  if (day === previousDay(today)) return `hôm qua ${TIME_FORMAT.format(published)}`;
  return DATE_FORMAT.format(published);
}
