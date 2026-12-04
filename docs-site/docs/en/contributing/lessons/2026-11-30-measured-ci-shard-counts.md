### New tests grow the shard matrix before they exceed its target

- **What happened:** New browser files repeatedly pushed the fixed WebKit matrix above its 660-second planning target, failing merge queue runs even when each test passed (#4906).
- **Root cause:** CI kept a fixed shard count while the discovered files and their measured total weight grew. The capacity guard caught the overload but could not add capacity.
- **Error class:** A CI shard grows toward its job limit.
- **Guard:** `measuredShardCount` plans the actual discovered suites with the existing measured weights and median estimates for new files, reserving 15% of aggregate capacity for growth. Unit and WebKit matrices grow automatically, preserving the existing minimum counts and time targets. The regression test `new browser files and heavier unit suites grow the measured matrix without raising the target` adds the file that tips a full matrix and increases unit weights. A suite that exceeds the target alone still fails with an instruction to split it or refresh its measurement.
