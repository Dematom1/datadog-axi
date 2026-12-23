import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * A recordings folder holds the files of exactly one completed verify-org
 * run. The run writes every file into a staging folder beside the target,
 * lists each with its digest in `manifest.json`, and only then swaps the
 * staging folder in, so a refused file or an interrupted run leaves the
 * previous set as it was, and files from an earlier run never survive into a
 * later one. `readRecordingSet` is how a reader proves a folder is such a set.
 */

export interface Recording {
  operation: string;
  request: { query?: unknown; body?: unknown };
  /** Rate-limit headers the response carried, names and values. */
  rateLimitHeaders: Record<string, string>;
  response: unknown;
}

export interface Manifest {
  /** Random per run; two runs never share one. */
  run: string;
  /** File name to `sha256-<base64>` of its exact bytes. */
  files: Record<string, string>;
}

export const MANIFEST = "manifest.json";
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Raised by `readRecordingSet` when a folder is not one completed run's set; the message names the file. */
export class RecordingSetError extends Error {
  override name = "RecordingSetError";
}

/**
 * Raised by `writeRecordingSet` when the new set could not be installed and
 * the previous set could not be put back either, as when another run
 * installed its own set in between. The previous set is then in `retired`;
 * `cause` is the install error.
 */
export class PreviousSetMovedError extends Error {
  override name = "PreviousSetMovedError";
  constructor(
    readonly retired: string,
    cause: unknown,
  ) {
    super(`the new set was not installed and the previous set could not be put back`, { cause });
  }
}

// base64, not hex: assertClean treats a long hex run as a possible key.
function digest(text: string): string {
  return `sha256-${createHash("sha256").update(text, "utf-8").digest("base64")}`;
}

/**
 * Replaces `dir` with a folder holding `files` (recording name to its checked
 * JSON text) and their manifest. Every text must already have passed the
 * sanitizer's checks: nothing here inspects content. `leftover` names the
 * previous set's folder when it could not be removed after the swap.
 */
export function writeRecordingSet(
  dir: string,
  files: ReadonlyMap<string, string>,
): { manifest: Manifest; leftover?: string } {
  for (const name of files.keys()) {
    if (!NAME.test(name)) {
      throw new Error(`recording name ${JSON.stringify(name)} is not lowercase letters, digits and dashes`);
    }
    if (`${name}.json` === MANIFEST) {
      throw new Error(`recording name ${JSON.stringify(name)} would be overwritten by the manifest`);
    }
  }
  mkdirSync(dirname(dir), { recursive: true });
  // Beside the target, so both renames stay on one filesystem and are atomic.
  const staging = mkdtempSync(join(dirname(dir), `.${basename(dir)}-`));
  const retired = `${staging}-retired`;
  try {
    const manifest: Manifest = { run: randomUUID(), files: {} };
    for (const [name, text] of files) {
      writeFileSync(join(staging, `${name}.json`), text, "utf-8");
      manifest.files[`${name}.json`] = digest(text);
    }
    writeFileSync(join(staging, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");

    let moved = false;
    try {
      renameSync(dir, retired);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    try {
      // Fails when another run installed its own set in between; that set stays,
      // so putting the previous set back fails too.
      renameSync(staging, dir);
    } catch (error) {
      if (moved) {
        try {
          renameSync(retired, dir);
        } catch {
          throw new PreviousSetMovedError(retired, error);
        }
      }
      throw error;
    }
    // The new set is in place from here on, so a failed cleanup is reported, not thrown.
    try {
      rmSync(retired, { recursive: true, force: true });
    } catch {
      return { manifest, leftover: retired };
    }
    return { manifest };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * Reads a recordings folder, refusing it unless it is exactly one completed
 * run's set: a manifest, every listed file present with its recorded digest,
 * and no file the manifest does not list.
 */
export function readRecordingSet(dir: string): { run: string; recordings: Map<string, Recording> } {
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, MANIFEST), "utf-8")) as Manifest;
  } catch {
    throw new RecordingSetError(`${MANIFEST} is missing or unreadable, so the folder is not a completed run`);
  }
  if (
    !manifest ||
    typeof manifest.run !== "string" ||
    !manifest.run ||
    !manifest.files ||
    typeof manifest.files !== "object" ||
    Array.isArray(manifest.files) ||
    Object.getPrototypeOf(manifest.files) !== Object.prototype ||
    Object.entries(manifest.files).some(
      ([name, hash]) => !NAME.test(name.replace(/\.json$/, "")) || typeof hash !== "string",
    )
  ) {
    throw new RecordingSetError(`${MANIFEST} has an invalid shape, so the folder is not a completed run`);
  }
  const listed = Object.keys(manifest.files);
  for (const name of readdirSync(dir)) {
    if (name !== MANIFEST && !Object.hasOwn(manifest.files, name)) {
      throw new RecordingSetError(`${name} is not part of run ${manifest.run}`);
    }
  }
  const recordings = new Map<string, Recording>();
  for (const name of listed) {
    let text: string;
    try {
      text = readFileSync(join(dir, name), "utf-8");
    } catch {
      throw new RecordingSetError(`${name} is listed by run ${manifest.run} but missing`);
    }
    if (digest(text) !== manifest.files[name]) {
      throw new RecordingSetError(`${name} differs from what run ${manifest.run} wrote`);
    }
    recordings.set(name.replace(/\.json$/, ""), JSON.parse(text) as Recording);
  }
  return { run: manifest.run, recordings };
}
