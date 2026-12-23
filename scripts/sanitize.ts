import { isSensitiveKey, REDACTED } from "../src/redact.js";

/**
 * Turns a real Datadog response into a recording that is safe to commit.
 * The aim is to keep the response's shape (keys, nesting, types, enums,
 * array lengths) and drop everything that identifies an org or a person.
 *
 * Policy, by value kind:
 * - keys: kept as they are, because the shape is the point;
 * - sensitive keys (same rule as the seam's redaction): `[redacted]`;
 * - strings that are on the fixed value list for their key (status, state, severity, type, ...): kept;
 * - emails: `user-N@example.invalid`; URLs: `https://example.invalid/N`;
 * - ids and other strings: a stable placeholder `<key>-N`, the same input
 *   always maps to the same placeholder so cross-references still line up;
 * - numbers and booleans: kept, except identifier numbers (key `id`, or ending
 *   in `_id`), which map to stable small integers;
 * - timestamps (ISO strings) are kept; they carry no identity.
 */

const MONITOR_STATES = ["ok", "alert", "warn", "warning", "no data", "ignored", "skipped", "skip", "unknown"];
const OUTCOMES = ["error", "info", "success", "critical", "passed", "failed", "done", "live", "paused"];

/**
 * Values that may stay as they are, by key. Anything else under these keys, and
 * every string under any other key, becomes a placeholder, so an unexpected
 * value never leaves the machine. Compared case-insensitively. Widen a list only
 * with a value that Datadog documents or a real run showed, never an org's own.
 */
const ENUM_VALUES: Record<string, ReadonlySet<string>> = {
  status: new Set([...MONITOR_STATES, ...OUTCOMES]),
  overall_state: new Set(MONITOR_STATES),
  state: new Set(["active", "stable", "resolved", "completed", ...MONITOR_STATES]),
  severity: new Set(["sev-1", "sev-2", "sev-3", "sev-4", "sev-5", "unknown", "info", "warning", "error", "critical"]),
  type: new Set([
    "metric alert",
    "query alert",
    "service check",
    "log alert",
    "composite",
    "event alert",
    "event-v2 alert",
    "process alert",
    "rum alert",
    "trace-analytics alert",
    "slo alert",
    "ci-pipelines alert",
    "ci-tests alert",
    "audit alert",
    "error-tracking alert",
    "database-monitoring alert",
    "network alert",
    "api",
    "browser",
    "mobile",
    "http",
    "ssl",
    "tcp",
    "dns",
    "icmp",
    "udp",
    "websocket",
    "grpc",
    "multi",
    "metrics",
    "logs",
    "spans",
    "events",
    "monitor",
    "incidents",
    "log",
    "span",
    "ci_app_pipeline_event",
    "search_request",
    "aggregate_request",
    "timeseries_request",
    "scalar_request",
    "timeseries",
    "scalar",
    "bucket",
    "total",
    "count",
    "measure",
    "group",
  ]),
  sort: new Set(["asc", "desc", "timestamp", "-timestamp", "status,asc", "status,desc"]),
  order: new Set(["asc", "desc"]),
  aggregation: new Set([
    "count",
    "avg",
    "sum",
    "min",
    "max",
    "median",
    "cardinality",
    "pc75",
    "pc90",
    "pc95",
    "pc98",
    "pc99",
  ]),
  timeframe: new Set(["7d", "30d", "90d", "custom", "week-to-date", "month-to-date"]),
  kind: new Set(["server", "client", "internal", "producer", "consumer"]),
  level: new Set(["debug", "info", "warn", "warning", "error", "critical", "fatal", "ok"]),
  data_source: new Set(["metrics", "logs", "spans", "events", "rum", "ci_pipelines", "ci_tests", "incidents"]),
  language: new Set(["python", "java", "go", "ruby", "php", "node", "nodejs", "javascript", "dotnet", "cpp", "rust"]),
  span_kind: new Set(["server", "client", "internal", "producer", "consumer"]),
  metric_type: new Set(["gauge", "count", "rate", "distribution"]),
};

const TAG_VALUES: Record<string, ReadonlySet<string>> = {
  status: ENUM_VALUES.status as ReadonlySet<string>,
  error: new Set(["true", "false", "1", "0"]),
  kind: ENUM_VALUES.kind as ReadonlySet<string>,
  type: ENUM_VALUES.type as ReadonlySet<string>,
  "span.kind": ENUM_VALUES.kind as ReadonlySet<string>,
  language: ENUM_VALUES.language as ReadonlySet<string>,
};

/** Own-property lookup: a key such as `constructor` must not resolve through the prototype chain. */
function listed(table: Record<string, ReadonlySet<string>>, key: string, value: string): boolean {
  return Object.hasOwn(table, key) && (table[key] as ReadonlySet<string>).has(value.toLowerCase());
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_LIKE = /^https?:\/\//i;

export class Pseudonyms {
  private readonly strings = new Map<string, string>();
  private readonly numbers = new Map<number, number>();
  private readonly emails = new Map<string, string>();

  string(key: string, value: string): string {
    let out = this.strings.get(`${key}\0${value}`);
    if (out === undefined) {
      out = `${key.replace(/[^A-Za-z0-9_.-]/g, "_") || "value"}-${this.strings.size + 1}`;
      this.strings.set(`${key}\0${value}`, out);
    }
    return out;
  }

  number(value: number): number {
    let out = this.numbers.get(value);
    if (out === undefined) {
      out = 1000 + this.numbers.size + 1;
      this.numbers.set(value, out);
    }
    return out;
  }

  email(value: string): string {
    let out = this.emails.get(value);
    if (out === undefined) {
      out = `user-${this.emails.size + 1}@example.invalid`;
      this.emails.set(value, out);
    }
    return out;
  }
}

function isIdentifierKey(key: string): boolean {
  return key === "id" || key.endsWith("_id") || key.endsWith("_ids") || key === "public_id" || key === "sli_id";
}

function sanitizeTag(tag: string, pseudo: Pseudonyms): string {
  const colon = tag.indexOf(":");
  if (colon === -1) {
    return pseudo.string("tag", tag);
  }
  const key = tag.slice(0, colon);
  const value = tag.slice(colon + 1);
  if (isSensitiveKey(key)) {
    return `${key}:${REDACTED}`;
  }
  return listed(TAG_VALUES, key, value) ? tag : `${key}:${pseudo.string(key, value)}`;
}

export function sanitize(input: unknown, pseudo: Pseudonyms = new Pseudonyms()): unknown {
  const walk = (node: unknown, key: string): unknown => {
    if (Array.isArray(node)) {
      return node.map((item) =>
        key === "tags" && typeof item === "string" ? sanitizeTag(item, pseudo) : walk(item, key),
      );
    }
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        if (isSensitiveKey(k) && v !== null && v !== "" && typeof v !== "boolean") {
          out[k] = REDACTED;
        } else if (k === "tags" || k === "tag_names") {
          out[k] = walk(v, "tags");
        } else {
          out[k] = walk(v, k);
        }
      }
      return out;
    }
    if (typeof node === "number") {
      return isIdentifierKey(key) ? pseudo.number(node) : node;
    }
    if (typeof node !== "string") {
      return node;
    }
    if (node.length === 0 || ISO.test(node)) {
      return node;
    }
    if (EMAIL.test(node)) {
      return pseudo.email(node);
    }
    if (URL_LIKE.test(node)) {
      return `https://example.invalid/${pseudo.string("url", node)}`;
    }
    if (listed(ENUM_VALUES, key, node)) {
      return node;
    }
    return pseudo.string(key, node);
  };
  return walk(input, "");
}

/**
 * Last line of defence before a recording is written: the literal credential
 * values, anything shaped like one, an unmasked email or a real hostname fails
 * the write. `secrets` are compared in memory only and never printed.
 */
export function assertClean(serialized: string, secrets: readonly string[]): void {
  for (const secret of secrets) {
    if (secret.length >= 8 && serialized.includes(secret)) {
      throw new Error("a recording contains a credential value; nothing was written");
    }
  }
  if (/\b[0-9a-f]{32,}\b/i.test(serialized.replace(/"(trace_id|span_id|id)":\s*"[^"]*"/g, ""))) {
    throw new Error("a recording contains a long hex string that could be a key; nothing was written");
  }
  const emails = serialized.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  if (emails.some((e) => !e.endsWith("@example.invalid"))) {
    throw new Error("a recording contains an unmasked email; nothing was written");
  }
  if (
    /[a-z0-9-]+\.(?:[a-z0-9-]+\.)*(?:datadoghq\.(?:com|eu)|ddog-gov\.com)\b/i.test(
      serialized.replace(/https:\/\/example\.invalid\/[^"]*/g, ""),
    )
  ) {
    throw new Error("a recording contains an org hostname; nothing was written");
  }
}
