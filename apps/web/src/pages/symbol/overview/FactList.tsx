export type Fact = readonly [label: string, value: string];

/** Label and value pairs in a grid that fits phones and desktops. */
export function FactList({ facts }: { readonly facts: readonly Fact[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-2 p-3 sm:grid-cols-3 lg:grid-cols-4">
      {facts.map(([label, value]) => (
        <div key={label} className="border-b pb-1">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="figures text-sm font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
