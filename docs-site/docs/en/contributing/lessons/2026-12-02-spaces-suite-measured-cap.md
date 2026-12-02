### Check a unit suite's measured size as well as its stored weight

- **What happened:** Two merge groups stopped during Notes after Accounts and Spaces had spent almost the whole unit shard's 20-minute budget, although all their tests passed.
- **Root cause:** Accounts took up to 336.0 seconds against a weight of 163.5, and Spaces up to 835.1 against 504.8. The planning check stayed green because its 810-second unit-suite cap read only the stored weight. The runtime drift warning did not fail the job.
- **Error class:** A stale planning weight hides an indivisible test suite that outgrew the execution capacity.
- **Guard:** Spaces runs as calendar and rest parts, weighted from five queue runs at 338.9 and 506.8 seconds; Accounts uses its measured 336.0-second maximum. Runner tests cover every UI and Spaces file exactly once, including behavior tests and the escaped bracketed route. The unit runner enforces the existing 810-second cap on observed suite time too, fails with the responsible suite's name, and stops before blaming an unrelated tail suite. Shard budgets, targets and limits are unchanged.
