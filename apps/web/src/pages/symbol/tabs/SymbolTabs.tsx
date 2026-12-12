import { useState, type ReactNode } from "react";
import { SegmentedTabs } from "../../../components/SegmentedTabs";

export interface SymbolTab<Id extends string> {
  readonly id: Id;
  readonly label: string;
  readonly render: () => ReactNode;
}

/** Tab group under the chart; only the selected tab is mounted, so hidden tabs never poll. */
export function SymbolTabs<Id extends string>({ tabs, initial }: { readonly tabs: readonly SymbolTab<Id>[]; readonly initial: Id }) {
  const [selected, setSelected] = useState<Id>(initial);
  const active = tabs.find((tab) => tab.id === selected) ?? tabs[0];
  const options = tabs.map((tab) => ({ value: tab.id, label: tab.label }));
  return (
    <section aria-label="Thông tin mã" className="panel min-w-0">
      <div className="border-b">
        <SegmentedTabs label="Thông tin mã" options={options} value={active?.id ?? initial} onChange={setSelected} />
      </div>
      <div role="tabpanel">{active?.render()}</div>
    </section>
  );
}
