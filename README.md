# Night Crew

A crew of Omega agents that clears SonarQube issues overnight, with Tirion writing every fix and SonarQube Cloud deciding what ships.

## What you wake up to

Pull requests that each fix one small batch of issues and passed the tests and the quality gate, plus a Morning Report issue.

## The crew

| Agent | Job | Omega Feature Used |
| --- | --- | --- |
| **Scout** | Pulls open issues for the target project from the SonarQube Cloud Web API and groups them into small, low-risk batches (one file and one rule family per batch, at most 5 issues). Skips anything already in the ledger. Ranks by severity, then by how safe the fix is. | agents |
| **Fixer** | For each batch, creates a fresh git worktree on a new branch and hands Tirion a precise task: the issues, rule keys, file, lines and messages. Tirion runs headless with `--format result-json` and a timeout, supervised by Omega's `SubagentSupervisor` so a runaway run is cancelled and every run is recorded. | SubagentSupervisor with FileSubagentSessionStore |
| **Verifier** | Independent check, never trusts the Fixer. Rejects the batch unless: the diff only touches the batch's file(s), the diff is under a size limit, the project's tests pass, and the issues are gone. Then it pushes the branch, opens a draft PR, waits for the SonarQube Cloud quality gate on that PR, and only marks the PR ready if the gate passes. | modelRouter fallback, runAgent |
| **Reporter** | At the end of the night writes the Morning Report: what was fixed, what was rejected and why, quality gate results, cost, and a timeline. Posts it as a GitHub issue and saves it to `reports/`. | defineWorkflow with checkpoints in SQLite |

## How Tirion, SonarQube and Omega work together

```mermaid
flowchart TD
    A[SonarQube issues] --> B[Scout]
    B --> C[Batch Workflow]
    C --> D[Prepare worktree]
    D --> E[Tirion fix with Vortex checks]
    E --> F[Tests & diff checks]
    F --> G[Verifier review]
    G --> H[Pull Request]
    H --> I[SonarQube PR analysis & Quality Gate]
    I --> J[Gate Watcher]
    J --> K[Morning Report]
```

## Built with Tirion

The code in this repository was written by Tirion running headless (`tirion --prompt ... --format result-json`) from the build specs in `docs/`. Commits note the model used.

## Why you can leave it running

- **Crash-safe checkpoints & resume**: Workflows checkpoint to SQLite so interrupted runs resume safely.
- **Ledger idempotency**: Prevents duplicate PRs across runs or restarts.
- **Stale-session sweep**: Automatically cleans up stale Tirion sessions or locks.
- **Model fallback on quota errors**: Seamlessly falls back through model router configurations.
- **Strict verifier**: Rejects behaviour changes, strict diff boundaries, NOSONAR suppressions, and deleted tests.
- **Small batches only**: Fixes narrow, low-risk slices.
- **Never pushes to main**: Works exclusively on feature branches.
- **Time guard per run**: Enforces time limits per execution cycle.

## The pull-the-plug test

What happens step by step when a run is killed mid-batch:
1. The execution process is terminated unexpectedly.
2. State and checkpoints are safely persisted in SQLite (`state/checkpoints.sqlite`) and transaction records (`state/ledger.json`).
3. Upon restart or resume (`night-crew resume`), the workflow detects any stale Tirion session locks/processes, cleans them up, and resumes exactly from the last saved checkpoint without duplicating pull requests or reprocessing completed batches.

## Run it

### Quick start (local)
Set the required environment variables (see `src/config.ts`):
```bash
export SONAR_TOKEN=...
export SONAR_ORG=...
export SONAR_PROJECT_KEY=...
export TARGET_REPO=...
export TARGET_DIR=...
export GITHUB_TOKEN=...
export GEMINI_API_KEY=...   # or OPENROUTER_API_KEY with NIGHT_CREW_MODELS=openrouter:<model>:free
```

Then install, build, and run in dry-run mode:
```bash
npm ci && npm run build && node dist/cli.js run --dry-run
```

For automated running overnight via GitHub Actions, see [docs/RUNNING.md](docs/RUNNING.md).

## Quality

- Unit tests with Node's test runner and c8 coverage.
- SonarQube Cloud quality gate on main: [![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=vishwaa0609_night-crew&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=vishwaa0609_night-crew)

## License

Apache-2.0
