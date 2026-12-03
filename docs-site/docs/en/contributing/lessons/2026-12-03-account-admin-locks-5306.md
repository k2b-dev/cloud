### Account serialization must preserve foreign-key readers

- **What happened:** Approving a device removal could deadlock against a terminal sign-in holding that device's row.
- **Root cause:** The administrator guard took an account `FOR UPDATE` lock before waiting for a device. The device holder needed an account key-share lock for its foreign-key write, completing the cycle.
- **Error class:** A stronger row lock introduces a cycle across existing foreign-key paths.
- **Guard:** The account guard uses `FOR NO KEY UPDATE`, which serializes administrator changes while allowing key-share reads. The device-lock regression in `app-approval.integration.test.ts` holds the device row and acquires the account key-share lock while the removal waits.
