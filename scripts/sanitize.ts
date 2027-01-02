import { DOMAIN_SCOPES } from "../src/guide.js";
import { isSensitiveKey, REDACTED } from "../src/redact.js";
import { READ_OPERATIONS } from "../src/registry.js";

/**
 * Turns a real Datadog response into a recording that is safe to commit.
 * The aim is to keep the response's shape (keys, nesting, types, enums,
 * array lengths) and drop everything that identifies an org or a person.
 *
 * Policy, by value kind:
 * - keys: kept when Datadog defines them (the fixed key list below), because the
 *   shape is the point; any other key, such as an org's custom attribute, facet
 *   or tag key, becomes `key-N`, and its values are named after the placeholder;
 * - sensitive keys (same rule as the seam's redaction): `[redacted]`;
 * - strings that are on the fixed value list for their key (status, state, severity, type, ...): kept;
 * - emails: `user-N@example.invalid`; URLs: `https://example.invalid/N`;
 * - ids and other strings: a stable placeholder `<key>-N`, the same input
 *   always maps to the same placeholder so cross-references still line up
 *   (a `parent_id` shares `span_id`'s placeholders so trace trees still link,
 *   and a v1 log request's `startAt` shares `id`'s so the log it names is
 *   still the one returned);
 * - trace ids: a short decimal id, valid where datadog-axi takes a trace id,
 *   and a `trace_id:<id>` query names the same placeholder as the spans it
 *   returned;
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
    "cipipeline",
    "citest",
    "incidents_search_results",
    "timeseries_response",
  ]),
  ci_level: new Set(["pipeline", "stage", "job", "step", "custom"]),
  test_level: new Set(["session", "module", "suite", "test"]),
  layout_type: new Set(["ordered", "free"]),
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
  scopes: new Set(DOMAIN_SCOPES.flatMap((d) => d.scopes)),
  operation: new Set(READ_OPERATIONS.map((op) => op.id)),
  classification: new Set(["metric", "forecast", "log", "host", "integration", "composite", "anomaly", "outlier"]),
  draft_status: new Set(["draft", "published"]),
};

const TAG_VALUES: Record<string, ReadonlySet<string>> = {
  status: ENUM_VALUES.status as ReadonlySet<string>,
  error: new Set(["true", "false", "1", "0"]),
  kind: ENUM_VALUES.kind as ReadonlySet<string>,
  type: ENUM_VALUES.type as ReadonlySet<string>,
  "span.kind": ENUM_VALUES.kind as ReadonlySet<string>,
  language: ENUM_VALUES.language as ReadonlySet<string>,
};

/**
 * Object keys that Datadog's API reference defines for the responses and
 * requests verify-org records, plus the recording's own wrapper. An org can
 * name custom attributes, facets, incident fields and request headers anything,
 * so a key off this list is replaced, never copied. Widen it only with a key
 * Datadog documents, never one an org chose.
 */
const DATADOG_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(ENUM_VALUES),
  // recording wrapper and rate-limit headers
  "operation",
  "request",
  "body",
  "response",
  "rateLimitHeaders",
  "x-ratelimit-limit",
  "x-ratelimit-period",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-name",
  // request bodies and query strings
  "filter",
  "query",
  "queries",
  "page",
  "limit",
  "per_page",
  "page[size]",
  "page[number]",
  "page[cursor]",
  "from",
  "to",
  "from_ts",
  "to_ts",
  "compute",
  "group_by",
  "facet",
  "startAt",
  "time",
  "formulas",
  "formula",
  "interval",
  // JSON:API envelope
  "data",
  "id",
  "attributes",
  "relationships",
  "included",
  "links",
  "next",
  "prev",
  "self",
  "last",
  "first",
  "meta",
  "elapsed",
  "request_id",
  "warnings",
  "code",
  "detail",
  "title",
  "errors",
  "after",
  "pagination",
  "next_offset",
  "offset",
  "size",
  // monitors
  "monitors",
  "name",
  "message",
  "tags",
  "tag",
  "creator",
  "handle",
  "email",
  "classification",
  "last_triggered_ts",
  "metrics",
  "notifications",
  "org_id",
  "overall_state_modified",
  "priority",
  "quality_issues",
  "scopes",
  "counts",
  "count",
  "muted",
  "metadata",
  "page_count",
  "total_count",
  "total_filtered_count",
  "options",
  "thresholds",
  "muted_until_ts",
  "scheduling_type",
  "evaluation_window_type",
  "notification_rules",
  "notify_audit",
  "notify_no_data",
  "no_data_timeframe",
  "require_full_window",
  "include_tags",
  "new_host_delay",
  "new_group_delay",
  "evaluation_delay",
  "renotify_interval",
  "escalation_message",
  "silenced",
  "matching_downtimes",
  "critical",
  "warning",
  "ok",
  "created",
  "modified",
  "deleted",
  "multi",
  "url",
  // logs
  "logs",
  "content",
  "host",
  "service",
  "timestamp",
  "nextLogId",
  "buckets",
  "by",
  "computes",
  "c0",
  // spans and their standard attributes
  "custom",
  "start_timestamp",
  "end_timestamp",
  "env",
  "version",
  "ingestion_reason",
  "parent_id",
  "resource_hash",
  "resource_name",
  "retained_by",
  "single_span",
  "span_id",
  "trace_id",
  "duration",
  "error",
  "stack",
  "http",
  "status_code",
  "method",
  "url_details",
  "path",
  "scheme",
  "useragent",
  // incidents
  "incidents",
  "facets",
  "total",
  "archived",
  "case_id",
  "customer_impact_duration",
  "customer_impact_end",
  "customer_impact_scope",
  "customer_impact_start",
  "customer_impacted",
  "detected",
  "fields",
  "value",
  "incident_type_uuid",
  "non_datadog_creator",
  "notification_handles",
  "display_name",
  "public_id",
  "resolved",
  "time_to_detect",
  "time_to_internal_response",
  "time_to_repair",
  "time_to_resolve",
  "visibility",
  "detection_method",
  "root_cause",
  "summary",
  "services",
  "teams",
  "attachments",
  "commander_user",
  "created_by_user",
  "impacts",
  "integrations",
  "last_modified_by_user",
  "responders",
  "user_defined_fields",
  "aggregates",
  "time_from_detect_to_resolve",
  "responder",
  "incident_type",
  "incident_types",
  "created_by",
  "last_modified_by",
  "declared_by",
  "impact",
  "is_test",
  "postmortem",
  "has_follow_ups",
  "users",
  // SLOs
  "description",
  "target",
  "target_display",
  "warning_display",
  "type_id",
  "numerator",
  "denominator",
  "monitor_ids",
  "monitor_tags",
  "groups",
  "group",
  "created_at",
  "modified_at",
  "sli_specification",
  "target_threshold",
  "warning_threshold",
  "overall",
  "error_budget_remaining",
  "history",
  "monitor_modified",
  "monitor_type",
  "precision",
  "preview",
  "sli_value",
  "span_precision",
  "uptime",
  "series",
  "res_type",
  "resp_version",
  "times",
  "values",
  "sum",
  "aggr",
  "expression",
  "metric",
  "query_index",
  "scope",
  "unit",
  "7d",
  "30d",
  "90d",
  // synthetics
  "tests",
  "subtype",
  "locations",
  "monitor_id",
  "config",
  "results",
  "check_time",
  "check_version",
  "probe_dc",
  "result_id",
  "result",
  "passed",
  "timings",
  "failure",
  "errorMessage",
  "tick_every",
  "assertions",
  "last_timestamp_fetched",
  // application keys
  "last4",
  "last_used_at",
  "owned_by",
  // metrics timeseries
  "group_tags",
  "family",
  "plural",
  "scale_factor",
  "short_name",
  // dashboards
  "author_handle",
  "author_name",
  "is_read_only",
  "widgets",
  "definition",
  "requests",
  "q",
  "display_type",
  "response_format",
  "show_legend",
  "legend_layout",
  "legend_columns",
  "title_size",
  "title_align",
  "style",
  "palette",
  "line_type",
  "line_width",
  "layout",
  "x",
  "y",
  "width",
  "height",
  "template_variables",
  "default",
  "defaults",
  "available_values",
  "prefix",
  "notify_list",
  "reflow_type",
  "restricted_roles",
  "text",
  "autoscale",
  "custom_links",
  "background_color",
  "font_size",
  "text_align",
  "show_tick",
  "tick_edge",
  "tick_pos",
  "yaxis",
  "conditional_formats",
  "comparator",
  // CI Visibility events
  "ci",
  "pipeline",
  "provider",
  "git",
  "branch",
  "commit",
  "sha",
  "repository_url",
  "test",
  "suite",
  "is_flaky",
  "start",
  "ci.status",
  "ci.pipeline.name",
  "ci.pipeline.url",
  "ci.provider.name",
  "git.branch",
  "test.name",
  "test.status",
  "test.suite",
  "test.service",
  "test.is_flaky",
]);

/**
 * Tag keys Datadog itself defines (unified service tagging and the tags its
 * tracers and integrations set). Any other tag key becomes a placeholder.
 */
const DATADOG_TAG_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(TAG_VALUES),
  "env",
  "service",
  "version",
  "host",
  "source",
  "region",
  "availability-zone",
  "operation_name",
  "resource_name",
  "http.method",
  "http.status_code",
]);

/** Keys whose values name the same thing as another key's, so they share placeholders. */
const SAME_PLACEHOLDERS: Record<string, string> = { parent_id: "span_id", startAt: "id" };

/** The whole query of a trace lookup, as verify-org and `traces view` send it. */
const TRACE_QUERY = /^trace_id:(\S+)$/;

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
  private readonly keys = new Map<string, string>();
  private readonly traceIds = new Map<string, string>();

  /** A key Datadog defines stays; any other maps to a stable `key-N`. */
  key(name: string, known: ReadonlySet<string> = DATADOG_KEYS): string {
    if (known.has(name)) {
      return name;
    }
    let out = this.keys.get(name);
    if (out === undefined) {
      out = `key-${this.keys.size + 1}`;
      this.keys.set(name, out);
    }
    return out;
  }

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

  /**
   * Decimal digits, which `traces view` accepts. Kept well under 32 digits:
   * assertClean refuses a run of 32 or more hex-range characters outside an id field.
   */
  traceId(value: string): string {
    let out = this.traceIds.get(value);
    if (out === undefined) {
      out = String(1_000_000_000 + this.traceIds.size + 1);
      this.traceIds.set(value, out);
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
  const safe = pseudo.key(key, DATADOG_TAG_KEYS);
  if (isSensitiveKey(key)) {
    return `${safe}:${REDACTED}`;
  }
  return listed(TAG_VALUES, key, value) ? tag : `${safe}:${pseudo.string(safe, value)}`;
}

/**
 * Sanitizes `input` as if it sat under `key`. Decisions (enum lists, identifier
 * numbers, sensitive keys) read the original key; anything written out uses the
 * key's safe name, so an org-defined key never reaches a placeholder either.
 */
export function sanitize(input: unknown, pseudo: Pseudonyms = new Pseudonyms(), key = ""): unknown {
  const walk = (node: unknown, key: string): unknown => {
    if (Array.isArray(node)) {
      return node.map((item) =>
        key === "tags" && typeof item === "string" ? sanitizeTag(item, pseudo) : walk(item, key),
      );
    }
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        const safe = pseudo.key(k);
        if (isSensitiveKey(k) && v !== null && v !== "" && typeof v !== "boolean") {
          out[safe] = REDACTED;
        } else if (k === "name" && typeof v === "string" && listed(ENUM_VALUES, key, v)) {
          // A count per status is {name: "No Data", count}: the name is a value of the key the list sits under.
          out[safe] = v;
        } else if (k === "tags" || k === "tag_names") {
          out[safe] = walk(v, "tags");
        } else {
          out[safe] = walk(v, k);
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
    if (key === "trace_id") {
      return pseudo.traceId(node);
    }
    const lookup = key === "query" ? TRACE_QUERY.exec(node) : null;
    if (lookup !== null) {
      return `trace_id:${pseudo.traceId(lookup[1] as string)}`;
    }
    return pseudo.string(
      Object.hasOwn(SAME_PLACEHOLDERS, key) ? (SAME_PLACEHOLDERS[key] as string) : pseudo.key(key),
      node,
    );
  };
  return walk(input, key);
}

/** Raised by `assertClean`; its message names only the kind of leak, never the value. */
export class UnsafeOutputError extends Error {
  override name = "UnsafeOutputError";
}

/**
 * Last line of defence before a recording is written: the literal credential
 * values, anything shaped like one, an unmasked email or a real hostname fails
 * the write. `secrets` are compared in memory only and never printed.
 */
export function assertClean(serialized: string, secrets: readonly string[]): void {
  for (const secret of secrets) {
    if (secret.length >= 8 && serialized.includes(secret)) {
      throw new UnsafeOutputError("a recording contains a credential value; nothing was written");
    }
  }
  if (/\b[0-9a-f]{32,}\b/i.test(serialized.replace(/"(trace_id|span_id|id)":\s*"[^"]*"/g, ""))) {
    throw new UnsafeOutputError("a recording contains a long hex string that could be a key; nothing was written");
  }
  const emails = serialized.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  if (emails.some((e) => !e.endsWith("@example.invalid"))) {
    throw new UnsafeOutputError("a recording contains an unmasked email; nothing was written");
  }
  if (
    /[a-z0-9-]+\.(?:[a-z0-9-]+\.)*(?:datadoghq\.(?:com|eu)|ddog-gov\.com)\b/i.test(
      serialized.replace(/https:\/\/example\.invalid\/[^"]*/g, ""),
    )
  ) {
    throw new UnsafeOutputError("a recording contains an org hostname; nothing was written");
  }
}
