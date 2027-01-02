import { describe, expect, it } from "vitest";
import { assertClean, Pseudonyms, sanitize } from "../scripts/sanitize.js";
import { spanTree } from "../src/commands/traces.js";
import { fixture } from "./helpers.js";

// Intent: a recording made from a real org must keep the response's shape and
// carry nothing that identifies the org, a person or a credential.
describe("recording sanitizer", () => {
  const monitor = {
    id: 8812345,
    name: "Acme checkout latency",
    status: "Alert",
    tags: ["env:prod", "team:payments", "status:error"],
    creator: { handle: "jane.doe@acme.example", name: "Jane Doe" },
    api_key: "0123456789abcdef0123456789abcdef",
    last_triggered_ts: 1766000000,
    url: "https://acme.datadoghq.com/monitors/8812345",
    created: "2026-10-28T12:00:00Z",
  };

  it("keeps Datadog's keys, enums, safe tags, numbers and timestamps", () => {
    const out = sanitize(monitor) as typeof monitor;
    const kept = Object.keys(out).filter((k) => k in monitor);
    expect(kept).toEqual(Object.keys(monitor).filter((k) => k !== "api_key"));
    expect(out.status).toBe("Alert");
    expect(out.tags).toContain("status:error");
    expect(out.last_triggered_ts).toBe(1766000000);
    expect(out.created).toBe("2026-10-28T12:00:00Z");
  });

  it("removes names, emails, ids, urls, tag values and credentials", () => {
    const text = JSON.stringify(sanitize(monitor));
    for (const leaked of ["Acme", "Jane", "acme", "8812345", "payments", "0123456789abcdef"]) {
      expect(text).not.toContain(leaked);
    }
    expect(text).toContain("user-1@example.invalid");
    expect(text).toMatch(/"key-\d+:key-\d+-\d+"/);
    expect(text).toMatch(/"key-\d+":"\[redacted\]"/);
  });

  it("maps the same input to the same placeholder so references still line up", () => {
    const p = new Pseudonyms();
    const a = sanitize({ trace_id: "abc-1", data: { trace_id: "abc-1" } }, p) as {
      trace_id: string;
      data: { trace_id: string };
    };
    expect(a.trace_id).toBe(a.data.trace_id);
    expect(a.trace_id).not.toBe("abc-1");
  });

  it("refuses to write a recording that holds a credential, a hostname or an email", () => {
    const secret = "s3cr3t-value-123";
    expect(() => assertClean(`{"x":"${secret}"}`, [secret])).toThrow(/credential/);
    expect(() => assertClean('{"x":"me@acme.example"}', [])).toThrow(/email/);
    expect(() => assertClean('{"x":"acme.datadoghq.com"}', [])).toThrow(/hostname/);
    expect(() => assertClean('{"x":"user-1@example.invalid"}', [])).not.toThrow();
  });

  // Review of the first version: values that identify an org must not pass as enums.
  it("pseudonymizes env values, operation names and plural id arrays", () => {
    const text = JSON.stringify(
      sanitize({
        env: "acme-customer-prod",
        operation_name: "acme.checkout",
        tags: ["env:acme-customer-prod", "source:acme-svc"],
        monitor_ids: [8812345, 8812346],
      }),
    );
    for (const leaked of ["acme", "8812345", "8812346"]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("refuses regional and uppercase org hostnames", () => {
    expect(() => assertClean('{"x":"acme.us3.datadoghq.com"}', [])).toThrow(/hostname/);
    expect(() => assertClean('{"x":"ACME.DATADOGHQ.COM"}', [])).toThrow(/hostname/);
  });

  // Decision on the review of #63: enum values are kept only from a fixed list.
  it("keeps listed enum values and replaces any other value under an enum key or tag", () => {
    const out = sanitize({
      status: "No Data",
      state: "acme-customer-prod",
      tags: ["status:acme-customer-prod", "status:error", "error:true", "span.kind:server"],
    }) as { status: string; state: string; tags: string[] };
    expect(out.status).toBe("No Data");
    expect(out.state).not.toContain("acme");
    expect(out.tags.slice(1)).toEqual(["status:error", "error:true", "span.kind:server"]);
    expect(out.tags[0]).not.toContain("acme");
  });

  // Found on the first real run: counts per status lost their status names, which statusCounts() reads.
  it("keeps a count's name only when it is a listed value of the key it counts", () => {
    const out = sanitize({
      counts: {
        status: [
          { name: "No Data", count: 7 },
          { name: "acme-custom", count: 1 },
        ],
        tag: [{ name: "error", count: 2 }],
      },
    }) as { counts: Record<string, Array<{ name: string }>> };
    expect(out.counts.status!.map((c) => c.name)).toEqual(["No Data", "name-1"]);
    expect(out.counts.tag![0]!.name).toBe("name-2");
  });

  it("treats keys named like object prototype members as ordinary keys", () => {
    const text = JSON.stringify(sanitize({ constructor: "checkout", tags: ["constructor:checkout", "toString:x"] }));
    expect(text).not.toContain("checkout");
    expect(text).not.toContain("constructor");
  });

  // Review of #63 (major): org-defined attribute names and tag keys must not be copied into a recording.
  it("replaces org-defined attribute names, facets and tag keys, keeping Datadog's own", () => {
    const log = {
      data: [
        {
          id: "AQAAAZLogOne",
          type: "log",
          attributes: {
            status: "error",
            service: "checkout",
            tags: ["env:prod", "acmecorp_cost_center:retail-eu"],
            attributes: {
              http: { status_code: 504 },
              acmecorp_loyalty_tier: "gold",
              "customer.account_manager": "Jane Doe",
            },
          },
        },
      ],
      buckets: [{ by: { "@acmecorp.region_code": "emea-3" }, computes: { c0: 12 } }],
    };
    const out = sanitize(log) as typeof log;
    const text = JSON.stringify(out);
    for (const leaked of ["acmecorp", "loyalty", "account_manager", "cost_center", "region_code", "gold", "emea"]) {
      expect(text).not.toContain(leaked);
    }
    const attrs = out.data[0]!.attributes;
    expect(attrs.attributes.http).toEqual({ status_code: 504 });
    expect(attrs.status).toBe("error");
    expect(attrs.tags[0]).toMatch(/^env:env-\d+$/);
    expect(attrs.tags[1]).toMatch(/^key-\d+:key-\d+-\d+$/);
    expect(Object.keys(attrs.attributes)).toEqual(["http", "key-2", "key-3"]);
  });

  it("maps a key to the same placeholder wherever it appears", () => {
    const out = sanitize({ data: { acme_cart: 1 }, meta: { acme_cart: 2 } }) as Record<string, Record<string, number>>;
    expect(out.data).toEqual({ "key-1": 1 });
    expect(out.meta).toEqual({ "key-1": 2 });
  });

  // Review of #63: a recorded trace must keep its parent-child links.
  it("keeps a trace's span tree when span ids become placeholders", () => {
    const trace = fixture<{ data: Parameters<typeof spanTree>[0] }>("spans-trace.json");
    const out = sanitize(trace) as typeof trace;
    expect(spanTree(out.data).map((r) => r.depth)).toEqual([0, 1, 2]);
    expect(out.data[1]!.attributes!.span_id).not.toBe("2");
  });

  // The --report file reads org values through these rules (review of #63).
  it("keeps only listed values for a report's status names and scopes", () => {
    const pseudo = new Pseudonyms();
    expect(sanitize(["Alert", "OK", "acme-custom"], pseudo, "status")).toEqual(["Alert", "OK", "status-1"]);
    expect(sanitize(["monitors_read", "acme_scope"], pseudo, "scopes")).toEqual(["monitors_read", "scopes-2"]);
    const counts = JSON.stringify(sanitize({ tag: [{ name: "team:acme-payments", count: 3 }] }, pseudo, "counts"));
    expect(counts).not.toContain("acme");
    expect(counts).toContain('"count":3');
  });
});
