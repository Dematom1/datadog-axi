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

  // Review of the argument change: the check follows the filesystem, not the path's spelling.
  it("refuses a report path that a file link, a linked folder's .. or a parent alias leads into the folder", () => {
    const dir = recordingsDir();
    const outside = join(dir, "..", "..");
    symlinkSync(join(dir, "manifest.json"), join(outside, "report.txt"));
    mkdirSync(join(dir, "sub"));
    symlinkSync(join(dir, "sub"), join(outside, "alias"));
    for (const path of [join(outside, "report.txt"), `${join(outside, "alias")}/../manifest.json`]) {
      expect(() => parseVerifyArgs(["--report", path], dir)).toThrow(/must not point into the recordings folder/);
    }

    const root = mkdtempSync(join(tmpdir(), "datadog-axi-verify-args-"));
    mkdirSync(join(root, "test"));
    symlinkSync(join(root, "test"), join(root, "test-alias"));
    expect(() =>
      parseVerifyArgs(
        ["--record", "--report", join(root, "test-alias", "recordings", "report.txt")],
        join(root, "test", "recordings"),
      ),
    ).toThrow(/must not point into the recordings folder/);
  });

  it("refuses a dangling report link whose target goes through a linked folder's ..", () => {
    const dir = recordingsDir();
    const outside = join(dir, "..", "..");
    mkdirSync(join(dir, "sub"));
    symlinkSync(join(dir, "sub"), join(outside, "alias"));
    symlinkSync("alias/../new.json", join(outside, "report.txt"));
    expect(() => parseVerifyArgs(["--report", join(outside, "report.txt")], dir)).toThrow(
      /must not point into the recordings folder/,
    );
  });

  it("refuses an empty report path and one it cannot resolve, before any request", () => {
    const dir = recordingsDir();
    expect(() => parseVerifyArgs(["--report="], dir)).toThrow(/needs a file path/);
    const loop = join(dir, "..", "..", "loop");
    symlinkSync(loop, loop);
    expect(() => parseVerifyArgs(["--report", join(loop, "x", "report.txt")], dir)).toThrow(/cannot be checked/);
  });

  it("accepts a report next to the recordings folder", () => {
    const dir = recordingsDir();
    const path = join(dir, "..", "recordings-report.txt");
    expect(parseVerifyArgs(["--record", "--report", path], dir)).toEqual({ record: true, report: path });
  });
});
