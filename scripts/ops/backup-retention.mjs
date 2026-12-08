import { readdirSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_DAILY_KEEP = 7;
const DEFAULT_WEEKLY_KEEP = 4;
const SUNDAY_UTC_DAY = 0;
const MAX_HOURS = 23;
const MAX_MINUTES_SECONDS = 59;
const BACKUP_FILENAME_PATTERN =
  /^(.+)_(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})\.dump$/;

/**
 * Parse a backup filename of the form `<prefix>_YYYY-MM-DD_HHMMSS.dump`.
 * Returns null if the filename does not match or encodes an invalid calendar date/time.
 */
function parseBackupFilename(filePath) {
  const name = basename(filePath);
  const match = BACKUP_FILENAME_PATTERN.exec(name);
  if (!match) return null;

  const [, dbPrefix, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);

  if (hour > MAX_HOURS || minute > MAX_MINUTES_SECONDS || second > MAX_MINUTES_SECONDS) {
    return null;
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const isValidCalendarDate =
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day;
  if (!isValidCalendarDate) return null;

  return {
    filePath,
    dbPrefix,
    dateKey: `${yearText}-${monthText}-${dayText}`,
    timestamp: utcDate.getTime(),
    isSunday: utcDate.getUTCDay() === SUNDAY_UTC_DAY,
  };
}

function selectDailyLatestEntries(sortedEntries) {
  const dailyLatest = new Map();
  for (const entry of sortedEntries) {
    if (!dailyLatest.has(entry.dateKey)) {
      dailyLatest.set(entry.dateKey, entry);
    }
  }
  return [...dailyLatest.values()];
}

/**
 * Plan backup retention keeping the most recent `dailyCount` daily backups
 * and the most recent `weeklyCount` Sunday backups (latest dump per day).
 * Unrecognized or out-of-scope filenames are preserved in `keep` so they are never deleted.
 */
export function planBackupRetention(filenames, options = {}) {
  const dailyCount = options.dailyCount ?? DEFAULT_DAILY_KEEP;
  const weeklyCount = options.weeklyCount ?? DEFAULT_WEEKLY_KEEP;
  const targetPrefix = options.prefix;

  const matched = [];
  const preserved = [];

  for (const filePath of filenames) {
    const parsed = parseBackupFilename(filePath);
    const inScope = parsed !== null && (targetPrefix === undefined || parsed.dbPrefix === targetPrefix);
    if (inScope) {
      matched.push(parsed);
    } else {
      preserved.push(filePath);
    }
  }

  // Sort newest first; break same-second ties deterministically by file path.
  const sorted = [...matched].sort(
    (left, right) => right.timestamp - left.timestamp || right.filePath.localeCompare(left.filePath),
  );

  const dailyRepresentatives = selectDailyLatestEntries(sorted);
  const keptSet = new Set();

  for (const entry of dailyRepresentatives.slice(0, dailyCount)) {
    keptSet.add(entry.filePath);
  }

  const sundayRepresentatives = dailyRepresentatives.filter((entry) => entry.isSunday);
  for (const entry of sundayRepresentatives.slice(0, weeklyCount)) {
    keptSet.add(entry.filePath);
  }

  const keep = [...sorted.filter((entry) => keptSet.has(entry.filePath)).map((entry) => entry.filePath), ...preserved];
  const remove = sorted.filter((entry) => !keptSet.has(entry.filePath)).map((entry) => entry.filePath);

  return { keep, remove };
}

function parseCliArguments(rawArguments) {
  let directory = process.env.BACKUP_DIR ?? "./backups";
  let prefix;
  let dryRun = false;

  for (let index = 0; index < rawArguments.length; index += 1) {
    const token = rawArguments[index];
    if (token === "--dry-run") {
      dryRun = true;
    } else if (token === "--prefix") {
      index += 1;
      prefix = rawArguments[index];
    } else if (!token.startsWith("--")) {
      directory = token;
    }
  }

  return { directory: resolve(directory), prefix, dryRun };
}

const COUNTS_SIDECAR_SUFFIX = ".counts";

/**
 * Remove expired backup dumps and any matching `.counts` snapshot sidecar files.
 */
export function pruneBackupFiles(directory, filenames, options = {}) {
  if (options.dryRun) return;
  for (const filename of filenames) {
    unlinkSync(join(directory, filename));
    rmSync(join(directory, `${filename}${COUNTS_SIDECAR_SUFFIX}`), { force: true });
  }
}

function runCli(rawArguments) {
  const { directory, prefix, dryRun } = parseCliArguments(rawArguments);
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((dirent) => dirent.isFile())
    .map((dirent) => dirent.name);

  const { keep, remove } = planBackupRetention(entries, { prefix });
  pruneBackupFiles(directory, remove, { dryRun });

  const managedKeepCount = keep.filter((filename) => {
    const parsed = parseBackupFilename(filename);
    return parsed !== null && (prefix === undefined || parsed.dbPrefix === prefix);
  }).length;

  const actionLabel = dryRun ? "would remove" : "removed";
  console.log(
    `backup-retention: kept ${managedKeepCount} backup(s), ${actionLabel} ${remove.length} backup(s) in ${directory}`,
  );
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
}

if (isMainModule()) {
  runCli(process.argv.slice(2));
}
