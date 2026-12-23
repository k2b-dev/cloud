### Fixed column shares wrap a short column beside spare width

- **What happened:** On the Code page at 1440 px, the automations table broke a trigger such as "Wenn im Space Logistik eine Aufgabe fällig wird" over three lines. The Automation column beside it had room to spare.
- **Root cause:** The table used `table-layout: fixed`, with 40 % for the name and the rest shared equally. Every other column got 155 px, whatever its words needed. All cells also wrapped. The fixture's triggers were short, so no test saw a long one.
- **Error class:** Column widths come from fixed shares instead of what each column must show, and the fixtures hold only short values.
- **Guard:** A browser test in `AssistantV2.code.browser.test.ts` opens the Code page's `long` state at 1440 and 390 px. At 1440 it asserts that every trigger is on one line, that its title holds its full words, and that the name column is the widest. On the phone the trigger column stays hidden.
