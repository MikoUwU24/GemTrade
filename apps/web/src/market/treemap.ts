export interface TreemapItem {
  readonly key: string;
  readonly weight: number;
}

export interface TreemapTile {
  readonly key: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

type Area = Omit<TreemapTile, "key">;

function worstAspect(areas: readonly number[], side: number): number {
  const total = areas.reduce((sum, area) => sum + area, 0);
  const thickness = total / side;
  const thicknessSquared = thickness * thickness;
  return Math.max(...areas.map((area) => Math.max(area / thicknessSquared, thicknessSquared / area)));
}

function takeRow(areas: readonly number[], side: number): number {
  let count = 1;
  while (
    count < areas.length &&
    worstAspect(areas.slice(0, count + 1), side) <= worstAspect(areas.slice(0, count), side)
  ) {
    count += 1;
  }
  return count;
}

function placeRow(items: readonly TreemapItem[], space: Area): { readonly tiles: TreemapTile[]; readonly rest: Area } {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  const isWide = space.width >= space.height;
  const side = isWide ? space.height : space.width;
  const thickness = total / side;
  let offset = 0;
  const tiles = items.map((item) => {
    const length = item.weight / thickness;
    const start = offset;
    offset += length;
    return isWide
      ? { key: item.key, left: space.left, top: space.top + start, width: thickness, height: length }
      : { key: item.key, left: space.left + start, top: space.top, width: length, height: thickness };
  });
  const rest = isWide
    ? { ...space, left: space.left + thickness, width: space.width - thickness }
    : { ...space, top: space.top + thickness, height: space.height - thickness };
  return { tiles, rest };
}

/** Squarified treemap: the heaviest items first, tiles kept as close to square as the area allows. */
export function layoutTreemap(
  items: readonly TreemapItem[],
  size: { readonly width: number; readonly height: number },
): TreemapTile[] {
  const sorted = items.filter((item) => item.weight > 0).sort((first, second) => second.weight - first.weight);
  const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight === 0 || size.width <= 0 || size.height <= 0) return [];
  const scale = (size.width * size.height) / totalWeight;
  let remaining = sorted.map((item) => ({ key: item.key, weight: item.weight * scale }));
  let space: Area = { left: 0, top: 0, width: size.width, height: size.height };
  const tiles: TreemapTile[] = [];
  while (remaining.length > 0) {
    const count = takeRow(remaining.map((item) => item.weight), Math.min(space.width, space.height));
    const row = placeRow(remaining.slice(0, count), space);
    tiles.push(...row.tiles);
    space = row.rest;
    remaining = remaining.slice(count);
  }
  return tiles;
}
