import type { DashboardWidgetId } from "@gemtrade/contracts";
import { GripVertical, X } from "lucide-react";
import { useCallback, type ReactNode } from "react";
import { WIDGET_META } from "./widget-meta";

interface WidgetCardProperties {
  readonly widgetId: DashboardWidgetId;
  readonly isEditing: boolean;
  readonly onRemove: (id: DashboardWidgetId) => void;
  readonly children: ReactNode;
}

export function WidgetCard({ widgetId, isEditing, onRemove, children }: WidgetCardProperties) {
  const { title } = WIDGET_META[widgetId];
  const handleRemove = useCallback(() => onRemove(widgetId), [onRemove, widgetId]);

  return (
    <section
      aria-label={title}
      data-widget-id={widgetId}
      className="panel flex h-full flex-col overflow-hidden"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isEditing && (
            <span
              className="widget-drag-handle cursor-grab text-muted-foreground active:cursor-grabbing"
              aria-hidden="true"
            >
              <GripVertical className="h-4 w-4" />
            </span>
          )}
          <h2 className="truncate text-sm font-semibold">{title}</h2>
        </div>
        {isEditing && (
          <button
            type="button"
            aria-label={`Gỡ ${title}`}
            onClick={handleRemove}
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-3">{children}</div>
    </section>
  );
}
