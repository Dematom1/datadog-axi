import { describe, expect, it } from "vitest";
import { assertClean, Pseudonyms, sanitize } from "../scripts/sanitize.js";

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

  it("keeps keys, enums, safe tags, numbers and timestamps", () => {
    const out = sanitize(monitor) as typeof monitor;
    expect(Object.keys(out)).toEqual(Object.keys(monitor));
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
    expect(text).toContain("team:team-");
  });

  it("maps the same input to the same placeholder so references still line up", () => {
    const p = new Pseudonyms();
    const a = sanitize({ trace_id: "abc-1", other: { trace_id: "abc-1" } }, p) as {
      trace_id: string;
      other: { trace_id: string };
    };
    expect(a.trace_id).toBe(a.other.trace_id);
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

  it("treats keys named like object prototype members as ordinary keys", () => {
    const out = sanitize({ constructor: "checkout", tags: ["constructor:checkout", "toString:x"] }) as {
      constructor: string;
      tags: string[];
    };
    expect(out.constructor).not.toBe("checkout");
    expect(out.tags.join(" ")).not.toContain("checkout");
  });
});
