import { incidentField } from "../src/commands/incidents.js";

export interface SeverityPlacement {
  /** Incidents that carry a severity value, at the top level or under `fields`. */
  sampled: number;
  /** Of those, how many `incidentField` resolves to a string. */
  resolved: number;
  topLevel: number;
}

/** An empty `fields.severity: {}` is a missing value, not a sample. */
function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") {
    return false;
  }
  return typeof value !== "object" || Object.keys(value).length > 0;
}

export function severityPlacement(attrs: Array<Record<string, unknown>>): SeverityPlacement {
  const sampled = attrs.filter(
    (a) => hasValue(a.severity) || hasValue((a.fields as { severity?: unknown } | undefined)?.severity),
  );
  return {
    sampled: sampled.length,
    resolved: sampled.filter((a) => incidentField(a as never, "severity") !== null).length,
    topLevel: sampled.filter((a) => typeof a.severity === "string" && a.severity.length > 0).length,
  };
}
