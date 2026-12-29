// Intent: the release key switch. The App private key is read only by the token
// step of a main-only Environment job, and a release merges only from main on the
// first Monday schedule or a dispatch with dry run off; a dry run reaches no key.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = {
  id?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  [key: string]: unknown;
};
type Job = {
  if?: string;
  environment?: string;
  concurrency?: { group: string; "cancel-in-progress": boolean };
  secrets?: unknown;
  steps?: Step[];
  [key: string]: unknown;
};
type Workflow = { on: Record<string, unknown>; jobs: Record<string, Job> };

const directory = new URL("../.github/workflows/", import.meta.url);
const workflow = (file: string) => parse(readFileSync(new URL(file, directory), "utf8")) as Workflow;

const tokenStep = /^actions\/create-github-app-token@[0-9a-f]{40}$/;
const mergeStep = /^Dematom1\/argocd-axi\/\.github\/actions\/merge-release@[0-9a-f]{40}$/;
const minters = ["monthly-release.yml/release", "release-please.yml/release-please"];

describe("release App key", () => {
  it("is read only by the token step of a main-only job that no pull request can start", () => {
    const minted: string[] = [];
    for (const file of readdirSync(directory)) {
      const document = workflow(file);
      const text = JSON.stringify(document);
      // Indexed and whole-context reads could carry the key without naming it.
      expect(text, file).not.toMatch(/toJSON\(\s*secrets|secrets\s*(\[|\.\*)/i);
      let allowed = 0;
      for (const [name, job] of Object.entries(document.jobs)) {
        const where = `${file}/${name}`;
        expect(typeof job.secrets, `${where} must not inherit secrets`).not.toBe("string");
        if (job.environment !== "trusted-main-automation") continue;
        for (const step of job.steps ?? []) {
          if (step.with?.["private-key"] !== "${{ secrets.RELEASE_APP_PRIVATE_KEY }}") continue;
          expect(step.uses, where).toMatch(tokenStep);
          expect([job["continue-on-error"], step["continue-on-error"]], where).toEqual([undefined, undefined]);
          // With an owner and no repository the token would cover the whole installation.
          expect(step.with, where).toEqual({
            "app-id": "${{ secrets.RELEASE_APP_ID }}",
            "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
            owner: "${{ github.repository_owner }}",
            repositories: "${{ steps.repository.outputs.name }}",
            "permission-contents": "write",
            "permission-pull-requests": "write",
          });
          expect(repositoryName(job, step), where).toBe("name=datadog-axi\n");
          minted.push(where);
          allowed++;
        }
      }
      // Actions matches secret names without regard to case.
      expect(text.toUpperCase().split("RELEASE_APP_PRIVATE_KEY").length - 1, file).toBe(allowed);
      if (allowed)
        for (const event of Object.keys(document.on))
          expect(["push", "schedule", "workflow_dispatch"], `${file}: ${event}`).toContain(event);
    }
    expect(minted.sort()).toEqual(minters);
  });

  it("hands the release-please token to release-please and nothing else", () => {
    const steps = workflow("release-please.yml").jobs["release-please"]!.steps!;
    const release = steps.find((step) => step.id === "release")!;
    expect(release.uses).toMatch(/^googleapis\/release-please-action@[0-9a-f]{40}$/);
    expect(release.with).toEqual({ token: "${{ steps.app-token.outputs.token }}" });
    expect(steps.find((step) => step.id === "app-token")!.uses).toMatch(tokenStep);
  });
});

describe("release merge", () => {
  const { jobs } = workflow("monthly-release.yml");
  const gate = jobs.gate!.steps![0]!.run!;

  it("is requested only from main by the schedule or a real dispatch, for every case", () => {
    const temporary = mkdtempSync(join(tmpdir(), "release-gate-"));
    const failures: string[] = [];
    let cases = 0;
    try {
      for (const event of ["schedule", "workflow_dispatch"]) {
        // Expressions ignore case, so Main is the branch that would slip past them.
        for (const ref of ["refs/heads/main", "refs/heads/Main", "refs/heads/fix", "refs/tags/v1.0.0"]) {
          for (let day = 1; day <= 31; day++) {
            const output = join(temporary, `${cases}`);
            execFileSync("bash", ["--noprofile", "--norc", "-ec", `date() { echo "$DAY"; }\n${gate}`], {
              env: {
                PATH: process.env.PATH,
                DAY: String(day).padStart(2, "0"),
                EVENT: event,
                GITHUB_REF: ref,
                GITHUB_OUTPUT: output,
              },
              stdio: "pipe",
            });
            const run = readFileSync(output, "utf8").trim().replace("run=", "");
            for (const dryRun of event === "schedule" ? [null] : [true, false]) {
              cases++;
              const values = {
                "github.event_name": event,
                "github.ref": ref,
                "inputs.dry-run": dryRun,
                "needs.gate.outputs.run": run,
              };
              const got = [truthy(evaluate(jobs.preview!.if!, values)), truthy(evaluate(jobs.release!.if!, values))];
              const main = ref === "refs/heads/main";
              const want = [main && dryRun === true, main && ((event === "schedule" && day <= 7) || dryRun === false)];
              if (got.join() !== want.join())
                failures.push(`${event} ${ref} day ${day} dry-run ${dryRun}: preview,merge = ${got}`);
            }
          }
        }
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    expect(failures).toEqual([]);
    expect(cases).toBe(4 * 31 * 3);
  });

  it("previews without a key and merges with the run's own token, never overlapping", () => {
    expect(jobs.preview!.environment).toBeUndefined();
    expect(jobs.release!.environment).toBe("trusted-main-automation");
    const [preview] = jobs.preview!.steps!;
    const merge = jobs.release!.steps!.find((step) => step.uses?.startsWith("Dematom1/"))!;
    expect(preview!.uses).toMatch(mergeStep);
    expect(merge.uses).toBe(preview!.uses);
    expect(preview!.with).toEqual({ "dry-run": "true", "release-author": "${{ vars.RELEASE_APP_BOT_LOGIN }}" });
    expect(merge.with).toEqual({
      "dry-run": "false",
      "release-author": "${{ steps.app.outputs.app-slug }}[bot]",
      "release-token": "${{ steps.app.outputs.token }}",
    });
    for (const job of [jobs.preview!, jobs.release!])
      expect(job.concurrency).toEqual({
        group: "merge-release-${{ github.repository }}",
        "cancel-in-progress": false,
      });
  });
});

/** Run the step that names this repository, as the runner would before the token step. */
function repositoryName(job: Job, mint: Step): string {
  const steps = job.steps!;
  const script = steps.slice(0, steps.indexOf(mint)).find((step) => step.id === "repository")!.run!;
  const temporary = mkdtempSync(join(tmpdir(), "release-name-"));
  try {
    const output = join(temporary, "output");
    execFileSync("bash", ["--noprofile", "--norc", "-ec", script], {
      env: { GITHUB_REPOSITORY: "Dematom1/datadog-axi", GITHUB_OUTPUT: output },
    });
    return readFileSync(output, "utf8");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const truthy = (value: unknown) => value !== null && value !== false && value !== "";

/** The operators these job conditions use, with GitHub's case-insensitive string equality. */
function evaluate(source: string, values: Record<string, unknown>): unknown {
  const tokens = source.match(/'[^']*'|&&|\|\||==|!|\(|\)|[\w.-]+/g) ?? [];
  if (tokens.join("") !== source.replace(/\s+(?=(?:[^']*'[^']*')*[^']*$)/g, ""))
    throw new Error(`Unsupported expression: ${source}`);
  let index = 0;
  const take = () => tokens[index++]!;
  const either = (): unknown => {
    let left = both();
    while (tokens[index] === "||") {
      take();
      const right = both();
      left = truthy(left) ? left : right;
    }
    return left;
  };
  const both = (): unknown => {
    let left = equal();
    while (tokens[index] === "&&") {
      take();
      const right = equal();
      left = truthy(left) ? right : left;
    }
    return left;
  };
  const equal = (): unknown => {
    const left = unary();
    if (tokens[index] !== "==") return left;
    take();
    const right = unary();
    if (typeof left !== "string" || typeof right !== "string") throw new Error(`Unsupported comparison: ${source}`);
    return left.toLowerCase() === right.toLowerCase();
  };
  const unary = (): unknown => {
    const next = take();
    if (next === "!") return !truthy(unary());
    if (next === "(") {
      const value = either();
      take();
      return value;
    }
    if (next.startsWith("'")) return next.slice(1, -1);
    if (next === "toJSON") {
      take();
      const value = either();
      take();
      return JSON.stringify(value);
    }
    if (!(next in values)) throw new Error(`Unknown name ${next} in ${source}`);
    return values[next];
  };
  const result = either();
  if (index !== tokens.length) throw new Error(`Unsupported expression: ${source}`);
  return result;
}
