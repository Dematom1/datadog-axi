import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseVerifyArgs, VerifyArgsError } from "../scripts/verify-args.js";

function recordingsDir(): string {
  const root = mkdtempSync(join(tmpdir(), "datadog-axi-verify-args-"));
  const dir = join(root, "test", "recordings");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Intent (review of #63): recording runs only when asked for, and the report never lands on a recording.
describe("verify-org arguments", () => {
  it("does not turn recording on when --record follows --report as its value", () => {
    const dir = recordingsDir();
    expect(() => parseVerifyArgs(["--report", "--record"], dir)).toThrow(VerifyArgsError);
    expect(parseVerifyArgs(["--report=--record"], dir)).toEqual({ record: false, report: "--record" });
  });

  it("reads --record and a report file given together", () => {
    expect(parseVerifyArgs(["--record", "--report", "out.txt"], recordingsDir())).toEqual({
      record: true,
      report: "out.txt",
    });
    expect(parseVerifyArgs([], recordingsDir())).toEqual({ record: false, report: undefined });
  });

  it("refuses a report path that is a recording file or the recordings folder", () => {
    const dir = recordingsDir();
    for (const path of [
      join(dir, "logs-search.json"),
      join(dir, "manifest.json"),
      dir,
      join(dir, "..", "recordings", "x.json"),
    ]) {
      expect(() => parseVerifyArgs(["--record", "--report", path], dir)).toThrow(
        /must not point into the recordings folder/,
      );
    }
    expect(() => parseVerifyArgs(["--report", join(dir, "logs-search.json")], dir)).toThrow(VerifyArgsError);
  });

  it("refuses a report path that reaches the recordings folder through a link", () => {
    const dir = recordingsDir();
    const link = join(dir, "..", "..", "linked");
    symlinkSync(dir, link);
    expect(() => parseVerifyArgs(["--report", join(link, "logs-search.json")], dir)).toThrow(VerifyArgsError);
  });

  it("accepts a report next to the recordings folder", () => {
    const dir = recordingsDir();
    const path = join(dir, "..", "recordings-report.txt");
    expect(parseVerifyArgs(["--record", "--report", path], dir)).toEqual({ record: true, report: path });
  });
});
