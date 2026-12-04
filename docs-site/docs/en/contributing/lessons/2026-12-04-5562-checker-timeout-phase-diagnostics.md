### A checker timeout did not identify the stalled child

- **What happened:** A Code checker test timed out after five seconds. Its late result reported the checker's own time limit, without identifying which phase or child had stalled. Repeated measurements stayed below two seconds and did not reproduce the failure.
- **Root cause:** The deadline handler retained only the stable timeout code. It recorded neither the current phase nor the child PID, and the runner discarded the checker's stderr. The cause of the original stall remains open in #5562.
- **Error class:** A bounded subprocess pipeline reports its deadline without the execution context needed to distinguish a slow child from blocked output collection.
- **Guard:** Unit cases expire the existing deadline during analysis, type checking and bundling, and require a structured phase/PID/timing log while preserving the returned diagnostic. Runner cases require checker stderr to reach the server log and test/simulation stderr to remain isolated. No timeout or budget is increased.
