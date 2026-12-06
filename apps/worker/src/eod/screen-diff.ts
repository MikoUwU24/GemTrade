import { type InternalJobResult, screenQuerySchema } from "@gemtrade/contracts";
import { insertNotification, publishNotification } from "@gemtrade/notification-store";
import { listHistoryDates, runScreenOnHistory, SnapshotMissingError } from "@gemtrade/screener";

import type { MatcherDeps } from "../matcher/matcher-deps.js";

const REQUIRED_HISTORY_DATES = 2;
const MAX_DIFF_SYMBOLS = 50;

interface SavedScreenRow {
  readonly id: string;
  readonly user_id: string;
  readonly name: string;
  readonly query: unknown;
}

interface SymbolDiff {
  readonly entered: readonly string[];
  readonly exited: readonly string[];
  readonly enteredCount: number;
  readonly exitedCount: number;
}

function computeSymbolDiff(
  currentSymbols: readonly string[],
  previousSymbols: readonly string[],
): SymbolDiff {
  const previousSet = new Set(previousSymbols);
  const currentSet = new Set(currentSymbols);
  const allEntered = currentSymbols.filter((symbol) => !previousSet.has(symbol)).sort();
  const allExited = previousSymbols.filter((symbol) => !currentSet.has(symbol)).sort();
  return {
    entered: allEntered.slice(0, MAX_DIFF_SYMBOLS),
    exited: allExited.slice(0, MAX_DIFF_SYMBOLS),
    enteredCount: allEntered.length,
    exitedCount: allExited.length,
  };
}

async function resolveSnapshotDates(
  deps: MatcherDeps,
): Promise<{ readonly asOf: string; readonly previousAsOf: string } | { readonly asOf: string | null }> {
  try {
    const dates = await listHistoryDates(deps.db, REQUIRED_HISTORY_DATES);
    const [asOf, previousAsOf] = dates;
    if (asOf === undefined || previousAsOf === undefined) {
      return { asOf: asOf ?? null };
    }
    return { asOf, previousAsOf };
  } catch (error) {
    if (error instanceof SnapshotMissingError) {
      deps.log.warn({ err: error }, "screener snapshot history table missing; skipping screen-diff");
      return { asOf: null };
    }
    throw error;
  }
}

async function notifyScreenChange(
  deps: MatcherDeps,
  input: {
    readonly screen: SavedScreenRow;
    readonly asOf: string;
    readonly diff: SymbolDiff;
  },
): Promise<boolean> {
  const { screen, asOf, diff } = input;
  const inserted = await deps.db.transaction().execute((trx) =>
    insertNotification(trx, {
      userId: screen.user_id,
      type: "screen_changed",
      payload: {
        screenId: screen.id,
        screenName: screen.name,
        asOf,
        entered: [...diff.entered],
        exited: [...diff.exited],
        enteredCount: diff.enteredCount,
        exitedCount: diff.exitedCount,
      },
      createdAt: deps.now(),
      dedupeKey: `screen:${screen.id}:${asOf}`,
    }),
  );

  if (inserted === null) return false;

  try {
    await publishNotification(deps.redis, {
      userId: screen.user_id,
      id: inserted.id,
      type: "screen_changed",
    });
  } catch (error) {
    deps.log.warn(
      { err: error, notificationId: inserted.id, userId: screen.user_id, screenId: screen.id },
      "failed to publish screen_changed notification",
    );
  }
  return true;
}

interface DiffCounts {
  readonly screensChecked: number;
  readonly notificationsSent: number;
  readonly invalidScreens: number;
}

async function evaluateSavedScreens(
  deps: MatcherDeps,
  screens: readonly SavedScreenRow[],
  dates: { readonly asOf: string; readonly previousAsOf: string },
): Promise<DiffCounts> {
  let screensChecked = 0;
  let notificationsSent = 0;
  let invalidScreens = 0;

  for (const screen of screens) {
    const parsed = screenQuerySchema.safeParse(screen.query);
    if (!parsed.success) {
      deps.log.warn(
        { screenId: screen.id, userId: screen.user_id, issues: parsed.error.issues },
        "skipping saved screen with invalid query schema",
      );
      invalidScreens += 1;
      continue;
    }

    screensChecked += 1;
    const [currentSymbols, previousSymbols] = await Promise.all([
      runScreenOnHistory(deps.db, parsed.data, dates.asOf),
      runScreenOnHistory(deps.db, parsed.data, dates.previousAsOf),
    ]);
    const diff = computeSymbolDiff(currentSymbols, previousSymbols);
    if (diff.enteredCount === 0 && diff.exitedCount === 0) continue;

    if (await notifyScreenChange(deps, { screen, asOf: dates.asOf, diff })) {
      notificationsSent += 1;
    }
  }

  return { screensChecked, notificationsSent, invalidScreens };
}

/** Compares the latest two screener history snapshots and notifies owners of changed saved screens. */
export async function runScreenDiff(
  deps: MatcherDeps,
  tradingDate: string,
): Promise<InternalJobResult> {
  const dates = await resolveSnapshotDates(deps);
  if (!("previousAsOf" in dates)) {
    return {
      job: "screen-diff",
      tradingDate,
      status: "success",
      rows: 0,
      detail: {
        asOf: dates.asOf ?? tradingDate,
        previousAsOf: null,
        screensChecked: 0,
        notificationsSent: 0,
        skipped: "no_previous_snapshot",
      },
    };
  }

  const screens = await deps.db
    .selectFrom("saved_screens")
    .select(["id", "user_id", "name", "query"])
    .where("notify_on_change", "=", true)
    .orderBy("id", "asc")
    .execute();

  const counts = await evaluateSavedScreens(deps, screens, dates);
  const detail: Record<string, unknown> = {
    asOf: dates.asOf,
    previousAsOf: dates.previousAsOf,
    screensChecked: counts.screensChecked,
    notificationsSent: counts.notificationsSent,
    ...(counts.invalidScreens > 0 ? { invalidScreens: counts.invalidScreens } : {}),
  };

  return {
    job: "screen-diff",
    tradingDate,
    status: "success",
    rows: counts.notificationsSent,
    detail,
  };
}
