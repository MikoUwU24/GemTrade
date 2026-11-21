// Smoke fixture: 4-arg signature trips `max-params` (limit 3). Proves base preset loaded.
export function makeBox(name: string, kcal: number, price: number, slug: string) {
  return { name, kcal, price, slug };
}
