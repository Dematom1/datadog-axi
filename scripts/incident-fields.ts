import { incidentField } from "../src/commands/incidents.js";

export interface SeverityPlacement {
  /** Incidents that carry a severity value, at the top level or under `fields`. */
  sampled: number;
  /** Of those, how many `incidentField` resolves to a string. */
  resolved: number;
  topLevel: number;
}

/**
 * Datadog nests a field's value as `fields.severity.value`; a wrapper whose
 * value is missing, null or empty (`{}`, `{ value: null }`) is not a sample.
 */
function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

export function severityPlacement(attrs: Array<Record<string, unknown>>): SeverityPlacement {
  const sampled = attrs.filter(
    (a) =>
      hasValue(a.severity) || hasValue((a.fields as { severity?: { value?: unknown } } | undefined)?.severity?.value),
  );
  return {
    sampled: sampled.length,
    resolved: sampled.filter((a) => incidentField(a as never, "severity") !== null).length,
    topLevel: sampled.filter((a) => typeof a.severity === "string" && a.severity.length > 0).length,
  };
}
