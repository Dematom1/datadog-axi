// Intent: the release key switch. The App private key is read only by the token
// step of a main-only Environment job, and a release merges only from main on the
// first Monday schedule or a dispatch with dry run off; a dry run reaches no key.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = {
  id?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
  [key: string]: unknown;
};
type Job = {
  needs?: string;
  outputs?: Record<string, string>;
  if?: string;
  environment?: string;
  concurrency?: { group: string; "cancel-in-progress": boolean };
  secrets?: unknown;
  steps?: Step[];
  [key: string]: unknown;
};
type Trigger = { inputs?: Record<string, { type: string; default?: unknown }> } | null;
type Workflow = { on: Record<string, Trigger> & { schedule?: unknown }; jobs: Record<string, Job> };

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
          // Neither owner nor repositories: the action scopes the token to this repository.
          // An owner alone would cover the whole installation.
          expect(step.with, where).toEqual({
            "app-id": "${{ secrets.RELEASE_APP_ID }}",
            "private-key": "${{ secrets.RELEASE_APP_PRIVATE_KEY }}",
            "permission-contents": "write",
            "permission-pull-requests": "write",
          });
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

  it("hands each minted token to its one consumer and nothing else", () => {
    for (const [file, name, consumer] of [
      ["release-please.yml", "release-please", "release"],
      ["monthly-release.yml", "release", "merge"],
    ] as const) {
      const job = workflow(file).jobs[name]!;
      const where = `${file}/${name}`;
      const mint = job.steps!.find((step) => step.uses?.startsWith("actions/create-github-app-token@"))!;
      // Indexed and whole-context reads could carry the token without naming its step.
      expect(JSON.stringify(job), where).not.toMatch(/toJSON\(\s*steps|steps\s*(\[|\.\*)/i);
      const read = new RegExp(`steps\\s*\\.\\s*${mint.id}\\s*\\.\\s*outputs\\s*\\.\\s*token`, "gi");
      expect(JSON.stringify(job).match(read), where).toHaveLength(1);
      const user = job.steps!.find((step) => JSON.stringify(step).match(read))!;
      expect(user.id ?? (mergeStep.test(user.uses ?? "") ? "merge" : user.uses), where).toBe(consumer);
    }
    const steps = workflow("release-please.yml").jobs["release-please"]!.steps!;
    const release = steps.find((step) => step.id === "release")!;
    expect(release.uses).toMatch(/^googleapis\/release-please-action@[0-9a-f]{40}$/);
    expect(release.with).toEqual({ token: "${{ steps.app-token.outputs.token }}" });
  });

  it("is not read by a manual recovery, which still builds and publishes", () => {
    const { on, jobs } = workflow("release-please.yml");
    expect(on.workflow_dispatch!.inputs!.publish_current).toMatchObject({ type: "boolean", default: false });
    expect([jobs.build!.needs, jobs.publish!.needs]).toEqual(["release-please", "build"]);
    // Without a status function Actions adds success(), which the skipped release-please
    // job upstream fails, so neither job would run on a recovery.
    for (const job of [jobs.build!, jobs.publish!]) {
      expect(job.environment).not.toBe("trusted-main-automation");
      expect(job.if).toMatch(/(always|cancelled)\(\)/);
    }
    const route = (event: string, ref: string, publishCurrent: boolean | null, created: string) => {
      const values = {
        "github.event_name": event,
        "github.ref": ref,
        "inputs.publish_current": publishCurrent,
        "needs.release-please.outputs.release_created": created,
      };
      const release = truthy(expand(jobs["release-please"]!.if!, values));
      const build = truthy(expand(jobs.build!.if!, values));
      const result = build ? "success" : "skipped";
      const publish = truthy(expand(jobs.publish!.if!, { ...values, "needs.build.result": result }));
      return [release, build, publish];
    };
    for (const ref of ["refs/heads/main", "refs/tags/v0.1.14"])
      expect(route("workflow_dispatch", ref, true, ""), ref).toEqual([false, true, true]);
    for (const event of ["push", "schedule"]) {
      expect(route(event, "refs/heads/main", null, "true"), event).toEqual([true, true, true]);
      expect(route(event, "refs/heads/main", null, ""), event).toEqual([true, false, false]);
    }
  });
});

describe("release merge", () => {
  const { on, jobs } = workflow("monthly-release.yml");
  const [gate] = jobs.gate!.steps!;

  it("is requested only from main by the Monday schedule or a real dispatch, for every case", () => {
    // Releases merge on the first Monday: the cron picks Mondays, the gate the first week.
    expect(on.schedule).toEqual([{ cron: "0 8 * * 1" }]);
    const input = on.workflow_dispatch!.inputs!["dry-run"]!;
    expect(input.type).toBe("boolean");
    expect([jobs.preview!.needs, jobs.release!.needs]).toEqual(["gate", "gate"]);
    const temporary = mkdtempSync(join(tmpdir(), "release-gate-"));
    const failures: string[] = [];
    let cases = 0;
    try {
      for (const event of ["schedule", "workflow_dispatch"]) {
        // Expressions ignore case, so Main is the branch that would slip past them.
        for (const ref of ["refs/heads/main", "refs/heads/Main", "refs/heads/fix", "refs/tags/v1.0.0"]) {
          for (let day = 1; day <= 31; day++) {
            const output = join(temporary, `${event}-${ref.replaceAll("/", "-")}-${day}`);
            const env = Object.fromEntries(
              Object.entries(gate!.env!).map(([name, value]) => [
                name,
                String(expand(value, { "github.event_name": event })),
              ]),
            );
            const { status } = spawnSync(
              "bash",
              ["--noprofile", "--norc", "-ec", `date() { echo "$DAY"; }\n${gate!.run}`],
              {
                env: {
                  ...env,
                  PATH: process.env.PATH,
                  DAY: String(day).padStart(2, "0"),
                  GITHUB_REF: ref,
                  GITHUB_OUTPUT: output,
                },
              },
            );
            const main = ref === "refs/heads/main";
            // A manual run elsewhere must fail, which skips both jobs.
            if (status !== (event === "workflow_dispatch" && !main ? 1 : 0))
              failures.push(`${event} ${ref} day ${day}: gate exit ${status}`);
            const step = status === 0 ? readFileSync(output, "utf8").trim().replace("run=", "") : "";
            const run = expand(jobs.gate!.outputs!.run!, { [`steps.${gate!.id}.outputs.run`]: step });
            // An omitted input arrives as its declared default.
            for (const chosen of event === "schedule" ? [null] : [true, false, "omitted"]) {
              cases++;
              const values = {
                "github.event_name": event,
                "github.ref": ref,
                "inputs.dry-run": chosen === "omitted" ? input.default : chosen,
                "needs.gate.outputs.run": run,
              };
              const got = [jobs.preview!, jobs.release!].map((job) => status === 0 && truthy(expand(job.if!, values)));
              const want = [
                main && (chosen === true || chosen === "omitted"),
                main && ((event === "schedule" && day <= 7) || chosen === false),
              ];
              if (got.join() !== want.join())
                failures.push(`${event} ${ref} day ${day} dry-run ${chosen}: preview,merge = ${got}`);
            }
          }
        }
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    expect(failures).toEqual([]);
    expect(cases).toBe(4 * 31 * 4);
  });

  it("previews without a key and merges with the run's own token, never overlapping", () => {
    expect(jobs.preview!.environment).toBeUndefined();
    expect(jobs.release!.environment).toBe("trusted-main-automation");
    const [preview] = jobs.preview!.steps!;
    const merge = jobs.release!.steps!.find((step) => mergeStep.test(step.uses ?? ""))!;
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

const truthy = (value: unknown) => value !== null && value !== false && value !== "" && value !== undefined;

/** A workflow value as Actions reads it: an expression when wrapped or a condition, else the literal text. */
function expand(value: string, values: Record<string, unknown>): unknown {
  const wrapped = /^\$\{\{(.*)\}\}$/s.exec(value.trim());
  if (wrapped) return evaluate(wrapped[1]!, values);
  return /[=!&|]/.test(value) ? evaluate(value, values) : value;
}

/** The operators these workflows use, with GitHub's case-insensitive string equality. */
function evaluate(source: string, values: Record<string, unknown>): unknown {
  const tokens = source.match(/'[^']*'|&&|\|\||==|!=|!|\(|\)|[\w.-]+/g) ?? [];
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
    let left = compare();
    while (tokens[index] === "&&") {
      take();
      const right = compare();
      left = truthy(left) ? right : left;
    }
    return left;
  };
  const compare = (): unknown => {
    const left = unary();
    const operator = tokens[index];
    if (operator !== "==" && operator !== "!=") return left;
    take();
    const right = unary();
    if (typeof left !== "string" || typeof right !== "string") throw new Error(`Unsupported comparison: ${source}`);
    return (left.toLowerCase() === right.toLowerCase()) === (operator === "==");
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
    // No run here is cancelled.
    if (next === "always" || next === "cancelled") {
      take();
      take();
      return next === "always";
    }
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
