### Split an indivisible suite using measured file times

- **What happened:** Notebooks rest reached 840.4 and 880.0 seconds in merge-queue runs, above the 810-second planning cap for one unit suite.
- **Root cause:** Its stored 714.5-second weight understated the current file set on slow runners. More shards cannot divide a single suite; the cap guard could only read the stored weight.
- **Error class:** A stale suite weight hides an indivisible execution unit that has outgrown its shard headroom.
- **Guard:** Editor, graph and comments directories run as a separate part. The parts use maxima of outer file-group durations from three CI runs, with the whole-suite overhead counted in each, rounded up to 420.2 and 461.3 seconds. File-coverage tests check the actual part scripts against every UI and Notebooks test file exactly once, including behavior tests; the existing complementary-ignore and matrix-cap guards remain. No budget, timeout, isolation or limit changes.
