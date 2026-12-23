import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PreviousSetMovedError, readRecordingSet, writeRecordingSet } from "../scripts/recordings.js";

// Stands in for a second verify-org run that installs its own set while this
// one is between its two renames; the renames themselves are the real ones.
const race = vi.hoisted(() => ({ onInstall: undefined as ((dir: string) => void) | undefined }));
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    const install = race.onInstall;
    if (install !== undefined && !String(from).endsWith("-retired") && basename(String(from)).startsWith(".")) {
      race.onInstall = undefined;
      install(String(to));
    }
    real.renameSync(from, to);
  };
  return { ...real, renameSync, default: { ...real, renameSync } };
});

// Intent (review of the recording-set change): a failed restore must say where the previous set went.
describe("recording set restore", () => {
  it("names the folder holding the previous set when another run installed in between", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "datadog-axi-recordings-")), "recordings");
    const previous = writeRecordingSet(dir, new Map([["logs-search", "{}\n"]]));
    race.onInstall = (target) => {
      mkdirSync(target);
      writeFileSync(join(target, "other-run.json"), "{}\n");
    };

    let thrown: unknown;
    try {
      writeRecordingSet(dir, new Map([["slo-history", "{}\n"]]));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(PreviousSetMovedError);
    const moved = thrown as PreviousSetMovedError;
    expect((moved.cause as NodeJS.ErrnoException).code).toMatch(/^(ENOTEMPTY|EEXIST)$/);
    expect(readRecordingSet(moved.retired).run).toBe(previous.manifest.run);
    expect(readdirSync(dir)).toEqual(["other-run.json"]);
  });
});
