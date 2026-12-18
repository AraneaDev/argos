import type { Summary } from '../activity/recording.js';

/** Aggregate the visible retained summaries in one pass. No second query journal or driver errors. */
export function activityMetrics() {
  const totals = { total: 0, errors: 0, rows: 0, elapsedMs: 0, cacheHits: 0, truncated: 0 };
  return {
    add(row: Pick<Summary, 'status' | 'rowCount' | 'elapsedMs' | 'cached' | 'truncated'>) {
      totals.total++;
      totals.errors += Number(row.status === 'failed');
      totals.rows += row.rowCount;
      totals.elapsedMs += row.elapsedMs;
      totals.cacheHits += Number(row.cached);
      totals.truncated += Number(row.truncated);
    },
    totals,
  };
}
