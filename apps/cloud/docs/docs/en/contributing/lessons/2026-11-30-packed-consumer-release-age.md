### Identify dependency-age blocks before diagnosing packed consumers

- **What happened:** Unrelated PR gates and a merge group failed when a fresh packed-consumer install required a Babel version younger than the inherited three-day minimum release age.
- **Root cause:** Fresh consumer resolution depends on current registry metadata, and the command wrappers reported Bun's explicit age-policy block as a generic consumer failure.
- **Error class:** External dependency-policy failures conflated with package validation failures.
- **Guard:** Both packed-consumer command wrappers use a shared diagnostic tested against the reported Bun output. Only an install with the explicit age-block marker gets `PACKED_CONSUMER_RELEASE_AGE_BLOCKED`; other failures keep their command context. The check still fails, preserves the original output, and leaves the age policy unchanged.
