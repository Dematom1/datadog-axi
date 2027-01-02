import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readRecordingSet } from "../scripts/recordings.js";
import { ENV_KEYS, fakeFetch, makeRuntime, run } from "./helpers.js";

// Intent: the commands read the shapes a real org returned, not only the ones
// the API reference documents. Expected values come from the recording, so a
// later recording run needs no change here.
const { recordings } = readRecordingSet(join(dirname(fileURLToPath(import.meta.url)), "recordings"));

function response<T>(name: string): T {
  const recording = recordings.get(name);
  if (recording === undefined) {
    throw new Error(`test/recordings holds no ${name}`);
  }
  return recording.response as T;
}

describe("recorded responses", () => {
  const search = response<{
    metadata: { total_count: number };
    counts: { status: Array<{ name: string; count: number }> };
    monitors: Array<{ id: number; overall_state_modified: number }>;
  }>("monitor-search");

  it("lists recorded monitors with the org's own total and status counts", async () => {
    const fetch = fakeFetch({ "GET /api/v1/monitor/search": { body: search } });
    const { stdout, exitCode } = await run(["monitors"], makeRuntime({ env: ENV_KEYS, fetch }));
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`count: ${search.monitors.length} of ${search.metadata.total_count} total`);
    expect(search.counts.status.length).toBeGreaterThan(0);
    for (const { name, count } of search.counts.status) {
      expect(stdout).toMatch(new RegExp(`"?${name}"?: ${count}\\n`));
    }
    for (const { id } of search.monitors) {
      expect(stdout).toContain(`\n  ${id},`);
    }
  });

  // Found on the first real run: Datadog sends 0 for a state that never changed.
  it("shows no date for a monitor whose state never changed", async () => {
    const never = search.monitors.filter((m) => m.overall_state_modified === 0);
    expect(never.length).toBeGreaterThan(0);
    const fetch = fakeFetch({ "GET /api/v1/monitor/search": { body: { ...search, monitors: never } } });
    const { stdout } = await run(["monitors", "--fields", "id,state_modified"], makeRuntime({ env: ENV_KEYS, fetch }));
    for (const { id } of never) {
      expect(stdout).toMatch(new RegExp(`\\n  ${id},.*null\\n`));
    }
    expect(stdout).not.toContain("1970-");
  });

  it("views a recorded monitor", async () => {
    const monitor = response<{ id: number; name: string; overall_state: string }>("monitor-get");
    const fetch = fakeFetch({ [`GET /api/v1/monitor/${monitor.id}`]: { body: monitor } });
    const { stdout, exitCode } = await run(
      ["monitors", "view", String(monitor.id)],
      makeRuntime({ env: ENV_KEYS, fetch }),
    );
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`name: ${monitor.name}`);
    expect(stdout).toContain(`status: ${monitor.overall_state}`);
  });

  it("summarizes recorded metric series", async () => {
    const body = response<{ data: { attributes: { series: unknown[]; values: Array<Array<number | null>> } } }>(
      "metrics-timeseries",
    );
    const { series, values } = body.data.attributes;
    const points = values[0]!.filter((v) => v !== null);
    const fetch = fakeFetch({ "POST /api/v2/query/timeseries": { body } });
    const { stdout, exitCode } = await run(
      ["metrics", "query", "avg:recorded{*}"],
      makeRuntime({ env: ENV_KEYS, fetch }),
    );
    expect(exitCode).toBe(0);
    expect(stdout).toContain(`count: ${series.length} of ${series.length} series`);
    expect(stdout).toContain(`\n  *,${points.length},`);
  });
});
