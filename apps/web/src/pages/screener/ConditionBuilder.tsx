import { SCREEN_MAX_CONDITIONS, type ScreenCondition, type ScreenerFieldInfo } from "@gemtrade/contracts";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import { ConditionRow } from "./ConditionRow";
import { defaultConditionForField } from "./screener-fields";

interface ConditionBuilderProperties {
  readonly conditions: readonly ScreenCondition[];
  readonly fields: readonly ScreenerFieldInfo[];
  readonly onChange: (next: ScreenCondition[]) => void;
}

export function ConditionBuilder({ conditions, fields, onChange }: ConditionBuilderProperties) {
  const canAdd = conditions.length < SCREEN_MAX_CONDITIONS && fields.length > 0;
  const handleAdd = useCallback(() => {
    const firstField = fields[0];
    if (canAdd && firstField) onChange([...conditions, defaultConditionForField(firstField)]);
  }, [canAdd, conditions, fields, onChange]);
  const handleRowChange = useCallback(
    (index: number, nextCondition: ScreenCondition) =>
      onChange(conditions.map((item, currentIndex) => (currentIndex === index ? nextCondition : item))),
    [conditions, onChange],
  );
  const handleRowRemove = useCallback(
    (index: number) => onChange(conditions.filter((_, currentIndex) => currentIndex !== index)),
    [conditions, onChange],
  );

  return (
    <section aria-label="Điều kiện lọc" className="panel space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Điều kiện lọc ({conditions.length}/{SCREEN_MAX_CONDITIONS})
        </h2>
        <Button type="button" variant="outline" size="sm" disabled={!canAdd} onClick={handleAdd}>
          Thêm điều kiện
        </Button>
      </div>
      {conditions.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Chưa có điều kiện nào. Chọn bộ lọc mẫu hoặc bấm &ldquo;Thêm điều kiện&rdquo; để bắt đầu.
        </p>
      ) : (
        <div className="space-y-2">
          {conditions.map((condition, index) => (
            <ConditionRow
              key={`${condition.field}-${index}`}
              index={index}
              condition={condition}
              fields={fields}
              onChange={handleRowChange}
              onRemove={handleRowRemove}
            />
          ))}
        </div>
      )}
    </section>
  );
}
