### Preserve transfer recovery across storage failures and drains

- **What happened:** A quick restart retained fresh scratch indefinitely, input-write disk errors became generic terminal failures, and retrying an export retained its smaller ready reservation.
- **Root cause:** Recovery did not repeat local scratch cleanup or reacquire an export retry's full reservation. Cleanup could replace the original error, and orderly drains looked like crashed workers.
- **Error class:** A retry resumes execution without restoring the resource and failure guarantees of its first attempt.
- **Guard:** Repeat the bounded scratch sweep each tick, classify input-write ENOSPC/EDQUOT as unavailable storage, log cleanup failures, preserve specific delivery errors, release orderly claims, and recheck the full retry reservation under the owner lock. Integration tests exercise each transition; a cleanup unit test preserves the original error. Resolve export request-key replay before asking RSQL for its quota.
