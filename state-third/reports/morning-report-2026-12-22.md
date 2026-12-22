# Night Crew Morning Report, 2026-12-22

### TL;DR
- Fixed typechecking issues by opening pull requests for `IsDate.ts` and `IsEnum.ts`.
- A human is needed to review breaking changes in `Validator.ts` and test coverage issues in the sample apps.
- Model provider failures (google:gemini-3.5-flash-lite 503) and review rejections occurred during the night.

### What to review first
- **PR 3** (`src/decorator/typechecker/IsDate.ts`): Passed the gate for typescript:S7773.
- **PR 4** (`src/decorator/typechecker/IsEnum.ts`): Passed the gate for typescript:S7773.
- **`src/validation/Validator.ts`**: Closed by hand due to a breaking API change in `validateOrReject`.

## Pull requests (2)
| PR | Rule | File | Quality gate |
| --- | --- | --- | --- |
| [#3](https://github.com/vishwaa0609/class-validator/pull/3) | `typescript:S7773` | `src/decorator/typechecker/IsDate.ts` | OK |
| [#4](https://github.com/vishwaa0609/class-validator/pull/4) | `typescript:S7773` | `src/decorator/typechecker/IsEnum.ts` | OK |

## Rejected and why (3)
- `typescript:S6671` in `src/validation/Validator.ts`: PR 1 closed by hand: changed what validateOrReject rejects with (breaking API change) and edited the test to match; needs a human
- `typescript:S9383` in `sample/sample3-nested-objects/app.ts`: Review rejected: Review rejected: No test runs changed line(s) 19, 20 of sample/sample3-nested-objects/app.ts; add a test that covers them
- `typescript:S9383` in `sample/sample5-schemas/app.ts`: Review rejected: The test run failed because `sample/sample5-schemas/__tests__/app.spec.ts` failed to find `post.json` due to incorrect relative paths when exe…

## Failed, to retry (1)
- `typescript:S9383` in `sample/sample7-inheritance-support/app.ts`: Model router night-crew-model failed through google:gemini-3.5-flash-lite: Model provider google:gemini-3.5-flash-lite failed: 503 [{ "error": { "code": 503, "…

## Numbers
- Shifts run: 11; 1 had nothing to try (every issue has a PR or is resting)
- Open Sonar issues: 51 at the start, 51 at the end. The count only drops when a crew PR is merged; 2 crew PR(s) are waiting for review.
- Tirion: 10 fixes attempted, 66 tool calls, $0.1434 at list price (free tier)
- Rate-limit stops in scheduled runs: none

## Timeline
```
14:53 UTC fixer: Tirion succeeded on typescript:S9383:sample/sample3-nested-objects/app.ts (10 tool calls)
14:57 UTC publisher: rejected typescript:S9383:sample/sample3-nested-objects/app.ts: Review rejected: No test runs changed line(s) 19, 20 of sample/sample3-nested-objects/app.ts; add a…
14:57 UTC crew: shift ended: 0 PR, 1 rejected, 0 failed
16:14 UTC fixer: Tirion failed on typescript:S9383:sample/sample3-nested-objects/app.ts (8 tool calls)
16:17 UTC publisher: rejected typescript:S9383:sample/sample3-nested-objects/app.ts: Review rejected: Review rejected: No test runs changed line(s) 19, 20 of sample/sample3-nested-obje…
16:17 UTC crew: shift ended: 0 PR, 1 rejected, 0 failed
19:43 UTC fixer: Tirion succeeded on typescript:S9383:sample/sample5-schemas/app.ts (5 tool calls)
19:46 UTC publisher: rejected typescript:S9383:sample/sample5-schemas/app.ts: Review rejected: The test run failed because `sample/sample5-schemas/app.ts` failed during test sui…
19:46 UTC crew: shift ended: 0 PR, 1 rejected, 0 failed
21:17 UTC fixer: Tirion succeeded on typescript:S9383:sample/sample5-schemas/app.ts (6 tool calls)
21:19 UTC publisher: rejected typescript:S9383:sample/sample5-schemas/app.ts: Review rejected: The test run failed because `sample/sample5-schemas/__tests__/app.spec.ts` failed …
21:19 UTC crew: shift ended: 0 PR, 1 rejected, 0 failed
22:40 UTC fixer: Tirion succeeded on typescript:S9383:sample/sample5-schemas/app.ts (8 tool calls)
22:43 UTC publisher: rejected typescript:S9383:sample/sample5-schemas/app.ts: Review rejected: The test run failed because `sample/sample5-schemas/__tests__/app.spec.ts` failed …
22:43 UTC crew: shift ended: 0 PR, 1 rejected, 0 failed
00:30 UTC fixer: Tirion succeeded on typescript:S9383:sample/sample7-inheritance-support/app.ts (5 tool calls)
00:33 UTC crew: shift ended: 0 PR, 0 rejected, 1 failed
01:47 UTC fixer: Tirion succeeded on typescript:S7773:src/decorator/typechecker/IsDate.ts (5 tool calls)
01:48 UTC publisher: publishing typescript:S7773:src/decorator/typechecker/IsDate.ts
01:48 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
02:20 UTC fixer: Tirion succeeded on typescript:S7773:src/decorator/typechecker/IsEnum.ts (5 tool calls)
02:21 UTC publisher: publishing typescript:S7773:src/decorator/typechecker/IsEnum.ts
02:21 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
02:21 UTC verifier: gate_passed: PR 3
02:59 UTC verifier: gate_passed: PR 4
```

---
_Window: 2026-12-21T03:43:56.751Z to 2026-12-22T03:43:56.751Z. Summary written by the Omega Reporter agent; the sections below are computed from the ledger and run log._
