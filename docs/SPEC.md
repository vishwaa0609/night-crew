# Night Crew: build spec

Night Crew is a small team of AI agents that clears SonarQube Cloud issues from a
codebase overnight. It runs on the Omega agent framework, uses the Tirion coding
agent (headless, with Vortex SonarQube checks) to write every fix, and lets
SonarQube Cloud have the final say on whether a fix is good enough to ship.
In the morning you get a set of small, verified pull requests and a Morning Report.

## The crew

| Agent | Job | Tools |
| --- | --- | --- |
| **Scout** | Pulls open issues for the target project from the SonarQube Cloud Web API and groups them into small, low-risk batches (one file and one rule family per batch, at most 5 issues). Skips anything already in the ledger. Ranks by severity, then by how safe the fix is. | `sonar_list_issues`, `ledger_read` |
| **Fixer** | For each batch, creates a fresh git worktree on a new branch and hands Tirion a precise task: the issues, rule keys, file, lines and messages. Tirion runs headless with `--format result-json` and a timeout, supervised by Omega's `SubagentSupervisor` so a runaway run is cancelled and every run is recorded. | `tirion_fix` (Omega `SubagentSupervisor` + `FileSubagentSessionStore`) |
| **Verifier** | Independent check, never trusts the Fixer. Rejects the batch unless: the diff only touches the batch's file(s), the diff is under a size limit, the project's tests pass, and the issues are gone. Then it pushes the branch, opens a draft PR, waits for the SonarQube Cloud quality gate on that PR, and only marks the PR ready if the gate passes. | `git_diff_stats`, `run_tests`, `github_open_pr`, `sonar_pr_gate` |
| **Reporter** | At the end of the night writes the Morning Report: what was fixed, what was rejected and why, quality gate results, cost, and a timeline. Posts it as a GitHub issue and saves it to `reports/`. | `ledger_read`, `runlog_read`, `github_create_issue` |

## Runtime

- TypeScript on Node 22.18+, ESM. Omega packages from npm: `@future-agi/omega-core`, `@future-agi/omega-sdk`.
- The night is an Omega workflow (`defineWorkflow`) with checkpoints saved by a
  `onEvent` handler to a SQLite file (`state/checkpoints.sqlite`). A run that is
  killed resumes from its latest checkpoint (the pull-the-plug test).
- A ledger (`state/ledger.json`) records every batch with an idempotency key
  (`<rule>:<file>:<issue keys hash>`), its status and PR number, so a resumed or
  repeated run never opens the same PR twice.
- A run log (`state/runlog.jsonl`) gets one line per event: ISO time, agent, event, detail.
  `night-crew log` renders it as a readable timeline.
- Model: `google:gemini-3.5-flash` for the Omega agents (env `NIGHT_CREW_MODEL`), key from `GEMINI_API_KEY`.

## CLI

- `night-crew run [--until HH:MM] [--max-batches N] [--dry-run]` runs the night shift loop.
- `night-crew resume` resumes the latest checkpoint.
- `night-crew report` writes the Morning Report now.
- `night-crew log` prints the timeline.

## Configuration (environment)

`SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`, `SONAR_HOST` (default `https://sonarcloud.io`),
`TARGET_REPO` (owner/name), `TARGET_DIR` (local checkout), `GITHUB_TOKEN`, `GEMINI_API_KEY`,
`NIGHT_CREW_MODEL`, `TIRION_BIN` (default `tirion`), `TIRION_TIMEOUT_S` (default 900),
`TEST_COMMAND` (default `npm test`).

## Running unattended

GitHub Actions workflow `night-shift.yml` runs on a schedule every 30 minutes between
00:00 and 07:00 IST and on manual dispatch. Each job resumes from the state branch
`crew-state`, works until close to its time limit, commits state and logs back, and
exits. The final job of the night runs the Reporter.

## Quality

- Unit tests with Node's test runner and c8/`--experimental-test-coverage` producing lcov.
- `ci.yml` builds, tests and runs the SonarQube Cloud scan on every push and PR.
- No secrets in the repo. All keys come from the environment or Actions secrets.
