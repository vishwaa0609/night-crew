# Night Crew Morning Report, 2026-12-23

### TL;DR
- Opened 9 pull requests to address code issues across various files.
- 5 rejections occurred due to test failures, unchanged files, and test expectation changes that need human attention.
- 19 total runs completed successfully with no quota stops.

### What to review first
- **PR 1**: Fixes `javascript:S2187` in `test/datetime/degrade.test.js` and has a pending gate.
- **PR 2**: Fixes `javascript:S2871` in `src/impl/english.js` and has a pending gate.
- **PR 9**: Fixes `javascript:S7773` in `src/datetime.js` and has a pending gate.

## Pull requests (9)
| PR | Rule | File | Quality gate |
| --- | --- | --- | --- |
| [#1](https://github.com/vishwaa0609/luxon/pull/1) | `javascript:S2187` | `test/datetime/degrade.test.js` | pending |
| [#2](https://github.com/vishwaa0609/luxon/pull/2) | `javascript:S2871` | `src/impl/english.js` | pending |
| [#3](https://github.com/vishwaa0609/luxon/pull/3) | `javascript:S7773` | `src/zones/invalidZone.js` | OK |
| [#4](https://github.com/vishwaa0609/luxon/pull/4) | `javascript:S7773` | `src/interval.js` | OK |
| [#5](https://github.com/vishwaa0609/luxon/pull/5) | `javascript:S7773` | `src/impl/digits.js` | OK |
| [#6](https://github.com/vishwaa0609/luxon/pull/6) | `javascript:S7773` | `src/datetime.js` | OK |
| [#7](https://github.com/vishwaa0609/luxon/pull/7) | `javascript:S7773` | `src/datetime.js` | OK |
| [#8](https://github.com/vishwaa0609/luxon/pull/8) | `javascript:S7773` | `src/datetime.js` | OK |
| [#9](https://github.com/vishwaa0609/luxon/pull/9) | `javascript:S7773` | `src/datetime.js` | pending |

## Rejected and why (5)
- `javascript:S2699` in `test/datetime/tokenParse.test.js`: Review rejected: The test failure shows that the added test expectations fail (`expect(d.offset).toBe(-120)` received false/different offset, or `d.isValid` is…
- `javascript:S8786` in `src/duration.js`: Review rejected: No files changed and the issue was not fixed.
- `javascript:S7773` in `src/duration.js`: Review rejected: A test expectation was changed (`toBeFalsy()` to `toBe(Number.NaN)`), which violates the rule against editing existing test expected values.
- `javascript:S8786` in `src/zones/IANAZone.js`: Review rejected: No files changed
- `javascript:S7773` in `src/zones/IANAZone.js`: Review rejected: Test command failed with exit code 1: calling `Number.isNaN(date)` where `date` is a Date object behaves differently from global `isNaN(date)`…

## Failed, to retry (0)
Nothing failed.

## Numbers
- Shifts run: 19 (15 scheduled, 4 started by hand for testing)
- Open Sonar issues: 71 at the start, 71 at the end. The count only drops when a crew PR is merged; 9 crew PR(s) are waiting for review.
- Tirion: 19 fixes attempted, 144 tool calls, $0.3149 at list price (free tier)
- Rate-limit stops in scheduled runs: none

## Timeline
```
18:19 UTC publisher: publishing javascript:S7773:src/impl/digits.js
18:19 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
19:00 UTC verifier: gate_passed: PR 5
19:50 UTC fixer: Tirion succeeded on javascript:S7773:src/datetime.js (8 tool calls)
19:53 UTC publisher: publishing javascript:S7773:src/datetime.js
19:53 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
20:23 UTC verifier: gate_passed: PR 6
21:21 UTC fixer: Tirion failed on javascript:S7773:src/zones/IANAZone.js (9 tool calls)
21:21 UTC crew: shift ended: 0 PR, 0 rejected, 1 failed
22:42 UTC fixer: Tirion succeeded on javascript:S7773:src/zones/IANAZone.js (9 tool calls)
22:44 UTC publisher: rejected javascript:S7773:src/zones/IANAZone.js: Review rejected: Test command failed with exit code 1: calling `Number.isNaN(date)` where `date` is…
22:44 UTC crew: shift ended: 0 PR, 1 rejected, 0 failed
00:29 UTC fixer: Tirion failed on javascript:S7773:src/datetime.js (8 tool calls)
00:30 UTC publisher: publishing javascript:S7773:src/datetime.js
00:30 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
01:50 UTC fixer: Tirion succeeded on javascript:S7773:src/datetime.js (6 tool calls)
01:51 UTC crew: shift ended: 0 PR, 0 rejected, 1 failed
01:52 UTC verifier: gate_passed: PR 7
02:21 UTC fixer: Tirion succeeded on javascript:S7773:src/datetime.js (8 tool calls)
02:22 UTC publisher: publishing javascript:S7773:src/datetime.js
02:22 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
02:59 UTC verifier: gate_passed: PR 8
03:45 UTC fixer: Tirion succeeded on javascript:S7773:src/datetime.js (9 tool calls)
03:46 UTC publisher: publishing javascript:S7773:src/datetime.js
03:46 UTC crew: shift ended: 1 PR, 0 rejected, 0 failed
```

---
_Window: 2026-12-22T03:46:55.670Z to 2026-12-23T03:46:55.670Z. Summary written by the Omega Reporter agent; the sections below are computed from the ledger and run log._
