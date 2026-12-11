function formatDate(date: string): string {
  return date.split("-").reverse().join("/");
}

export function AdjustedDrawingBadges({ adjustedSince }: { readonly adjustedSince: Readonly<Record<string, string>> }) {
  const entries = Object.entries(adjustedSince);
  if (entries.length === 0) return null;
  return (
    <ul aria-label="Hình vẽ trước điều chỉnh" className="flex flex-wrap gap-2 text-xs">
      {entries.map(([id, date]) => (
        <li key={id} className="rounded border px-2 py-1 text-muted-foreground">trước điều chỉnh ngày {formatDate(date)}</li>
      ))}
    </ul>
  );
}
