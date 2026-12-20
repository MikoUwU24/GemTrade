import type { IndustryLayout } from "./industry-treemap";

/** Named frames around the tiles of each industry or sector. */
export function HeatmapGroups({ groups }: Pick<IndustryLayout, "groups">) {
  return groups.map((group) => (
    <div
      key={group.name}
      className="absolute border border-background"
      style={{ left: group.left, top: group.top, width: group.width, height: group.height }}
    >
      <span className="block truncate px-1 text-[11px] font-semibold text-muted-foreground">{group.name}</span>
    </div>
  ));
}
