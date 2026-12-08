### The Spaces calendar URL kept the old day after a scroll during a filter load

- **What happened:** In the Spaces calendar, a reader who scrolled to other days while a filter change still loaded ended with a URL that named the day of the filter change. A reload then opened somewhere else than the screen showed (#1084).
- **Root cause:** `follow()` in `calendar-query.ts` dropped every day the view reported while a navigation was pending, and the commit wrote the request's own `cd`. The view reports each day only once, so nothing repaired the URL until the next scroll.
- **Error class:** An event that arrives while an async step is pending is dropped instead of applied when the step commits.
- **Guard:** `calendar-navigation.behavior.test.ts` scrolls while a filter loads and expects the committed URL to name the last day on screen when the loaded days hold it, and the navigation's own day when they do not. The test failed on the code before the fix.
