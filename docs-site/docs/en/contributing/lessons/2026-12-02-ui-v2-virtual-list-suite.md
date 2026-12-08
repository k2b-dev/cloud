### Split a new heavy browser file before its unit suite reaches the planning cap

- **What happened:** After virtualization landed, the v2 unit suite stored 696 seconds and took 756.5 seconds in the green gate for #5075, close to the unchanged 810-second planning cap.
- **Root cause:** The new virtual-list browser file alone took 184.109 seconds. The whole v2 suite is one scheduling unit, so adding shards cannot divide that work.
- **Error class:** A growing indivisible test suite consumes the headroom of a shard planned from historical weights.
- **Guard:** A separate v2-virtual-list part isolates that file. Weights of 202.2 and 572.4 seconds come from the complete green CI file timings, with all 18.033 seconds of original overhead charged to each part and rounded up. The existing shared exact-once filesystem coverage test verifies the new part and its complementary exclusion; the stored-weight cap and shard coverage checks remain in force. No budget or timeout changes.
