### Settings must distinguish missing, partial and failed reads

- **What happened:** An API link could open a blank pane, partial counts looked final and a failed index read offered a write.
- **Root cause:** Optional access, memory pages and index reads lacked distinct recovery paths.
- **Error class:** Ambiguous read state and unsafe retries.
- **Guard:** Settings behavior tests cover disabled access and the second memory page. The browser test counts index reads and writes. Memory integration tests cover offsets.
