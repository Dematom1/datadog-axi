import { statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

export interface VerifyArgs {
  record: boolean;
  report?: string;
}

/** Raised for arguments verify-org will not run with; the caller exits 2 before any request. */
export class VerifyArgsError extends Error {
  override name = "VerifyArgsError";
}

/**
 * Parses verify-org's arguments. `--record` is on only when it stands as its
 * own argument: `--report --record` is refused as ambiguous rather than read
 * as both a report file and the recording opt-in (`--report=--record` names a
 * file called `--record`). A report inside the recordings folder is refused,
 * because the report writer would append text to a checked recording or the
 * next recording run would retire the report with the old set.
 */
export function parseVerifyArgs(argv: readonly string[], recordingsDir: string): VerifyArgs {
  let values: { record?: boolean; report?: string };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { record: { type: "boolean" }, report: { type: "string" } },
      strict: true,
    }));
  } catch (error) {
    throw new VerifyArgsError(error instanceof Error ? error.message : String(error));
  }
  if (values.report !== undefined && isInside(values.report, recordingsDir)) {
    throw new VerifyArgsError("--report must not point into the recordings folder; choose a file outside it");
  }
  return { record: values.record === true, report: values.report };
}

/**
 * True when `path` is `dir` or lies under it, by name or as the same folder
 * reached another way (a symlink, or other letter case on a case-insensitive
 * disk), which only a folder that exists can show.
 */
export function isInside(path: string, dir: string): boolean {
  const target = resolve(dir);
  const candidate = resolve(path);
  const rel = relative(target, candidate);
  if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
    return true;
  }
  const folder = statSync(target, { throwIfNoEntry: false });
  if (folder === undefined) {
    return false;
  }
  for (let at = candidate; ; at = dirname(at)) {
    const s = statSync(at, { throwIfNoEntry: false });
    if (s !== undefined && s.dev === folder.dev && s.ino === folder.ino) {
      return true;
    }
    if (dirname(at) === at) {
      return false;
    }
  }
}
