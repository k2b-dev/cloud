### Two unsaved inputs asked in turns and then lost their protection

- **What happened:** A form and its save bar both guarded the same page. After "Leave" they asked again in turns, and after "Stay" one of them let the next navigation or reload through without a question.
- **Root cause:** Each input kept its own confirmation and repeated the navigation itself. A veto by another check, or a newer navigation, reached only the inputs that happened to be asked after it.
- **Error class:** A permission for one shared step kept separately by each participant.
- **Guard:** The inputs share one question and one confirmed navigation in `@k2b/ssr`. `nav-unsaved.browser.test.ts` covers two inputs, both registration orders, a decline at the second one and a guard that vetoes later; `nav-unsaved.engine.test.ts` repeats it with Back and with a confirmed swap that a newer navigation replaces.
