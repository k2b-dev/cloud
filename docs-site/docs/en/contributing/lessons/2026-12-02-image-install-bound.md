### Image dependency installs need the same stall bound as the runner

- **What happened:** The docs image install in #5187 stopped producing output for 27 minutes and exhausted the job's 30-minute limit. An earlier images job also spent 18 minutes installing runner dependencies before exceeding its 40-minute limit.
- **Root cause:** The runner used the bounded installer, but Dockerfiles invoked Bun directly. A registry stall inside a build could consume the whole job budget.
- **Error class:** A nested dependency install bypasses the outer runner's bound and recovery contract.
- **Guard:** Every Dockerfile reuses `scripts/ci-install.ts --image`: two minutes per attempt, one retry only after a stall, immediate failure otherwise. The existing `ci-install` rule rejects direct Dockerfile installs, including continued and exec-form commands. Process tests pin stall-only retries and standalone image-mode flags. The bound exceeds the 16.2-second maximum of 38 uncached installs across eight recent green CI runs; no job budget changes.
