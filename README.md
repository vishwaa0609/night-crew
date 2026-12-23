# Night Crew

A crew of agents that clears SonarQube issues while you sleep. **Tirion** writes every fix, **Omega** runs the crew as a checkpointed workflow, and **SonarQube Cloud** decides what ships.

It runs unattended on GitHub Actions, about every 90 minutes, against four real open-source forks ([elderjs](https://github.com/vishwaa0609/elderjs), [class-transformer](https://github.com/vishwaa0609/class-transformer), [class-validator](https://github.com/vishwaa0609/class-validator) and [luxon](https://github.com/vishwaa0609/luxon)), and leaves you small pull requests plus a Morning Report.

## What you wake up to

- **Small pull requests**, one Sonar issue batch each, that passed the project's tests, a test-coverage check on the changed lines, an independent reviewer agent, and the SonarQube quality gate on the PR itself.
- **A Morning Report** issue on the target repo: a TL;DR written by the Reporter agent, then a table of every PR with its gate result, every rejected fix with the reason, the numbers, and a timeline. The facts come from the ledger and run log, not from the model, so they can't be invented.
- **Nothing bad merged.** Every PR is for a human to review. A PR whose quality gate fails is closed with the reason, and its issue goes back in the queue.

## The crew

| Step | Who | What it does | Omega feature |
| --- | --- | --- | --- |
| **Scout** | code | Pulls open issues from the SonarQube Cloud Web API and groups them into small batches (one file, one rule family, at most 5 issues), ranked by severity. Skips anything the ledger already finished or tried 3 times. | ledger + run log |
| **Prepare** | code | Fresh git worktree on a new branch for the batch. | `toolStep` |
| **Fixer** | **Tirion** | Runs headless (`--format result-json`) with the exact issues, rule keys, lines and messages. Told to touch only the flagged file, add a test if no test runs the changed lines, and run the tests. Supervised by Omega so a stuck run is cancelled and every run is recorded. | `SubagentSupervisor` + `FileSubagentSessionStore` |
| **Checks** | code | Rejects the fix unless: only the batch's file (plus test files) changed, the diff is small and not whitespace-only, the project's tests pass, and **every changed line that holds code is run by a test** (Jest coverage). | `toolStep` |
| **Verifier** | agent | Reads the issues, the diff and the check results and approves or rejects with a reason. It never trusts the Fixer's own report. | `agentStep`, `runAgent`, `modelRouter` |
| **Publish** | code | Pushes the branch and opens the PR, once per batch (ledger idempotency). | `toolStep` |
| **Gate Watcher** | code | Reads the SonarQube quality gate on each crew PR. Fails → closes the PR with the reason and requeues the issue. | ledger |
| **Reporter** | agent | Writes the top of the Morning Report from a JSON of facts; code renders the tables. | `runAgent` |

The whole batch (prepare → fix → check → review → publish) is one Omega `defineWorkflow`, checkpointed to SQLite after every step.

```mermaid
flowchart TD
    A[SonarQube Cloud issues] --> B[Scout: plan small batches]
    B --> C{{Omega batch workflow, checkpointed}}
    C --> D[Prepare worktree]
    D --> E[Tirion fixes + adds tests]
    E --> F[Checks: scope, tests, coverage of changed lines]
    F --> G[Verifier agent]
    G --> H[Pull request]
    H --> I[SonarQube PR analysis + quality gate]
    I --> J[Gate Watcher: close + requeue on fail]
    J --> K[Reporter agent: Morning Report]
```

## Why a real team could leave it running

- **Pull-the-plug safe.** Kill a run mid-batch and the next run resumes the same batch from its Omega checkpoint (`app.resumeWorkflow`). Tirion's fix is saved as a patch on the `crew-state` branch, so the worktree is rebuilt and Tirion is **not** run again. Stale Tirion sessions are swept at start.
- **Never duplicates work.** A ledger records every batch, attempt and PR. A batch gets at most 3 attempts; a run that fails because of the provider (busy or rate limit) gives its attempt back.
- **Respects free-tier quotas.** One model, Tirion's own retries and background requests off, Tirion capped at 12 requests per batch, and a 65-second pause before the reviewer. A per-minute limit or a busy provider (503) is not fatal: the crew itself waits 65 seconds and runs Tirion again on the same batch, at most twice. A **daily** quota error is never retried: it stops the shift and writes a marker, so later runs that day make no calls at all.
- **SonarQube is the final judge.** Tests passing is not enough: a fix must pass the quality gate on its own PR.
- **Small, reviewable PRs only.** Never pushes to the default branch. Skips files it can't safely change (for example `.github/workflows`).
- **Everything is logged.** `state/runlog.jsonl` (every step and Omega event), `state/timeline.txt`, `state/ledger.json`, checkpoints and reports live on the `crew-state` branch, and each run uploads them as an artifact.

## The pull-the-plug test

1. Start a shift and cancel the GitHub Actions run while Tirion or the checks are running.
2. The "Save state" step still runs and pushes the checkpoint, ledger and Tirion's patch to `crew-state`.
3. Start the next run. The run log shows `night_crew.resume` for the same batch, then `worktree_restored`, and the workflow continues from the last finished step instead of starting over. No duplicate PR is opened.

This is covered by tests too (`test/batch-workflow.test.ts` kills a run mid-workflow and resumes it; `test/night.test.ts` restores a worktree from a saved patch in a real git repo).

## Built with Tirion

The crew's core code was written by Tirion running headless from the build specs in [`docs/SPEC.md`](docs/SPEC.md). Small plumbing fixes (workflow YAML, wiring) are labelled as such in their commits. At run time Tirion is the only thing that edits the target repo.

## Evidence

**The unattended run to judge: 14 hours, Dec 22 7:07 PM to Dec 23 9:17 AM IST** (13:37 to 03:47 UTC). Nobody touched the crew in this window: the last code change ([PR 42](https://github.com/vishwaa0609/night-crew/pull/42)) merged at 6:36 PM IST, before the first run, and every run was started by the schedule. Two settings outside the crew were changed at about 7:50 AM IST, when the window was already past 12 hours: Issues were turned on for the luxon fork (so the Morning Report could post as an issue) and the night-crew SonarQube Cloud project was made public. Neither changed the crew, its code or its state.

12 shifts did work in the window: 7 opened a PR, 3 had their fix rejected, and 2 failed because Gemini returned 503 (busy) errors (21:21 and 01:51 UTC). A failed batch is left for a later run, not counted as rejected, so the Morning Report lists those two only in its timeline.

- Run log with timestamps: [`crew-state/state-fourth/timeline.txt`](https://github.com/vishwaa0609/night-crew/blob/crew-state/state-fourth/timeline.txt) (luxon) and the [scheduled Night Shift runs](https://github.com/vishwaa0609/night-crew/actions/workflows/night-shift.yml?query=event%3Aschedule), from [run 51070570605](https://github.com/vishwaa0609/night-crew/actions/runs/51070570605) to [run 51239876697](https://github.com/vishwaa0609/night-crew/actions/runs/51239876697).
- 7 crew PRs on luxon, all passing the SonarQube quality gate: [#3](https://github.com/vishwaa0609/luxon/pull/3), [#4](https://github.com/vishwaa0609/luxon/pull/4), [#5](https://github.com/vishwaa0609/luxon/pull/5), [#6](https://github.com/vishwaa0609/luxon/pull/6), [#7](https://github.com/vishwaa0609/luxon/pull/7), [#8](https://github.com/vishwaa0609/luxon/pull/8), [#9](https://github.com/vishwaa0609/luxon/pull/9) (javascript:S7773).
- Fixes the crew refused, with the reason, in the report. Example: `Number.isNaN(date)` on a Date would change behaviour, so it was rejected instead of shipped.
- Morning Report written by the Reporter agent at the end of the run: [luxon issue 10](https://github.com/vishwaa0609/luxon/issues/10).
- No quota stops in that window, and every GitHub Actions job finished green.

Earlier runs:
- Dec 19, 2:01 to 9:26 PM IST: elderjs PRs [#4](https://github.com/vishwaa0609/elderjs/pull/4) and [#5](https://github.com/vishwaa0609/elderjs/pull/5) passed the gate. Later elderjs and class-transformer crew PRs were reviewed and merged by a human; see the [Morning Reports](https://github.com/vishwaa0609/night-crew/tree/crew-state/state/reports).
- A PR the gate caught and the crew closed by itself: [elderjs #3](https://github.com/vishwaa0609/elderjs/pull/3).

## Other AI tools used

- **Tirion** wrote the crew's core code and writes every fix at run time.
- **Google Gemini** (`gemini-3.5-flash-lite`, free tier) is the model behind Tirion and the Omega agents.
- **Claude** (Claude Code) wrote the build specs and prompts that Tirion built from, made the labelled plumbing fixes, and watched the runs.

## Run it

### On GitHub Actions (how it runs every night)

See [docs/RUNNING.md](docs/RUNNING.md) for secrets and variables. The `Night Shift` workflow runs on a schedule (about every 90 minutes, with backup slots) and can be started by hand with `max_batches`, `dry_run` and `morning_report`.

### Locally

```bash
export SONAR_TOKEN=... SONAR_ORG=... SONAR_PROJECT_KEY=...
export TARGET_REPO=owner/repo TARGET_DIR=/path/to/clone GITHUB_TOKEN=...
export GEMINI_API_KEY=...   # or OPENROUTER_API_KEY with NIGHT_CREW_MODELS=openrouter:<model>:free
npm ci && npm run build
node dist/cli.js run --dry-run   # one shift without pushing
node dist/cli.js report          # write the Morning Report
```

## Quality

- 76 unit tests (Node test runner, c8 coverage), run in CI on every PR.
- SonarQube Cloud quality gate on main: [![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=vishwaa0609_night-crew&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=vishwaa0609_night-crew)

## License

Apache-2.0
