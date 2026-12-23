import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
    throw new VerifyArgsError(messageOf(error));
  }
  if (values.report === "") {
    throw new VerifyArgsError("--report needs a file path; leave it out for no report");
  }
  let inside: boolean;
  try {
    inside = values.report !== undefined && isInside(values.report, recordingsDir);
  } catch (error) {
    throw new VerifyArgsError(`--report cannot be checked: ${messageOf(error)}`);
  }
  if (inside) {
    throw new VerifyArgsError("--report must not point into the recordings folder; choose a file outside it");
  }
  return { record: values.record === true, report: values.report };
}

/**
 * Opens the report file for appending and returns its descriptor, which the
 * run writes through from then on. The path check above cannot see a hard
 * link, and a recording run replaces a linked recording with a real file at
 * the same name; so the file actually opened is compared, by device and
 * inode, with every file in the recordings folder, and the descriptor keeps
 * writes on that file after the swap. A report in a folder that does not
 * exist yet cannot be opened, so it cannot land in a recordings folder a
 * recording run is about to create.
 */
export function openReport(path: string, recordingsDir: string): number {
  let fd: number;
  try {
    fd = openSync(path, "a");
  } catch (error) {
    throw new VerifyArgsError(`--report cannot be opened: ${messageOf(error)}`);
  }
  try {
    const opened = fstatSync(fd);
    for (const name of entries(recordingsDir)) {
      const entry = statSync(join(recordingsDir, name), { throwIfNoEntry: false });
      if (entry !== undefined && entry.dev === opened.dev && entry.ino === opened.ino) {
        throw new VerifyArgsError(
          `--report is the same file as the recording ${name}; choose a file outside the folder`,
        );
      }
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error instanceof VerifyArgsError
      ? error
      : new VerifyArgsError(`--report cannot be checked: ${messageOf(error)}`);
  }
}

function entries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * True when `path` is `dir` or lies under it as the filesystem resolves both:
 * through links (a file link to a recording too), `..` after a linked folder,
 * an alias of a parent when `dir` does not exist yet, and letter case on a
 * case-insensitive disk.
 */
export function isInside(path: string, dir: string): boolean {
  const rel = relative(canonical(dir), canonical(path));
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const MAX_LINKS = 40;

/**
 * The longest existing prefix of `path` as the operating system resolves it,
 * followed by the segments that do not exist yet. A dangling link is followed
 * to its target, since writing through it creates the target.
 */
function canonical(path: string, links = 0): string {
  if (links > MAX_LINKS) {
    throw new Error(`too many links resolving ${path}`);
  }
  // Not resolve(): it would drop `link/..` before the filesystem could follow the link.
  const parts = (isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`).split(sep);
  for (let k = parts.length; k > 1; k--) {
    const prefix = parts.slice(0, k).join(sep);
    const rest = parts.slice(k);
    try {
      return resolve(realpathSync.native(prefix), ...rest);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
    if (lstatSync(prefix, { throwIfNoEntry: false })?.isSymbolicLink()) {
      // Joined as text for the same reason: the target may hold `link/..` too.
      const target = readlinkSync(prefix);
      const joined = isAbsolute(target) ? target : `${dirname(prefix)}${sep}${target}`;
      return canonical([joined, ...rest].join(sep), links + 1);
    }
  }
  return resolve(parts.join(sep));
}
