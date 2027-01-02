/**
 * Judges whether monitor search ORs statuses, from the totals of its searches:
 * each OR must return exactly its single statuses' monitors together (a
 * monitor has one status), and at least one search must have left monitors
 * out, since a search that ignored its query would return every total alike.
 */
export function judgeStatusOr(totals: Readonly<Record<string, number | undefined>>): {
  verdict: "confirmed" | "differs" | "skipped";
  evidence: string;
} {
  const { alert, noData, ok, alertOrNoData, alertOrOk, every } = totals;
  if (
    alert === undefined ||
    noData === undefined ||
    ok === undefined ||
    alertOrNoData === undefined ||
    alertOrOk === undefined ||
    every === undefined
  ) {
    return { verdict: "skipped", evidence: "a search failed or returned no total" };
  }
  const evidence =
    `totals: alert ${alert}, no data ${noData}, ok ${ok}, alert or no data ${alertOrNoData}, ` +
    `alert or ok ${alertOrOk}, every monitor ${every}`;
  if (alertOrNoData !== alert + noData || alertOrOk !== alert + ok) {
    return { verdict: "differs", evidence };
  }
  const excluded = alertOrNoData < every || alertOrOk < every;
  const matched = alertOrNoData > 0 || alertOrOk > 0;
  return { verdict: excluded && matched ? "confirmed" : "skipped", evidence };
}
