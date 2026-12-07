const PG_UNDEFINED_TABLE_CODE = "42P01";

export class SnapshotMissingError extends Error {
  constructor(
    message = "Screener snapshot table gold.screener_snapshot is unavailable. Run the dbt gold snapshot job.",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SnapshotMissingError";
  }
}

function isUndefinedTableError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === PG_UNDEFINED_TABLE_CODE
  );
}

export async function withSnapshotErrorHandling<T>(
  operation: () => Promise<T>,
  tableName = "gold.screener_snapshot",
): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    if (isUndefinedTableError(error)) {
      throw new SnapshotMissingError(
        `Screener snapshot table ${tableName} does not exist. Run the dbt gold snapshot job.`,
        { cause: error },
      );
    }
    throw error;
  }
}
