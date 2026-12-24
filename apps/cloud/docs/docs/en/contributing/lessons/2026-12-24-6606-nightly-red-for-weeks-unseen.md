### The nightly was red for weeks and nobody was told

- **What happened:** Several nightly jobs failed every night, one of them on every run since it was added. The Mail and Chat smokes still clicked through a user interface that no longer existed. The integration and next-Bun jobs were stopped at their time limit before they finished, so three failing tests on PostgreSQL 18 stayed hidden. Mail had stopped showing that a mailbox cannot reach its server, and the smoke that checks this had failed earlier in its steps for other reasons.
- **Root cause:** GitHub shows the result of a scheduled run only on the Actions page. Nothing told anyone, and a job that is always red hides every new failure behind the first one.
- **Error class:** A check whose failure reaches nobody.
- **Guard:** The `report` job at the end of `nightly.yml` opens the issue "Nightly is red" with the red jobs and the run, adds a comment while the issue is open, and closes it after a green run. A job stopped at its time limit counts as red. `scripts/nightly-report.test.ts` runs the script of that job against a stand-in for `gh` and checks that the job waits for every other job.
