import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MANIFEST,
  readRecordingSet,
  RecordingSetError,
  writeRecordingSet,
  type Recording,
} from "../scripts/recordings.js";
import { assertClean, Pseudonyms, sanitize } from "../scripts/sanitize.js";
import { ENV_KEYS, fakeFetch, fixture, makeRuntime, run } from "./helpers.js";

const EU = { ...ENV_KEYS, DD_SITE: "datadoghq.eu" };

function scratch(): string {
  return join(mkdtempSync(join(tmpdir(), "datadog-axi-recordings-")), "recordings");
}

// Intent (review of #63): a recordings folder must be provably one completed run, with no stale or partial files.
describe("recording sets", () => {
  it("replaces the whole folder, so files from an earlier run do not survive", () => {
    const dir = scratch();
    const first = writeRecordingSet(
      dir,
      new Map([
        ["logs-search", '{"a":1}\n'],
        ["slo-history", '{"b":2}\n'],
      ]),
    );
    const second = writeRecordingSet(dir, new Map([["logs-search", '{"a":3}\n']]));

    expect(second.manifest.run).not.toBe(first.manifest.run);
    expect(readdirSync(dir).sort()).toEqual(["logs-search.json", MANIFEST]);
    const set = readRecordingSet(dir);
    expect(set.run).toBe(second.manifest.run);
    expect([...set.recordings]).toEqual([["logs-search", { a: 3 }]]);
    expect(readdirSync(join(dir, "..")).sort()).toEqual(["recordings"]);
  });

  it("refuses a folder holding a file the run did not write", () => {
    const dir = scratch();
    writeRecordingSet(dir, new Map([["logs-search", "{}\n"]]));
    writeFileSync(join(dir, "slo-history.json"), "{}\n");
    expect(() => readRecordingSet(dir)).toThrow(RecordingSetError);
    expect(() => readRecordingSet(dir)).toThrow(/slo-history\.json is not part of run/);
  });

  it("refuses a folder whose file is cut short or missing", () => {
    const dir = scratch();
    writeRecordingSet(
      dir,
      new Map([
        ["logs-search", '{"data":[1,2,3]}\n'],
        ["spans-trace", "{}\n"],
      ]),
    );
    writeFileSync(join(dir, "logs-search.json"), '{"data":[1,');
    expect(() => readRecordingSet(dir)).toThrow(/logs-search\.json differs from what run/);

    const other = scratch();
    writeRecordingSet(other, new Map([["spans-trace", "{}\n"]]));
    writeFileSync(join(other, MANIFEST), readFileSync(join(dir, MANIFEST)));
    expect(() => readRecordingSet(other)).toThrow(/logs-search\.json is listed by run .* but missing/);
  });

  it("refuses a manifest whose files field is not a filename-to-digest object", () => {
    const dir = scratch();
    writeRecordingSet(dir, new Map());
    writeFileSync(join(dir, MANIFEST), JSON.stringify({ run: "x", files: [] }));
    expect(() => readRecordingSet(dir)).toThrow(/manifest\.json has an invalid shape/);
    writeFileSync(join(dir, MANIFEST), JSON.stringify({ run: "", files: {} }));
    expect(() => readRecordingSet(dir)).toThrow(/manifest\.json has an invalid shape/);
  });

  it("refuses a folder whose manifest is missing or cut short", () => {
    const dir = scratch();
    writeRecordingSet(dir, new Map([["logs-search", "{}\n"]]));
    writeFileSync(join(dir, MANIFEST), '{"run":');
    expect(() => readRecordingSet(dir)).toThrow(/manifest\.json is missing or unreadable/);
    rmSync(join(dir, MANIFEST));
    expect(() => readRecordingSet(dir)).toThrow(/manifest\.json is missing or unreadable/);
  });

  // Review of the recording-set change: once the new set is in place, a failed cleanup must not read as a failed run.
  it("reports a previous set it could not remove without undoing the new one", () => {
    const dir = scratch();
    writeRecordingSet(dir, new Map([["slo-history", "{}\n"]]));
    chmodSync(dir, 0o500);
    const written = writeRecordingSet(dir, new Map([["logs-search", "{}\n"]]));
    expect(written.leftover).toBeDefined();
    chmodSync(written.leftover!, 0o700);
    expect(readdirSync(written.leftover!)).toContain("slo-history.json");
    const set = readRecordingSet(dir);
    expect(set.run).toBe(written.manifest.run);
    expect([...set.recordings.keys()]).toEqual(["logs-search"]);
  });

  it("leaves the previous set untouched when a run is refused", () => {
    const dir = scratch();
    const kept = writeRecordingSet(dir, new Map([["logs-search", "{}\n"]]));
    expect(() => writeRecordingSet(dir, new Map([["Logs/../x", "{}\n"]]))).toThrow(/not lowercase letters/);
    expect(readRecordingSet(dir).run).toBe(kept.manifest.run);
    expect(readdirSync(join(dir, ".."))).toEqual(["recordings"]);
  });

  // Review of the recording-set change: a recording named after the manifest would be overwritten by it.
  it("refuses a recording named manifest", () => {
    const dir = scratch();
    expect(() => writeRecordingSet(dir, new Map([["manifest", "{}\n"]]))).toThrow(/overwritten by the manifest/);
    expect(readdirSync(join(dir, ".."))).toEqual([]);
  });
});

/**
 * The requests verify-org sends for the logs and trace checks, with the
 * responses a real org returns in the API reference's shapes, sanitized with
 * one mapping for the whole run as verify-org does.
 */
function recordRun(): Map<string, Recording> {
  const time = { from: "2026-10-28T11:00:00Z", to: "2026-10-28T12:00:00Z" };
  const logsSearch = fixture<{ data: Array<{ id: string }> }>("logs-search.json");
  const trace = fixture<{ data: Array<{ attributes: { trace_id: string } }> }>("spans-trace.json");
  const traceId = trace.data[0]!.attributes.trace_id;
  const raw: Record<string, Recording> = {
    "logs-search": {
      operation: "logs.search",
      request: { body: { filter: { query: "*", ...time }, page: { limit: 3 }, sort: "-timestamp" } },
      rateLimitHeaders: {},
      response: logsSearch,
    },
    "logs-list-v1": {
      operation: "logs.list_v1",
      request: { body: { query: "*", time, startAt: logsSearch.data[0]!.id, limit: 1, sort: "desc" } },
      rateLimitHeaders: {},
      response: fixture("logs-list-v1.json"),
    },
    "spans-trace": {
      operation: "spans.search",
      request: {
        body: {
          data: {
            type: "search_request",
            attributes: {
              filter: { query: `trace_id:${traceId}`, ...time },
              page: { limit: 1000 },
              sort: "timestamp",
            },
          },
        },
      },
      rateLimitHeaders: {},
      response: trace,
    },
  };
  const pseudo = new Pseudonyms();
  const files = new Map<string, string>();
  for (const [name, rec] of Object.entries(raw)) {
    const clean = JSON.stringify(sanitize(rec, pseudo), null, 2) + "\n";
    assertClean(clean, []);
    files.set(name, clean);
  }
  const dir = scratch();
  writeRecordingSet(dir, files);
  return readRecordingSet(dir).recordings;
}

// Intent (review of #63): a confirmed recording must replay through the command it verified.
describe("recordings replay as fixtures", () => {
  it("logs view finds the recorded log by the recorded startAt", async () => {
    const recordings = recordRun();
    const request = recordings.get("logs-list-v1")!.request.body as { startAt: string };
    const searched = recordings.get("logs-search")!.response as { data: Array<{ id: string }> };
    expect(request.startAt).toBe(searched.data[0]!.id);
    expect(request.startAt).not.toBe("AQAAAZLogOne");

    const fetch = fakeFetch({ "POST /api/v1/logs-queries/list": { body: recordings.get("logs-list-v1")!.response } });
    const { stdout, exitCode } = await run(["logs", "view", request.startAt], makeRuntime({ env: EU, fetch }));
    expect(exitCode).toBe(0);
    expect(fetch.calls[0]!.body).toMatchObject({ startAt: request.startAt });
    expect(stdout).toContain(`id: ${request.startAt}`);
  });

  it("traces view accepts the recorded trace id and returns the recorded tree", async () => {
    const recordings = recordRun();
    const rec = recordings.get("spans-trace")!;
    const query = (rec.request.body as { data: { attributes: { filter: { query: string } } } }).data.attributes.filter
      .query;
    const traceId = query.replace(/^trace_id:/, "");
    expect(traceId).toMatch(/^[0-9]+$/);
    expect(traceId).not.toBe("123456789");
    const spans = (rec.response as { data: Array<{ attributes: { trace_id: string } }> }).data;
    expect(spans.map((s) => s.attributes.trace_id)).toEqual([traceId, traceId, traceId]);

    const fetch = fakeFetch({ "POST /api/v2/spans/events/search": { body: rec.response } });
    const { stdout, exitCode } = await run(["traces", "view", traceId], makeRuntime({ env: EU, fetch }));
    expect(exitCode).toBe(0);
    expect(
      (fetch.calls[0]!.body as { data: { attributes: { filter: { query: string } } } }).data.attributes.filter.query,
    ).toBe(query);
    expect(stdout).toContain("spans: 3");
    expect(stdout).toMatch(/\n {2}0,[^\n]*\n {2}1,[^\n]*\n {2}2,/);
  });

  it("writes nothing that names the original log or trace id", () => {
    const text = JSON.stringify([...recordRun()]);
    for (const leaked of ["AQAAAZLogOne", "123456789", "checkout"]) {
      expect(text).not.toContain(leaked);
    }
  });
});
