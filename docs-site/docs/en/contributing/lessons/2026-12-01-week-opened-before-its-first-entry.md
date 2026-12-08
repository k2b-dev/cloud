### A week opened hours before its first entry

- **What happened:** Spaces' week (`dayHours` 6 to 22) opened with 06:00 near the top while its earliest entry started at 08:00 or later. The two empty hours pushed the afternoon out of sight: the last visible hour was 17:00 where mockup v7 shows 19:00.
- **Root cause:** The week view scrolled to a fixed place when it opened: an hour after the day's start, or now in the upper third in today's week. It never looked at the week's entries.
- **Error class:** A first scroll position fixed by the frame instead of derived from the data it shows.
- **Guard:** The week starts on screen at the full hour of its earliest entry, with half an hour of room above it as mockup v7 draws it, or at 08:00 in a week without timed entries; in today's week now stays in sight. A step to the next week keeps the hour. `calendar-days.browser.test.ts` checks today's week and another week at 09:00 and the kept hour, in Chromium and WebKit; `calendar-break.browser.test.ts` keeps the first label whole under the day heads.
