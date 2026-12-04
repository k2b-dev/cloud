### A growing application needs bounded test parts

- **What happened:** Refreshing recent CI measurements put Core above the existing 810-second unit-suite cap, despite its stored 653.7-second weight passing the planner guard.
- **Root cause:** Core still ran as one suite after its admin browser coverage grew. Four completed CI runs measured 710.8–872.8 seconds; the admin pages accounted for most of the measured file time.
- **Error class:** A monolithic test suite outgrows its shard while its stale weight still fits.
- **Guard:** Core now has `admin` and `rest` test parts with weights derived from CI file times. The global shard-budget test enforces the unchanged suite cap and planning target. Core joins the exact file-coverage and rest-exclusion tests in `scripts/run-tests.test.ts`, which reject omitted or duplicated files and keep browser behavior tests in their separate suite. The existing runtime drift and size-cap warnings identify when these measurements need another refresh.
