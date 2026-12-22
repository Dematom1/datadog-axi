import { isSensitiveKey, REDACTED } from "../src/redact.js";

/**
 * Turns a real Datadog response into a recording that is safe to commit.
 * The aim is to keep the response's shape (keys, nesting, types, enums,
 * array lengths) and drop everything that identifies an org or a person.
 *
 * Policy, by value kind:
 * - keys: kept as they are, because the shape is the point;
 * - sensitive keys (same rule as the seam's redaction): `[redacted]`;
 * - strings under an enum key (status, state, severity, type, ...): kept;
 * - emails: `user-N@example.invalid`; URLs: `https://example.invalid/N`;
 * - ids and other strings: a stable placeholder `<key>-N`, the same input
 *   always maps to the same placeholder so cross-references still line up;
 * - numbers and booleans: kept, except identifier numbers (key `id`, or ending
 *   in `_id`), which map to stable small integers;
 * - timestamps (ISO strings) are kept; they carry no identity.
 */

/** String values under these keys are enums or booleans in disguise, not identity. */
const ENUM_KEYS = new Set([
  "status",
  "overall_state",
  "state",
  "severity",
  "type",
  "classification",
  "monitor_type",
  "sort",
  "order",
  "aggregation",
  "timeframe",
  "kind",
  "level",
  "stat",
  "resolved",
  "visibility",
  "result_type",
  "query_type",
  "data_source",
  "name_type",
  "interval",
  "metric_type",
  "unit_name",
  "language",
  "env",
  "span_kind",
  "operation_name",
  "ingestion_reason",
  "bucket",
  "role",
  "http_status_code",
  "step",
  "code",
]);

/** Tag keys whose values are never identity (status:error, span.kind:server). */
const SAFE_TAG_KEYS = new Set(["status", "error", "kind", "type", "span.kind", "language", "source", "sample", "env"]);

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
  return key === "id" || key.endsWith("_id") || key === "public_id" || key === "sli_id";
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
  return SAFE_TAG_KEYS.has(key) ? tag : `${key}:${pseudo.string(key, value)}`;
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
    if (ENUM_KEYS.has(key) && node.length <= 40 && !/\s{2,}/.test(node)) {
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
    /(?:^|[^A-Za-z0-9.-])[A-Za-z0-9-]+\.(?:datadoghq\.(?:com|eu)|ddog-gov\.com)\b/.test(
      serialized.replace(/https:\/\/example\.invalid\/[^"]*/g, ""),
    )
  ) {
    throw new Error("a recording contains an org hostname; nothing was written");
  }
}
