### A table in Book got a scroll bar it did not need

- **What happened:** In a window 900 px wide, everything below a table stood 8 px lower in Book than in Edit. The test that compares both views failed in one of twelve runs in WebKit, on a pull request that changed only texts.
- **Root cause:** Below 1024 px the table is exactly as wide as the box that scrolls it. Its width came from the container unit `100cqw`. In some runs WebKit laid out the table wider than its box, and the box showed a scroll bar. Most likely it used the unit's value from before the page's own scroll bar took room; the exact moment is not traced.
- **Error class:** A box takes its size from a container unit where a percentage of its parent says the same.
- **Guard:** The table uses `100%`, as the table in the editor does. The existing comparison of Book and Edit at 900 px covers it. No repository rule: container units are right where a box measures a container that is not its parent.
