/** BR-131: every fundamentals block names its period and its source. */
export function BlockFooter({ period, source }: { readonly period: string; readonly source: string }) {
  return (
    <p className="flex flex-wrap gap-x-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
      <span>Kỳ: {period}</span>
      <span>Nguồn: {source}</span>
    </p>
  );
}
