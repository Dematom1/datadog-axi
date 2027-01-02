import { appendFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { AxiError } from "axi-sdk-js";
import {
  buildMonitorQuery,
  sortProblemsFirst,
  statusCounts,
  type MonitorSearchResponse,
} from "../src/commands/monitors.js";
import { incidentField } from "../src/commands/incidents.js";
import { severityPlacement } from "./incident-fields.js";
import { judgeStatusOr } from "./status-or.js";
import { isError } from "../src/commands/traces.js";
import { DOMAIN_SCOPES } from "../src/guide.js";
import { createRegistry } from "../src/registry.js";
import { Seam, type CallInput, type FetchLike } from "../src/seam.js";
import { apiBaseUrl, normalizeSite } from "../src/sites.js";
import type { Target } from "../src/target.js";
import { isoUtc } from "../src/time.js";
import { MANIFEST, PreviousSetMovedError, writeRecordingSet, type Recording } from "./recordings.js";
import { assertClean, Pseudonyms, sanitize, UnsafeOutputError } from "./sanitize.js";
import { openReport, parseVerifyArgs, VerifyArgsError } from "./verify-args.js";

/**
 * Read-only check of datadog-axi's assumptions against a real org: the
 * lists in the README's "Verified" and "Not yet verified against a real org"
 * sections, at least one check per item. Credentials come only from the environment (`DD_API_KEY`,
 * `DD_APP_KEY`, `DD_SITE`), never argv. Every call goes through the seam, so
 * only registered read operations can run; the POST-based ones are searches.
 *
 *   node dist/scripts/verify-org.js            print the verdicts
 *   node dist/scripts/verify-org.js --record   also replace test/recordings with this run's sanitized recordings
 *   node dist/scripts/verify-org.js --report <file>   also append the verdicts to a file (for runs whose stdout is not shown)
 *
 * The recordings folder only ever holds one completed run's files, listed in
 * its manifest (see recordings.ts); the report file must lie outside it.
 *
 * A verdict's evidence is fixed wording and counts; anything the org returned
 * goes in `observed`, which passes through the recording sanitizer before it
 * is printed or reported, so the report carries no org-defined names either.
 *
 * Exit code: 0 when no check differs, 1 when one does, 2 when the run cannot
 * start (bad arguments, keys or site, or a report file that cannot be opened
 * or is a recording), 3 when a requested report or recording could not be
 * written; the verdicts are printed in every case but 2.
 */

type Verdict = "confirmed" | "differs" | "skipped";
interface Check {
  id: string;
  claim: string;
  verdict: Verdict;
  evidence: string;
  /** Values the org returned: a label, the value, and the key whose sanitizer rules apply (default: the label). */
  observed?: Observed[];
}
type Observed = [label: string, value: unknown, key?: string];

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const recordingsDir = join(root, "test", "recordings");
let RECORD: boolean;
let reportPath: string | undefined;
try {
  ({ record: RECORD, report: reportPath } = parseVerifyArgs(process.argv.slice(2), recordingsDir));
} catch (error) {
  if (!(error instanceof VerifyArgsError)) {
    throw error;
  }
  console.error(error.message);
  process.exit(2);
}

const apiKey = process.env.DD_API_KEY?.trim() ?? "";
const appKey = (process.env.DD_APP_KEY ?? process.env.DD_APPLICATION_KEY ?? "").trim();
if (apiKey === "" || appKey === "") {
  console.error("DD_API_KEY and DD_APP_KEY must be set in the environment (read-scoped keys).");
  process.exit(2);
}
let site: string;
try {
  site = normalizeSite(process.env.DD_SITE?.trim() || "datadoghq.com");
} catch (error) {
  console.error(error instanceof Error ? error.message : "DD_SITE is not a valid Datadog site");
  process.exit(2);
}
// Opened before any request, and written through this descriptor alone; see openReport.
let reportFd: number | undefined;
try {
  reportFd = reportPath === undefined ? undefined : openReport(reportPath, recordingsDir);
} catch (error) {
  if (!(error instanceof VerifyArgsError)) {
    throw error;
  }
  console.error(error.message);
  process.exit(2);
}

const target: Target = {
  org: "env",
  site,
  source: "env",
  credentials: "env",
  explicit: false,
  auth: { kind: "keys", apiKey, appKey },
};

const recordings = new Map<string, Recording>();
let lastHeaders: Record<string, string> = {};

// The seam owns the HTTP call; this wrapper only watches the response headers.
const watchingFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, init);
  lastHeaders = {};
  response.headers.forEach((value, name) => {
    if (name.toLowerCase().startsWith("x-ratelimit")) {
      lastHeaders[name.toLowerCase()] = value;
    }
  });
  return response;
};

const seam = new Seam({
  target,
  registry: createRegistry(),
  writable: [],
  fetch: watchingFetch,
  baseUrl: apiBaseUrl(site),
});

const checks: Check[] = [];
const record = (id: string, v: Verdict, claim: string, evidence: string, observed?: Observed[]) =>
  checks.push({ id, claim, verdict: v, evidence, observed });

async function call<T = unknown>(
  operation: string,
  input: CallInput = {},
  save?: string,
): Promise<{ data: T; headers: Record<string, string> } | { error: string; status?: string }> {
  try {
    const { data } = await seam.call<T>(operation, input);
    const headers = lastHeaders;
    if (save !== undefined) {
      recordings.set(save, {
        operation,
        request: { query: input.query, body: input.body },
        rateLimitHeaders: headers,
        response: data,
      });
    }
    return { data, headers };
  } catch (error) {
    const code = error instanceof AxiError ? error.code : "UNKNOWN";
    return { error: `${operation}: ${code}`, status: code };
  }
}

const now = Date.now();
const window = (ms: number) => ({ from: isoUtc(now - ms), to: isoUtc(now) });
const HOUR = 3_600_000;
/** Tried in turn until one holds data, so a quiet org is still checked; the last is Datadog's default retention for logs and spans. */
const WINDOWS = [HOUR, 24 * HOUR, 15 * 24 * HOUR];
const WIDEST = "15 days";

/** Runs `search` over each window in turn and stops at the first that returns an event or fails. */
async function firstWithData<E>(
  search: (w: { from: string; to: string }) => ReturnType<typeof call<{ data?: E[] }>>,
): Promise<{ error: string } | { w: { from: string; to: string }; events: E[] }> {
  let last = { w: window(HOUR), events: [] as E[] };
  for (const ms of WINDOWS) {
    const w = window(ms);
    const r = await search(w);
    if ("error" in r) {
      return { error: r.error };
    }
    last = { w, events: r.data.data ?? [] };
    if (last.events.length > 0) {
      break;
    }
  }
  return last;
}
const SEVERITY = ["alert", "warn", "no data", "unknown", "ok", "ignored", "skipped"];
const rank = (s?: string) => {
  const i = SEVERITY.indexOf((s ?? "unknown").toLowerCase());
  return i === -1 ? SEVERITY.length : i;
};

async function monitors(): Promise<void> {
  const query = buildMonitorQuery(undefined, ["alert", "no_data"], []);
  const r = await call<MonitorSearchResponse>("monitors.search", { query: { query, per_page: 20 } }, "monitor-search");
  if ("error" in r) {
    record("monitor-status-or", "skipped", `search ${query}`, r.error);
  } else {
    const statuses = [...new Set(r.data.monitors.map((m) => m.status))];
    const bad = r.data.monitors.filter((m) => !["alert", "no data"].includes((m.status ?? "").toLowerCase()));
    // A search that ignored the query would also return only matching monitors in an org whose
    // monitors all match, so each OR is compared with its single statuses, and one must exclude some.
    const totals: Record<string, number | undefined> = {};
    const searches: Record<string, string[]> = {
      alert: ["alert"],
      noData: ["no_data"],
      ok: ["ok"],
      alertOrNoData: ["alert", "no_data"],
      alertOrOk: ["alert", "ok"],
      every: [],
    };
    for (const [name, wanted] of Object.entries(searches)) {
      const q = buildMonitorQuery(undefined, wanted, []);
      const t = await call<MonitorSearchResponse>("monitors.search", { query: { query: q || undefined, per_page: 1 } });
      totals[name] = "error" in t ? undefined : t.data.metadata?.total_count;
    }
    const { verdict, evidence } = judgeStatusOr(totals);
    record(
      "monitor-status-or",
      bad.length > 0 ? "differs" : verdict,
      `monitor search ORs statuses in ${query}`,
      evidence,
      [["status", statuses]],
    );
  }

  const all = await call<MonitorSearchResponse>("monitors.search", { query: { per_page: 1 } }, "monitor-counts");
  if ("error" in all) {
    record("monitor-counts", "skipped", "counts shape", all.error);
  } else {
    const entries = all.data.counts?.status;
    const wellShaped =
      Array.isArray(entries) && entries.every((e) => typeof e.name === "string" && typeof e.count === "number");
    record(
      "monitor-counts",
      wellShaped ? "confirmed" : "differs",
      "counts.status is [{name, count}]",
      wellShaped ? `${entries.length} status names` : "counts as returned",
      wellShaped
        ? [
            ["names", entries.map((e) => e.name), "status"],
            ["statusCounts() keys", Object.keys(statusCounts(all.data)), "status"],
          ]
        : [["counts", all.data.counts]],
    );
  }

  const monitorId = "error" in all ? undefined : all.data.monitors[0]?.id;
  if (monitorId !== undefined) {
    await call("monitors.get", { params: { monitor_id: String(monitorId) } }, "monitor-get");
  }

  const pages: Array<string | undefined> = [];
  for (const page of [0, 1, 2]) {
    const p = await call<MonitorSearchResponse>("monitors.search", {
      query: { per_page: 5, page, sort: "status,asc" },
    });
    if ("error" in p) {
      record("monitor-sort-across-pages", "skipped", "sort=status,asc", p.error);
      return;
    }
    pages.push(...p.data.monitors.map((m) => m.status));
  }
  const ranks = pages.map(rank);
  const monotone = ranks.every((v, i) => i === 0 || (ranks[i - 1] as number) <= v);
  const sortedLocally = sortProblemsFirst(pages.map((status) => ({ status }))).map((m) => m.status);
  record(
    "monitor-sort-across-pages",
    // Monitors that all share one status are in order whatever the sort does.
    pages.length < 6 || new Set(ranks).size < 2 ? "skipped" : monotone ? "confirmed" : "differs",
    "sort=status,asc puts alerting and no-data monitors first across pages",
    new Set(ranks).size < 2
      ? `${pages.length} monitors with ${new Set(ranks).size} distinct status, too few to show an order`
      : `status order over 3 pages of 5, ${monotone ? "in CLI severity order" : "not in CLI severity order, which would be"}`,
    monotone
      ? [["status", pages]]
      : [
          ["status", pages],
          ["severity order", sortedLocally, "status"],
        ],
  );
}

async function logs(): Promise<void> {
  const s = await firstWithData<{ id?: string }>((w) =>
    call(
      "logs.search",
      { body: { filter: { query: "*", from: w.from, to: w.to }, page: { limit: 3 }, sort: "-timestamp" } },
      "logs-search",
    ),
  );
  const id = "error" in s ? undefined : s.events[0]?.id;
  if ("error" in s || id === undefined) {
    record(
      "logs-view-startat",
      "skipped",
      "logs view through v1 startAt",
      "error" in s ? s.error : `no logs in the last ${WIDEST}`,
    );
    return;
  }
  const { w } = s;
  const v = await call<{ logs?: Array<{ id?: string }> }>(
    "logs.list_v1",
    { body: { query: "*", time: { from: w.from, to: w.to }, startAt: id, limit: 1, sort: "desc" } },
    "logs-list-v1",
  );
  if ("error" in v) {
    record("logs-view-startat", "differs", "logs view through v1 startAt", v.error);
    return;
  }
  const first = v.data.logs?.[0]?.id;
  record(
    "logs-view-startat",
    first === id ? "confirmed" : "differs",
    "v1 list with startAt=<event id> returns that event first",
    first === id
      ? "the first log returned had the requested id"
      : `asked for an id from logs.search; got ${first === undefined ? "no log" : "a different id"} (v2 ids may not be v1 ids)`,
  );
  await call(
    "logs.aggregate",
    {
      body: {
        filter: { query: "*", from: w.from, to: w.to },
        compute: [{ aggregation: "count" }],
        group_by: [{ facet: "service", limit: 3 }],
      },
    },
    "logs-aggregate",
  );
}

async function spans(): Promise<void> {
  const search = (query: string, limit: number, sort: string, w: { from: string; to: string }): CallInput => ({
    body: {
      data: {
        type: "search_request",
        attributes: { filter: { query, from: w.from, to: w.to }, page: { limit }, sort },
      },
    },
  });
  const errors = await firstWithData<{
    attributes?: Parameters<typeof isError>[0] & { trace_id?: string; status?: string; tags?: string[] };
  }>((w) => call("spans.search", search("status:error", 20, "-timestamp", w), "spans-error"));
  if ("error" in errors || errors.events.length === 0) {
    record(
      "span-error-markers",
      "skipped",
      "how span errors are marked",
      "error" in errors ? errors.error : `no error spans in the last ${WIDEST}`,
    );
  } else {
    const spans = errors.events;
    const flagged = spans.filter((s) => isError(s.attributes)).length;
    const markers = new Set<string>();
    for (const s of spans) {
      const a = s.attributes ?? {};
      if (a.status === "error") markers.add("status");
      if ((a.tags ?? []).includes("status:error")) markers.add("tags");
      const err = a as { custom?: { error?: unknown }; attributes?: { error?: unknown } };
      if (err.custom?.error !== undefined) markers.add("custom.error");
      if (err.attributes?.error !== undefined) markers.add("attributes.error");
    }
    record(
      "span-error-markers",
      flagged === spans.length ? "confirmed" : "differs",
      "isError() recognises every span that status:error returns",
      `${flagged} of ${spans.length} flagged; markers seen: ${[...markers].join(", ") || "none"}`,
    );
  }

  const any = await firstWithData<{ attributes?: { trace_id?: string } }>((w) =>
    call("spans.search", search("*", 1, "-timestamp", w)),
  );
  const traceId = "error" in any ? undefined : any.events[0]?.attributes?.trace_id;
  if ("error" in any || traceId === undefined) {
    record(
      "trace-by-id",
      "skipped",
      "trace_id: search returns the trace",
      "error" in any ? any.error : `no spans in the last ${WIDEST}`,
    );
    return;
  }
  const trace = await call<{ data?: Array<{ attributes?: { trace_id?: string } }> }>(
    "spans.search",
    search(`trace_id:${traceId}`, 1000, "timestamp", any.w),
    "spans-trace",
  );
  if ("error" in trace) {
    record("trace-by-id", "differs", "trace_id: search returns the trace", trace.error);
    return;
  }
  const rows = trace.data.data ?? [];
  const same = rows.every((s) => s.attributes?.trace_id === traceId);
  record(
    "trace-by-id",
    rows.length > 0 && same ? "confirmed" : "differs",
    "trace_id:<id> search returns only that trace's spans",
    `${rows.length} spans, all one trace: ${same}`,
  );
}

async function incidents(): Promise<void> {
  const r = await call<{
    data?: { attributes?: { incidents?: Array<{ data?: { attributes?: Record<string, unknown> } }> } };
  }>(
    "incidents.search",
    { query: { query: "state:(active OR stable OR resolved)", "page[size]": 5 } },
    "incidents-search",
  );
  if ("error" in r) {
    record("incident-fields", "skipped", "incident state/severity placement", r.error);
    return;
  }
  const items = r.data.data?.attributes?.incidents ?? [];
  if (items.length === 0) {
    record("incident-fields", "skipped", "incident state/severity placement", "no incidents in the org");
    return;
  }
  const attrs = items.map((i) => i.data?.attributes ?? {});
  const resolved = attrs.filter((a) => incidentField(a as never, "state") !== null).length;
  const top = attrs.filter((a) => typeof a.state === "string").length;
  record(
    "incident-state",
    resolved === attrs.length ? "confirmed" : "differs",
    "incidentField() finds state on every incident",
    `${resolved} of ${attrs.length} resolved; state at top level on ${top}, under fields on ${attrs.length - top}`,
  );
  const sev = severityPlacement(attrs);
  record(
    "incident-severity",
    sev.sampled === 0 ? "skipped" : sev.resolved === sev.sampled ? "confirmed" : "differs",
    "incidentField() finds severity wherever an incident carries one",
    sev.sampled === 0
      ? "no incident carried a severity"
      : `${sev.resolved} of ${sev.sampled} resolved; severity at top level on ${sev.topLevel}, under fields on ${sev.sampled - sev.topLevel}`,
  );
}

async function slos(): Promise<void> {
  const list = await call<{ data?: Array<{ id?: string }> }>("slos.list", { query: { limit: 1 } }, "slo-list");
  const id = "error" in list ? undefined : list.data.data?.[0]?.id;
  if (id === undefined) {
    record(
      "slo-history",
      "skipped",
      "SLO history error_budget_remaining",
      "error" in list ? list.error : "no SLOs in the org",
    );
    return;
  }
  await call("slos.get", { params: { slo_id: id } }, "slo-get");
  const to = Math.floor(now / 1000);
  const h = await call<{ data?: { overall?: { error_budget_remaining?: unknown } } }>(
    "slos.history",
    { params: { slo_id: id }, query: { from_ts: to - 7 * 86400, to_ts: to } },
    "slo-history",
  );
  if ("error" in h) {
    record("slo-history", "skipped", "SLO history error_budget_remaining", h.error);
    return;
  }
  const budget = h.data.data?.overall?.error_budget_remaining;
  const ok =
    budget === undefined ||
    budget === null ||
    (typeof budget === "object" && Object.values(budget).every((v) => typeof v === "number"));
  record(
    "slo-history",
    ok ? "confirmed" : "differs",
    "data.overall.error_budget_remaining is absent or {target: number}",
    `error_budget_remaining: ${budget === undefined ? "absent" : budget === null ? "null" : typeof budget}`,
    budget !== null && typeof budget === "object" ? [["timeframes", Object.keys(budget), "timeframe"]] : undefined,
  );
}

async function synthetics(): Promise<void> {
  const list = await call<{ tests?: Array<{ public_id?: string; type?: string }> }>(
    "synthetics.list",
    { query: { page_size: 20 } },
    "synthetics-list",
  );
  const test = "error" in list ? undefined : list.data.tests?.[0];
  if (!test?.public_id) {
    record(
      "synthetic-results",
      "skipped",
      "synthetic result shapes",
      "error" in list ? list.error : "no synthetic tests",
    );
    return;
  }
  const op = test.type === "browser" ? "synthetics.browser_results" : "synthetics.api_results";
  const r = await call<{ results?: Array<{ result?: unknown; status?: unknown }> }>(
    op,
    { params: { public_id: test.public_id } },
    "synthetics-results",
  );
  if ("error" in r) {
    record("synthetic-results", "skipped", "synthetic result shapes", r.error);
    return;
  }
  const results = r.data.results ?? [];
  const typed = results.filter(
    (x) => typeof x.status === "number" && x.result !== null && typeof x.result === "object",
  ).length;
  record(
    "synthetic-results",
    results.length === 0 ? "skipped" : typed === results.length ? "confirmed" : "differs",
    "results carry numeric status and a result object",
    `${typed} of ${results.length} results`,
  );
}

async function platform(): Promise<void> {
  const keys = await call<{ data?: Array<{ attributes?: { last4?: string; scopes?: string[] | null } }> }>(
    "auth.current_user_app_keys",
    { query: { "page[size]": 100 } },
    "app-keys",
  );
  if ("error" in keys) {
    record("doctor-scopes", "skipped", "scope names behind the write-capability check", keys.error);
  } else {
    const mine = (keys.data.data ?? []).find((k) => k.attributes?.last4 === appKey.slice(-4));
    const scopes = mine?.attributes?.scopes;
    const known = new Set<string>(DOMAIN_SCOPES.flatMap((d) => d.scopes));
    if (!mine) {
      record(
        "doctor-scopes",
        "skipped",
        "scope names behind the write-capability check",
        "the key in use is not one of this user's application keys",
      );
    } else if (!Array.isArray(scopes) || scopes.length === 0) {
      record(
        "doctor-scopes",
        "skipped",
        "scope names behind the write-capability check",
        "the key is unscoped (scopes empty)",
      );
    } else {
      const unknown = scopes.filter((s) => !known.has(s));
      record(
        "doctor-scopes",
        unknown.length === 0 ? "confirmed" : "differs",
        "every scope on a read-scoped key is one datadog-axi's setup guide names",
        `${scopes.length} scopes, ${unknown.length} not in the guide`,
        unknown.length > 0 ? [["not in the guide", unknown, "scopes"]] : undefined,
      );
    }
  }

  const probe = await call("monitors.search", { query: { per_page: 1 } });
  const names = "error" in probe ? [] : Object.keys(probe.headers);
  const expected = ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "x-ratelimit-name"];
  record(
    "rate-limit-headers",
    "error" in probe ? "skipped" : expected.every((h) => names.includes(h)) ? "confirmed" : "differs",
    "responses carry x-ratelimit-limit, -remaining, -reset and -name",
    "error" in probe
      ? probe.error
      : `headers seen: ${expected.filter((h) => names.includes(h)).join(", ") || "none"}; ${names.filter((h) => !expected.includes(h)).length} others`,
  );

  const w = window(60_000);
  // A metric the org reports, so the recording holds a series; the Agent's own when none can be listed.
  const active = await call<{ metrics?: string[] }>("metrics.active", {
    query: { from: Math.floor((now - HOUR) / 1000) },
  });
  const metric = ("error" in active ? undefined : active.data.metrics?.[0]) ?? "datadog.agent.running";
  const reads: Array<[string, string, CallInput]> = [
    ["logs.search", "logs", { body: { filter: { query: "*", from: w.from, to: w.to }, page: { limit: 1 } } }],
    [
      "metrics.timeseries",
      "metrics",
      {
        body: {
          data: {
            type: "timeseries_request",
            attributes: {
              from: now - HOUR,
              to: now,
              queries: [{ data_source: "metrics", query: `avg:${metric}{*}`, name: "a" }],
            },
          },
        },
      },
    ],
    ["ci.pipelines.search", "ci", { body: { filter: { from: w.from, to: w.to }, page: { limit: 1 } } }],
  ];
  const outcomes: string[] = [];
  const failures: string[] = [];
  let denied = false;
  for (const [op, domain, input] of reads) {
    const r = await call(op, input, op === "metrics.timeseries" ? "metrics-timeseries" : undefined);
    outcomes.push(`${domain}: ${"error" in r ? r.status : "ok"}`);
    if ("error" in r) {
      failures.push(domain);
      denied = denied || r.status === "FORBIDDEN" || r.status === "AUTH_REQUIRED";
    }
  }
  record(
    "post-reads-permission",
    denied ? "differs" : failures.length > 0 ? "skipped" : "confirmed",
    "POST-based reads work with the read scopes the setup guide names",
    outcomes.join("; "),
  );
}

/** Responses no claim above reads, recorded because a fixture stands in for each. */
async function fixturesOnly(): Promise<void> {
  const list = await call<{ dashboards?: Array<{ id?: string }> }>("dashboards.list", { query: { count: 1 } });
  const id = "error" in list ? undefined : list.data.dashboards?.[0]?.id;
  if (id !== undefined) {
    await call("dashboards.get", { params: { dashboard_id: id } }, "dashboard-get");
  }

  for (const kind of ["pipelines", "tests"] as const) {
    const level = kind === "pipelines" ? "ci_level:pipeline" : "test_level:test";
    const found = await firstWithData((w) =>
      call(
        `ci.${kind}.search`,
        { body: { filter: { query: level, from: w.from, to: w.to }, sort: "-timestamp", page: { limit: 3 } } },
        `ci-${kind}-search`,
      ),
    );
    if (!("error" in found)) {
      await call(
        `ci.${kind}.aggregate`,
        {
          body: {
            filter: { query: level, from: found.w.from, to: found.w.to },
            compute: [{ aggregation: "count", type: "total" }],
          },
        },
        `ci-${kind}-aggregate`,
      );
    }
  }
}

/** The recordings test/fixtures needs; one that is absent or holds no items leaves its fixture hand-written. */
const FIXTURE_RECORDINGS = [
  "monitor-search",
  "monitor-get",
  "logs-search",
  "logs-list-v1",
  "logs-aggregate",
  "metrics-timeseries",
  "spans-trace",
  "incidents-search",
  "slo-get",
  "slo-history",
  "dashboard-get",
  "ci-pipelines-search",
  "ci-pipelines-aggregate",
  "ci-tests-search",
  "ci-tests-aggregate",
];

/** True when a list or search response carries no items, so it shows no item's shape. */
function holdsNothing(response: unknown): boolean {
  const r = response as {
    data?: unknown;
    monitors?: unknown;
    logs?: unknown;
  } | null;
  const data = r?.data as { buckets?: unknown; attributes?: { incidents?: unknown; series?: unknown } } | undefined;
  return [r?.monitors, r?.logs, r?.data, data?.buckets, data?.attributes?.incidents, data?.attributes?.series].some(
    (list) => Array.isArray(list) && list.length === 0,
  );
}

function coverage(): void {
  const missing = FIXTURE_RECORDINGS.filter((name) => {
    const recording = recordings.get(name);
    return recording === undefined || holdsNothing(recording.response);
  });
  record(
    "fixture-coverage",
    missing.length === 0 ? "confirmed" : "skipped",
    "this run read a response with items for every fixture",
    missing.length === 0 ? `${FIXTURE_RECORDINGS.length} responses` : `not read, or empty: ${missing.join(", ")}`,
  );
}

/**
 * An exception's message can quote response text (JSON.parse does), so only
 * its class reaches the verdict; the message goes to stderr, never the report.
 */
function errorKind(error: unknown): string {
  if (error instanceof UnsafeOutputError) {
    return error.message;
  }
  console.error(error);
  return error instanceof Error ? `${error.name} (details on stderr)` : "failed";
}

for (const step of [monitors, logs, spans, incidents, slos, synthetics, platform, fixturesOnly]) {
  try {
    await step();
  } catch (error) {
    record(step.name, "skipped", `${step.name} step`, errorKind(error));
  }
}

coverage();

// One mapping for recordings and report, so a placeholder means the same value in both.
const pseudo = new Pseudonyms();
let reportFailed = false;
const emit = (text: string) => {
  let safe = text;
  try {
    assertClean(text, [apiKey, appKey]);
  } catch (error) {
    safe = `line withheld: ${errorKind(error)}`;
  }
  console.log(safe);
  if (reportFd !== undefined && !reportFailed) {
    try {
      appendFileSync(reportFd, `${safe}\n`);
    } catch (error) {
      // Said once, on stderr; the verdicts still print, and the run exits 3.
      reportFailed = true;
      console.error(`could not append to the --report file: ${errorKind(error)}`);
    }
  }
};

let recordingFailed = false;
if (RECORD) {
  try {
    // Every file is sanitized and checked before any is written, so a refusal writes nothing.
    const files = new Map<string, string>();
    for (const [name, rec] of recordings) {
      const clean = JSON.stringify(sanitize(rec, pseudo), null, 2) + "\n";
      assertClean(clean, [apiKey, appKey]);
      files.set(name, clean);
    }
    const { manifest, leftover } = writeRecordingSet(recordingsDir, files);
    emit(
      `wrote ${files.size} recordings to ${relative(root, recordingsDir)}, listed in ${MANIFEST} as run ${manifest.run}`,
    );
    if (leftover !== undefined) {
      emit(`the previous recordings could not be removed from ${relative(root, leftover)}; delete that folder`);
    }
  } catch (error) {
    recordingFailed = true;
    if (error instanceof PreviousSetMovedError) {
      emit(
        `recording failed, and the previous recordings could not be put back; they are in ${relative(root, error.retired)}: ${errorKind(error.cause)}`,
      );
    } else {
      emit(`recording failed, the previous recordings are unchanged: ${errorKind(error)}`);
    }
  }
}

for (const c of checks) {
  const observed = (c.observed ?? []).map(
    ([label, value, key = label]) => `; ${label} ${JSON.stringify(sanitize(value, pseudo, key))}`,
  );
  emit(`${c.verdict.padEnd(9)} ${c.id}: ${c.claim}\n          ${c.evidence}${observed.join("")}`);
}
process.exit(recordingFailed || reportFailed ? 3 : checks.some((c) => c.verdict === "differs") ? 1 : 0);
