### The nightly load comparison never started on GitHub's older Docker

- **What happened:** `gateway-load` failed before its first request in every nightly run on `main` since it was added ([#6760](https://github.com/k2b-dev/cloud/issues/6760)).
- **Root cause:** The script gave Core replicas a fixed address on a network without a chosen subnet. Docker 28.0.4, which GitHub's `ubuntu-24.04` machines had, refuses that. Docker 29 accepts it, so it worked where it was tried, and a branch run skips the job.
- **Error class:** A job that runs only on `main` is tried with a newer tool than its runner has.
- **Guard:** Convention: [Release versus main under load](../testing-ci.md#release-versus-main-under-load) says how to try the job by hand and to use the runner's Docker version when containers or networks change. No check fits: the fault shows only when Docker itself starts the containers.
