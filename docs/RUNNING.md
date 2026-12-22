# Running Night Crew

Night Crew can be run locally via CLI or automatically overnight via GitHub Actions (`Night Shift`).

## Setup and Configuration

### GitHub Secrets
Configure the following secrets in your GitHub repository settings:
- `GEMINI_API_KEY`: API key for Gemini models (also used for `GOOGLE_API_KEY`).
- `SONAR_TOKEN`: SonarQube token for quality gate checks and vortex setup.
- `TARGET_REPO_TOKEN`: Personal Access Token (PAT) or GitHub App token with `contents` and `pull-requests` read/write permissions on the target repository.

### GitHub Variables
Configure the following repository variables:
- `SONAR_ORG`: SonarQube organization name.
- `SONAR_PROJECT_KEY` (or repository variable `TARGET_SONAR_PROJECT_KEY` as referenced in workflow env): SonarQube project key.
- `TARGET_REPO`: Full name of the target repository (e.g., `owner/repo`).
- Optional second target, run right after the first in the same workflow run (one at a time, sharing the model key and its daily quota stop; its state lives in `state-second/` on the `crew-state` branch). It defaults to `vishwaa0609/class-transformer` and is skipped while that repo or its SonarQube project is missing. Override with:
  - `TARGET2_REPO`, `TARGET2_SONAR_PROJECT_KEY`
  - `TARGET2_INSTALL_COMMAND` (default `npm ci --legacy-peer-deps`), `TARGET2_TEST_COMMAND` (default `npx jest`), `TARGET2_TYPECHECK_COMMAND` (default `npx tsc --noEmit -p tsconfig.prod.cjs.json`)
- Optional third target, the same way with `TARGET3_*` variables (state in `state-third/`). It defaults to `vishwaa0609/class-validator` with `npm ci`, `npx jest` and `npx tsc --noEmit -p tsconfig.prod.cjs.json`.
- Optional fourth target, the same way with `TARGET4_*` variables (state in `state-fourth/`). It defaults to `vishwaa0609/luxon` (plain JavaScript: `npx jest`, no type check, run with `TZ=America/New_York` and `LANG=en_US.utf8` as its tests expect).

## Triggering a Run by Hand
You can trigger the Night Shift workflow manually from the GitHub Actions tab using `workflow_dispatch`:
- `max_batches`: Maximum number of batches to process (default: `1`; one batch per run keeps inside the free quota).
- `dry_run`: Run without pushing commits or opening pull requests (boolean, default: `false`).

## Run Logs and Morning Report
- **Run Log**: `state/runlog.jsonl` records all execution steps and outcomes.
- **Morning Report**: generated on the 03:00 UTC run (or a dispatch with `morning_report`), saved to `state/reports/` and posted as an issue on the target repo.
- **Timeline**: `state/timeline.txt` tracks timeline progress across runs.
- **Artifacts**: Each workflow run uploads `runlog.jsonl`, `report.md`, and `timeline.txt` as artifacts named `night-shift-<run_id>-<target>`.

## Pull-the-Plug Test & Resiliency
Night Crew is designed to be resilient against interruptions and crashes:
1. **Stale Tirion Session Sweep**: If a run is cancelled mid-batch or interrupted (the "pull-the-plug" test), the next run automatically detects and cleans up any stale Tirion session locks/processes.
2. **Omega Checkpoints**: Batches resume from their last Omega checkpoint.
3. **Ledger Protection**: The transaction ledger prevents duplicate pull requests or duplicate batch processing even if runs are restarted or overlapping.
