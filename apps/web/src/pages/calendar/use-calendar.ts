import { calendarEventsResponseSchema, type CalendarEventsResponse, type CalendarScope } from "@gemtrade/contracts";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "../../api/context";

export interface CalendarRange {
  readonly from: string;
  readonly to: string;
  readonly scope: CalendarScope;
}

export function useCalendarEvents({ from, to, scope }: CalendarRange) {
  const api = useApi();
  return useQuery<CalendarEventsResponse>({
    queryKey: ["calendar", from, to, scope],
    queryFn: async () =>
      calendarEventsResponseSchema.parse(await api.send("GET", `/calendar/events?from=${from}&to=${to}&scope=${scope}`)),
  });
}
