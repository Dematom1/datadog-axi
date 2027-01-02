<h1 align="center">datadog-axi</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/datadog-axi"><img alt="npm" src="https://img.shields.io/npm/v/datadog-axi?style=flat-square" /></a>
  <a href="https://www.npmjs.com/package/datadog-axi"><img alt="npm downloads" src="https://img.shields.io/npm/dw/datadog-axi?style=flat-square" /></a>
  <a href="https://github.com/Dematom1/datadog-axi/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Dematom1/datadog-axi/ci.yml?style=flat-square&label=ci" /></a>
  <a href="https://github.com/Dematom1/datadog-axi/actions/workflows/release-please.yml"><img alt="Release" src="https://img.shields.io/github/actions/workflow/status/Dematom1/datadog-axi/release-please.yml?style=flat-square&label=release" /></a>
  <a href="https://img.shields.io/badge/platform-Linux%20%7C%20macOS-blue?style=flat-square"><img alt="Platform" src="https://img.shields.io/badge/platform-Linux%20%7C%20macOS-blue?style=flat-square" /></a>
  <a href="https://x.com/dematom1"><img alt="X" src="https://img.shields.io/badge/X-@dematom1-black?style=flat-square" /></a>
</p>

Read-first Datadog for agents. `datadog-axi` is an [AXI](https://github.com/kunchenguid/axi) CLI: it calls the Datadog REST API directly and prints compact [TOON](https://toonformat.dev/) built for agents. That means problems first, a few columns per row, totals, explicit empty states, and next-step hints. CI tests Linux and macOS; Windows is not currently supported (POSIX-only file permission handling and session-history path handling are not yet portable).

```sh
$ datadog-axi
bin: ~/.local/bin/datadog-axi
description: Read-first Datadog for agents: ...
ctx:
  org: prod
  site: datadoghq.eu (EU1)
  credentials: keychain (stored by auth login)
  writes: none (read-only v1)
  version: 0.1.0
  config: ~/.config/datadog-axi/config.json
monitor_counts:
  Alert: 3
  Warn: 1
  "No Data": 2
  OK: 120
alerting[3]{id,name,status,type}:
  102,Checkout error rate,Alert,query alert
  ...
incidents: 1 open
help[4]: Run `datadog-axi monitors --status alert --org prod --site datadoghq.eu` for every alerting monitor,...
```

Not affiliated with or endorsed by Datadog, Inc.

## Status

v1 is read-only. It sends no writes, and write-like requests are refused with a reason. The [roadmap](ROADMAP.md) describes the planned write tier and the future list.

## Install and quick start

Install the agent skill (Claude Code, Codex, Cursor, OpenCode and other skills-compatible agents):

```sh
npx skills add Dematom1/datadog-axi --skill datadog-axi -g
```

Zero setup, any agent: tell your agent "Execute `npx -y datadog-axi` to see what is alerting in Datadog and read its logs, metrics, traces and CI runs", or add that line to `AGENTS.md` or `CLAUDE.md`.

Then give it credentials (see [Credentials](#credentials); pup is the easiest route). Without a global install, run the `datadog-axi` commands shown there as `npx -y datadog-axi`, for example `npx -y datadog-axi auth guide --site datadoghq.eu`.

### Optional: global install and session hook

Requires Node.js 22.12 or newer.

```sh
npm install -g datadog-axi
# Install the agent session hook:
datadog-axi setup hooks
```

## Credentials

Credentials are resolved in this order. A secret is never accepted as a flag, never echoed, and never read from another tool's files: pup's token comes only from pup itself.

1. `--org <name>`: an org stored in the OS keychain, using the site that org is pinned to.
2. Environment: `DD_ACCESS_TOKEN` (sent as a bearer), or `DD_API_KEY` plus `DD_APP_KEY` (or `DD_APPLICATION_KEY`). The site comes from `--site`, then `DD_SITE`, then `datadoghq.com`. This shows as org `env`.
3. The current stored org.
4. [Pup](https://docs.datadoghq.com/cli/), Datadog's CLI, when it is on `PATH` and nothing above is configured. datadog-axi runs `pup auth token` for the current token of pup's browser login, which also refreshes it, and `pup auth status` for its site, session and scopes. The token stays in memory: it is never written to disk, passed in argv or printed. Pup's own variables apply (`DD_SITE`, and `DD_ORG` for a named session), and `--site` is passed to pup as `DD_SITE`. `DATADOG_AXI_PUP=<path>` names the binary, and `DATADOG_AXI_PUP=off` turns this source off. This shows as org `pup`.

`auth status` and `doctor` show which source is in use. For pup they also show the session and expiry, and `doctor` judges write capability from the token's scopes.

### Setting up

`datadog-axi auth guide --site <site> --org <name>` prints the setup steps for that site. It runs offline and never reads the keychain or runs pup. The home view prints the same guide when no credentials are configured, and `AUTH_REQUIRED` errors point to it. Without `--site` it uses `DD_SITE`, then US1.

- **Route A (recommended): pup.** Install it (`brew tap datadog-labs/pack && brew install datadog-labs/pack/pup`, or `npm install -g @datadog/pup`), then log in once in the browser with only the scopes below, for example `pup auth login --site datadoghq.eu --scopes monitors_read,logs_read_data,...`. There is nothing to copy: datadog-axi reads pup's token when it needs it. Pup's access token lasts about an hour and pup refreshes it for 30 days. After that, run `pup auth login` again (`pup auth refresh` forces a refresh). If the token has expired and could not be refreshed, datadog-axi says so and names the command to run.
- **Route B (fallback): an API key and application key** in the OS keychain, which do not expire. The guide links to the key pages on your site and prints the `auth login` command below.

Select only the read scopes datadog-axi needs, for the pup login or the application key:

| Domain                        | Scopes                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------- |
| monitors (and the home view)  | `monitors_read`                                                                    |
| logs                          | `logs_read_data`, `logs_read_index_data`                                           |
| metrics                       | `metrics_read`, `timeseries_query`                                                 |
| traces                        | `apm_read`                                                                         |
| CI pipelines                  | `ci_visibility_read`                                                               |
| CI tests                      | `ci_visibility_read` or `test_optimization_read` (OAuth: `test_optimization_read`) |
| services                      | `apm_service_catalog_read`                                                         |
| dashboards                    | `dashboards_read`                                                                  |
| incidents (and the home view) | `incident_read`                                                                    |
| events                        | `events_read`                                                                      |
| hosts                         | `hosts_read`                                                                       |
| slos                          | `slos_read`                                                                        |
| synthetics                    | `synthetics_read`                                                                  |
| notebooks                     | `notebooks_read`                                                                   |
| downtimes (optional)          | `monitors_downtime`                                                                |

Datadog's downtime list requires `monitors_downtime` (Manage Downtimes), which can also mute monitors. So it is not read-only, and `doctor` reports a key that has it as able to write. Leave it out unless you need `downtimes list`. When a domain is denied, `auth status` and `doctor` name the scopes that would allow it.

Instead of an API key and application key, you can create a [Personal Access Token](https://docs.datadoghq.com/account_management/personal-access-tokens.md) with the same scopes and set it as `DD_ACCESS_TOKEN`. A PAT is a single scoped credential with an expiry. datadog-axi has no browser login of its own: Datadog's OAuth clients for third parties need partner registration, so the browser login is pup's.

### Storing an org

To store an org, a human pipes both keys on stdin, API key first and application key second. A terminal on stdin is refused.

```sh
printf '%s\n%s\n' "$DD_API_KEY" "$DD_APP_KEY" | datadog-axi auth login --org prod --site datadoghq.eu --api-key-stdin
datadog-axi auth status --org prod   # which domains the key can read
```

Each Datadog site is fully independent, so the same query on the wrong site just returns nothing. A stored org is pinned to one site, and passing a different `--site` with it fails with `WRONG_SITE`. Accepted sites: `datadoghq.com` (US1), `us3.datadoghq.com`, `us5.datadoghq.com`, `datadoghq.eu` (EU1), `ap1.datadoghq.com`, `ap2.datadoghq.com`, `uk1.datadoghq.com`, `ddog-gov.com` (US1-FED), `us2.ddog-gov.com` (US2-FED). Region names such as `EU1` work too. Keys are only ever sent to `https://api.<site>`.

## Commands

| Command                                                       | What it shows                                                                                                         |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `datadog-axi`                                                 | Live home view: org, site, monitor counts by status, up to 5 alerting or no-data monitors, open incidents             |
| `monitors [search] [<query>]`                                 | Monitor search with `--status`, `--tag`, `--name`; problems first, with status counts and totals                      |
| `monitors view <id> [--full]`                                 | Query, message, tags and the non-OK groups; `--full` includes every tag                                               |
| `logs search "<query>"`                                       | Events (time, service, status, message); `--from`, `--to`, `--index`, `--limit` (20, max 200), `--sort`, `--cursor`   |
| `logs aggregate "<query>" [--by <facet>]`                     | Counts, optionally grouped by `status`, `service`, `host` or `@attribute`                                             |
| `logs view <id>`                                              | One event with its attributes                                                                                         |
| `metrics query "<expr>"`                                      | Per-series summary (n, min, avg, max, last); `--points` for raw values                                                |
| `metrics list`, `search <text>`, `view <name>`, `tags <name>` | Names, metadata and volume, tag cardinality                                                                           |
| `traces search "<query>"`                                     | Spans (service, resource, duration, error)                                                                            |
| `ci pipelines`                                                | Recent pipeline events: ID, name, status, duration in seconds, branch, provider; failures first across pages          |
| `ci tests`                                                    | Failing/flaky test events with failure counts over the query/window; default and maximum 20 events                    |
| `ci view <id> [--kind pipelines\|tests]`                      | Exact event ID lookup in up to 1000 recent events; `--query`, `--from`, `--to`, `--full`                              |
| `traces view <trace_id>`                                      | Summarized span tree                                                                                                  |
| `services list`, `view <name>`                                | Ownership, contacts and links from the service catalog                                                                |
| `dashboards list`, `view <id>`                                | Widget titles and queries; the full JSON with `--full`                                                                |
| `incidents list`, `view <id>`                                 | Open incidents by default (`--status active,stable,resolved`)                                                         |
| `events list`, `search "<query>"`                             | Events by `--tags`, `--priority` and `--sources`, or an event query                                                   |
| `hosts list`                                                  | Up and muted state, down hosts first                                                                                  |
| `slos list`, `view <id>`, `status <id>`                       | Targets, and the current SLI and error budget                                                                         |
| `downtimes list`                                              | Current downtimes (`--all` includes ended ones)                                                                       |
| `synthetics list`, `view <id>`, `results <id>`                | Tests and their latest results (never triggers a run)                                                                 |
| `notebooks list`, `view <id>`                                 | Notebooks, cell by cell                                                                                               |
| `api [GET\|POST] <path>`                                      | Allowlisted read-only endpoints with no dedicated command                                                             |
| `auth guide\|login\|status\|list\|logout`                     | Credential setup guide (pup login or keys) and credential management                                                  |
| `doctor`                                                      | Key validity, site reachability, readable domains, rate-limit headroom, whether the key could write                   |
| `ctx`                                                         | Offline org, site and credential source; includes the current directory's last session summary when available         |
| `setup hooks [--project]`, `setup status`, `setup uninstall`  | Install, inspect or remove agent session hooks                                                                        |
| `update [--check]`                                            | Check the installed version and manager, or update with its matching installer; unsupported managers get instructions |

`update --check` reports the installed version, latest version, manager and resolved executable path, and exits successfully for manual cases. When a manual action is required, it reports `action: manual`, `result: not updated`, and the exact instruction. For writable installs, `update` uses the matching installer: npm, pnpm, yarn, bun, Volta, the active Node version manager's npm, or Homebrew's `brew upgrade <formula>`. Other cases exit 2 with `MANUAL_UPDATE_REQUIRED`, `result: not updated`, `action: manual`, the manager and path, and a plain `Nothing was updated.` message followed by the exact instruction. It never runs an installer for manual cases: Nix installs require a config change and rebuild; system-package installs use apt/dnf/pacman/apk guidance; project-local installs update through their package manager; npx, pnpm dlx and bunx caches fetch on the next run; and linked checkouts require `git pull` and a rebuild. Unknown installs are never assigned a guessed installer.

Run `datadog-axi --help`, or `datadog-axi <command> --help` for one command's flags and examples.

### CI Visibility

`ci pipelines` and `ci tests` accept `--query`, `--from`, `--to`, `--limit`, `--cursor`, and `--fields`.
Failures come first across pages, newest first within each status partition. Pipeline pages default to 20 events (maximum 200).
Test failure counts cover the entire query/window for the same test name, suite, and service. Retries count as separate failures.
Flaky events use the documented `@test.is_flaky:true` facet, including passing flaky runs.
Totals count events, not distinct test names. A window with CI data but no matching failures is not reported as an empty org.

Datadog has no CI event get-by-ID endpoint. `ci view` scans at most ten search pages of 100 events and checks the exact response ID.
Use the list's absolute window and `--kind tests` for test IDs. If the scan limit is reached, narrow the window or add `--query`.
A successful empty read says `No CI Visibility data for this org in the time window`. A 403 stays `FORBIDDEN` and names the required scopes.
The six [pipeline](https://docs.datadoghq.com/api/latest/ci-visibility-pipelines/) and [test](https://docs.datadoghq.com/api/latest/ci-visibility-tests/) list, search, and aggregate endpoints are also available through `api`. POST search and aggregate calls are read-only.

### Conventions

- Flags go after the command. Unknown flags are rejected with exit 2 and the valid flags are listed. Recognizable misplaced or misspelled flags get a corrected-command hint; flags carried over from other tools also get targeted hints, for example `--state` points to `--status` and `--context` points to `--org`.
- Flag names follow Datadog's own vocabulary: `--org`, `--site`, `--from`/`--to`, `--index`, `--status`, `--tags`, `--priority`, `--cursor`.
- Time windows accept `15m`, `1h`, `7d`, `now-1h`, RFC3339 with a zone, or epoch seconds/milliseconds. The default is the last hour, and every result echoes the absolute UTC window. Ambiguous input, such as a date with no zone, is a usage error.
- Queries are Datadog query strings and are passed through unchanged. A query that starts with `-` can follow `--`.
- Lists show 3-4 columns. `--fields` adds more, validated against a known set. Long text is truncated with its total size, and `--full` is suggested only when something was cut.
- Zero results state the site, window, query and indexes, give two ways to widen, and are distinct from a permission error.
- Nothing streams or follows. Every request has a timeout, and reads retry a short rate limit or a 502-504 at most twice before failing.

### Errors and exit codes

Errors are printed on stdout as `error`, `code` and `help`. Exit code 0 means success, including an empty result or an alerting monitor (unhealthy state is data, not an error). Exit 1 is an operational error; exit 2 is a usage error or a manual-update refusal.

| Code                                                     | Meaning                                                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`                                       | Bad flag, argument, time or query (exit 2)                                                           |
| `AUTH_REQUIRED`                                          | No credentials, or Datadog rejected them                                                             |
| `FORBIDDEN`                                              | The key's scopes or user role do not allow the read, naming the missing permission when Datadog does |
| `NO_INDEX`                                               | The org has no logs, spans or CI index to search; the query is not at fault                          |
| `NOT_FOUND`                                              | The id does not exist on this site or in this window                                                 |
| `RATE_LIMITED`                                           | Datadog's limit was reached; includes the reset time                                                 |
| `SERVER_UNREACHABLE`                                     | Network failure, timeout or 502-504 after retries                                                    |
| `UPSTREAM_ERROR`                                         | Any other Datadog server error                                                                       |
| `REFUSED`                                                | A write, credential or unregistered request                                                          |
| `WRONG_SITE`                                             | `--site` disagrees with the org's pinned site                                                        |
| `UPDATE_ERROR`                                           | The matching installer failed or the installed copy did not reach the latest version                 |
| `MANUAL_UPDATE_REQUIRED`                                 | No safe automatic installer is available; follow the reported manager-specific instruction           |
| `CONFIG_INVALID`, `KEYCHAIN_UNAVAILABLE`, `SETUP_FAILED` | Local problems                                                                                       |

## Safety model

- **Read-only by construction.** Every request goes through one HTTP seam (`src/seam.ts`), which accepts only operation ids from the registry (`src/registry.ts`). Operations are matched by method and path, never by HTTP verb alone, because Datadog runs searches as POST and also performs writes as POST; each POST read also declares the body type it expects. Path parameters of `.` or `..` are rejected, and the seam refuses any built URL whose path no longer matches the operation's template. A test runs every request-capable command against a fake server and fails if any request is not on the allowlist, if the global `fetch` is called, or if a registered read is never reached.
- **Refusal registry.** Known writes and side effects (create, edit, delete, mute, post, trigger, page responders, ingest) and all credential endpoints are refused with a reason and the human alternative. Paths that are neither refused nor allowlisted are refused as unregistered.
- **Write gate, ready for the roadmap.** Write operations are a separate class in the registry, and v1 registers none. Each future write must name its org explicitly, the org must be listed under `writable` in the config file (empty by default, and no command adds to it), and without the operation's execute flag only a preview is printed and nothing is sent.
- **Redaction.** Every response is passed through redaction before any command sees it, including `api`. Values under sensitive-looking keys (`password`, `secret`, `token`, `api_key`, `authorization` and similar) and `key:value` tags with such keys are replaced, and the output reports how many fields were hidden. There is no reveal flag. This is best effort: free text such as a log message is not scanned.
- **Network hygiene.** Keys go only to `https://api.<site>` for a known site. Redirects are never followed. `DATADOG_AXI_API_URL` (for test servers) is accepted only for a loopback host.

## Agent integration

There are two ways to give an agent datadog-axi context, and you only need one.

1. **Skill.** Install the generated skill ([`skills/datadog-axi/SKILL.md`](skills/datadog-axi/SKILL.md)) as described in [Install and quick start](#install-and-quick-start). It loads on demand and runs commands through `npx -y datadog-axi`.
2. **Optional: session hook.** `datadog-axi setup hooks` installs SessionStart hooks for Claude Code, Codex and OpenCode, plus a Claude Code SessionEnd hook, at user scope or with `--project` for this repository. SessionStart runs `datadog-axi-ctx`, which prints the org, site, credential source and write status from local config only. SessionEnd records per-directory datadog-axi command names, counts and most-used site in `~/.config/datadog-axi/sessions.json`; it does not record arguments, flags or values. `ctx` includes that directory's last session summary when available. `datadog-axi setup status` reports hook state; `datadog-axi setup uninstall` removes this tool's SessionStart hooks and the Claude Code SessionEnd hook. Re-running `setup hooks` repairs moved paths.

## Dematom1 platform AXIs

datadog-axi is part of a suite of read-first AXI CLIs for platform work. Each installs as a skill in one line:

| Tool                                                                 | Covers                                             | Skill install                                                              |
| -------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------- |
| [terraform-axi](https://github.com/Dematom1/terraform-axi)           | Terraform / OpenTofu plan, drift and state         | `npx skills add Dematom1/terraform-axi --skill terraform-axi -g`           |
| [k8s-axi](https://github.com/Dematom1/k8s-axi)                       | Kubernetes workloads, events and logs              | `npx skills add Dematom1/k8s-axi --skill k8s-axi -g`                       |
| [argocd-axi](https://github.com/Dematom1/argocd-axi)                 | Argo CD applications and sync status               | `npx skills add Dematom1/argocd-axi --skill argocd-axi -g`                 |
| [argo-workflows-axi](https://github.com/Dematom1/argo-workflows-axi) | Argo Workflows runs and logs                       | `npx skills add Dematom1/argo-workflows-axi --skill argo-workflows-axi -g` |
| [datadog-axi](https://github.com/Dematom1/datadog-axi) (optional)    | Datadog monitors, logs, metrics, traces, incidents | `npx skills add Dematom1/datadog-axi --skill datadog-axi -g`               |

## Configuration

`~/.config/datadog-axi/config.json` (or `$XDG_CONFIG_HOME/datadog-axi/config.json`) holds org names, each org's pinned site, the current org, and the `writable` allowlist. It never holds a secret.

```json
{
  "current": "prod",
  "orgs": { "prod": { "site": "datadoghq.eu" }, "sandbox": { "site": "us5.datadoghq.com" } },
  "writable": []
}
```

## Development

Build from source and run the checks:

```sh
npm ci
npm run lint && npm run format:check && npm run typecheck
npm test              # builds, then runs unit and end-to-end tests
npm run build:skill   # regenerate skills/datadog-axi/SKILL.md (CI runs check:skill)
```

Tests never reach a real Datadog endpoint, keychain or credential. Unit tests inject a fake `fetch`, an in-memory keychain and a scratch environment. End-to-end tests run the compiled binaries against a local fake server via the loopback-only `DATADOG_AXI_API_URL`. Fixtures in `test/fixtures` are hand-written in the shapes the Datadog API reference documents; `test/recordings` holds sanitized responses from a real org.

### Verified against a real org

`npm run verify:org` confirmed these against a real org:

- the monitor search syntax for several statuses (`(status:alert OR status:"no data")`) and the `counts` shape
- the rate-limit header names
- the shape a metrics query answers with

The responses it read are in `test/recordings`, sanitized, and `test/replay.test.ts` runs the commands against them.

### Not yet verified against a real org

The org checked so far held only monitors, all in one status, and Datadog's own usage metrics, so these still rest on Datadog's API documentation:

| Still to confirm                                                                                                                           | What an org needs to show it                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| monitor search `sort=status,asc` puts alerting and no-data monitors first across pages (the local severity sort only orders within a page) | six or more monitors in at least two statuses                            |
| `logs view` through the v1 list API's `startAt`                                                                                            | a log index with logs                                                    |
| how span errors are marked across tracers, and trace-by-id via `trace_id:` search                                                          | indexed spans, some with errors                                          |
| incident `state`/`severity` attribute placement                                                                                            | an incident                                                              |
| SLO history `error_budget_remaining`                                                                                                       | an SLO                                                                   |
| synthetic result shapes                                                                                                                    | a synthetic test with results                                            |
| scope names behind `doctor`'s write-capability check                                                                                       | a scoped key that may list its own user's keys                           |
| permissions for POST-based reads (metrics, logs and CI searches)                                                                           | a key known to hold only read scopes, a log index and CI Visibility data |

Repeat the check every quarter, and whenever an org gains one of these: `npm run verify:org -- --record --report <file>`. Move each item it newly confirms to the list above, fix the code for each one that `differs`, and commit the new recordings with that change. A `skipped` item was not tested, so it stays here.

`npm run verify:org` is read-only. It takes `DD_API_KEY`, `DD_APP_KEY` and `DD_SITE` from the environment, calls only registered read operations, and prints one verdict per item. `-- --record` also replaces `test/recordings` with this run's sanitized recordings, and `-- --report <file>` appends the verdicts to a file outside that folder. The report file is opened before any request: one that cannot be opened, or that is the same file as a recording (through a link or a hard link), stops the command with exit 2, and a later write failure makes it exit 3. The recordings folder only ever holds one completed run: every file is checked before any is written, the set is swapped in whole with a `manifest.json` listing each file's digest, and files from an earlier run are retired; if the recordings cannot be written the previous set stays and the command exits 3, naming the folder that holds the previous set if it could not be put back. `readRecordingSet` in `scripts/recordings.ts` refuses a folder with a missing, altered or unlisted file. Recordings keep only the keys, tag keys and enum values Datadog itself defines; any other name or value becomes a stable placeholder, a span's `parent_id` shares its parent's `span_id` placeholder so trace trees still link, a v1 log request's `startAt` shares the log `id` placeholder, and trace ids become short decimal ids used alike in the `trace_id:` query and the spans it returned, so `logs view` and `traces view` replay against the recordings. Values the org returned reach the verdicts, and so the report, through the same rules.

## Releasing

The release workflow stages each package version on npm and reports its stage ID and package version in the GitHub job summary. The `npm-publish` GitHub environment restricts publishing to `main` and `v*` tags, and the npm trusted publisher must use that environment. The summary directs the maintainer to run `axi-approve`; a staged version is not live on npm until approved with 2FA. For release approval and merge mechanics, see [Contributing](https://github.com/Dematom1/datadog-axi/blob/main/CONTRIBUTING.md).

## License

[MIT](LICENSE)
