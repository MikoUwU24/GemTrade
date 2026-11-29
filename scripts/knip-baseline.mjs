const ISSUE_CATEGORIES = [
  "files",
  "dependencies",
  "devDependencies",
  "optionalPeerDependencies",
  "unlisted",
  "binaries",
  "unresolved",
  "exports",
  "types",
  "enumMembers",
  "duplicates",
];

function itemName(item) {
  if (typeof item === "string") return item;
  if (Array.isArray(item)) return item.map((entry) => itemName(entry)).join("+");
  return item.name ?? JSON.stringify(item);
}

/** One stable key per knip finding: `category|file|symbol`. */
export function collectIssueKeys(report) {
  const keys = new Set();
  const issues = Array.isArray(report.issues) ? report.issues : [];
  for (const fileIssue of issues) {
    const file = fileIssue.file ?? "";
    for (const category of ISSUE_CATEGORIES) {
      const items = fileIssue[category];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        keys.add(`${category}|${file}|${itemName(item)}`);
      }
    }
  }
  return [...keys].toSorted();
}

/** New findings fail the check; stale entries fail too, so a fixed issue cannot silently come back. */
export function compareWithBaseline({ keys, baseline }) {
  const current = new Set(keys);
  const known = new Set(baseline);
  return {
    added: keys.filter((key) => !known.has(key)),
    stale: baseline.filter((key) => !current.has(key)),
  };
}
