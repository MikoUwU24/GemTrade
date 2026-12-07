import { DASHBOARD_WIDGET_IDS, type DashboardWidgetId } from "@gemtrade/contracts";
import { Plus, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { WIDGET_META } from "./widget-meta";

interface WidgetToggleItemProperties {
  readonly id: DashboardWidgetId;
  readonly present: boolean;
  readonly onAdd: (id: DashboardWidgetId) => void;
  readonly onRemove: (id: DashboardWidgetId) => void;
}

function WidgetToggleItem({ id, present, onAdd, onRemove }: WidgetToggleItemProperties) {
  const { title } = WIDGET_META[id];
  const handleChange = useCallback(() => {
    if (present) onRemove(id);
    else onAdd(id);
  }, [id, onAdd, onRemove, present]);

  return (
    <li>
      <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-accent">
        <input type="checkbox" checked={present} onChange={handleChange} />
        <span>{title}</span>
      </label>
    </li>
  );
}

interface WidgetPickerMenuProperties {
  readonly activeWidgetIds: ReadonlySet<DashboardWidgetId>;
  readonly onAddWidget: (id: DashboardWidgetId) => void;
  readonly onRemoveWidget: (id: DashboardWidgetId) => void;
}

function WidgetPickerMenu({ activeWidgetIds, onAddWidget, onRemoveWidget }: WidgetPickerMenuProperties) {
  return (
    <div
      role="menu"
      aria-label="Danh sách widget"
      className="absolute right-0 z-20 mt-1 w-60 rounded-md border bg-popover p-2 text-popover-foreground shadow-md"
    >
      <ul className="flex flex-col gap-1 text-xs">
        {DASHBOARD_WIDGET_IDS.map((id) => (
          <WidgetToggleItem
            key={id}
            id={id}
            present={activeWidgetIds.has(id)}
            onAdd={onAddWidget}
            onRemove={onRemoveWidget}
          />
        ))}
      </ul>
    </div>
  );
}

interface DashboardToolbarProperties {
  readonly isEditing: boolean;
  readonly isSaving: boolean;
  readonly activeWidgetIds: ReadonlySet<DashboardWidgetId>;
  readonly onStartEdit: () => void;
  readonly onCancelEdit: () => void;
  readonly onSaveEdit: () => void;
  readonly onResetDefault: () => void;
  readonly onAddWidget: (id: DashboardWidgetId) => void;
  readonly onRemoveWidget: (id: DashboardWidgetId) => void;
}

function EditingActions({
  isSaving,
  activeWidgetIds,
  onCancelEdit,
  onSaveEdit,
  onResetDefault,
  onAddWidget,
  onRemoveWidget,
}: Omit<DashboardToolbarProperties, "isEditing" | "onStartEdit">) {
  const [menuOpen, setMenuOpen] = useState(false);
  const toggleMenu = useCallback(() => setMenuOpen((open) => !open), []);
  const handleCancel = useCallback(() => {
    setMenuOpen(false);
    onCancelEdit();
  }, [onCancelEdit]);
  const handleSave = useCallback(() => {
    setMenuOpen(false);
    onSaveEdit();
  }, [onSaveEdit]);

  return (
    <>
      <div className="relative">
        <Button variant="outline" size="sm" aria-expanded={menuOpen} onClick={toggleMenu}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          Thêm/bớt widget
        </Button>
        {menuOpen && (
          <WidgetPickerMenu
            activeWidgetIds={activeWidgetIds}
            onAddWidget={onAddWidget}
            onRemoveWidget={onRemoveWidget}
          />
        )}
      </div>
      <Button variant="outline" size="sm" onClick={onResetDefault} disabled={isSaving}>
        <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
        Mặc định
      </Button>
      <Button variant="outline" size="sm" onClick={handleCancel} disabled={isSaving}>
        Hủy
      </Button>
      <Button size="sm" onClick={handleSave} disabled={isSaving}>
        {isSaving ? "Đang lưu…" : "Lưu"}
      </Button>
    </>
  );
}

export function DashboardToolbar(properties: DashboardToolbarProperties) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-base font-semibold">Dashboard</h1>
      <div className="relative flex flex-wrap items-center gap-2">
        {!properties.isEditing ? (
          <Button variant="outline" size="sm" onClick={properties.onStartEdit}>
            <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
            Sửa bố cục
          </Button>
        ) : (
          <EditingActions
            isSaving={properties.isSaving}
            activeWidgetIds={properties.activeWidgetIds}
            onCancelEdit={properties.onCancelEdit}
            onSaveEdit={properties.onSaveEdit}
            onResetDefault={properties.onResetDefault}
            onAddWidget={properties.onAddWidget}
            onRemoveWidget={properties.onRemoveWidget}
          />
        )}
      </div>
    </div>
  );
}
