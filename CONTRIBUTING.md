# Contributing

All contributions must go through the [no-mistakes](https://github.com/kunchenguid/no-mistakes) pipeline. Pull requests that have not passed it are not eligible to merge. Same-repository release PRs opened by a Bot on a `release-please--` branch are exempt (see `.github/workflows/no-mistakes-required.yml`); fork PRs are not. Because that workflow skips them, a release PR shows the required "PR must be raised via no-mistakes" check as missing, and the maintainer merges it with an admin bypass. Every pull request title must use a Conventional Commit type: `feat`, `fix`, `chore`, `ci`, `docs`, `refactor`, `test`, `perf`, `build`, or `revert`. A title may include a scope in parentheses and `!` before the colon.

Review each proposed change against the existing contract and classify its effect:

- **Restore** — returns behavior or documentation to the existing contract. May merge after maintainer review and green checks.
- **Opt-in** — adds behavior that users must explicitly choose, without changing existing defaults. May merge after maintainer review and green checks.
- **New-default** — changes default behavior or expands the existing contract for users who did not opt in. Waits for an explicit maintainer decision; green checks alone are not approval.
- **Cannot-tell** — available evidence does not establish the change's effect on the existing contract. It never has merge authority; clarify the behavior or retain it for maintainer decision.

The maintainer approves every CI approval, public comment, close, and merge, with one standing exception: a Dependabot pull request for a patch or minor update merges itself once every required check is green on its current head. Major updates, and any Dependabot pull request that is red, wait for the maintainer.

Releases are separate. release-please turns conventional commits on `main` into a release pull request, which a scheduled workflow merges once it is green: on the first Monday of each month, or on request for an urgent fix by running the "Release merge" workflow by hand. A run that finds a release pull request it cannot merge turns red. Every release is still approved by the maintainer when it is staged on npm.
