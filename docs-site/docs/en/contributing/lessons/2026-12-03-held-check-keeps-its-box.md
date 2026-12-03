### A held switch showed off but its box stayed on

- **What happened:** A v2 `Check` whose page asks first (the FreeIPA administrator switch) drew the switch off after the question was cancelled, but its native box stayed on. Assistive technology read "on", and the next press asked the opposite question.
- **Root cause:** With `onChange` the caller holds the state, and the box takes `checked` from it. A press flips the native box at once; the binding sets it back only when `checked` changes. A caller that keeps its state never changes it, so the box kept the flip.
- **Error class:** A controlled native input whose holder declines a change keeps the browser's own toggle, because a reactive binding only writes on a change of its value.
- **Guard:** `v2/form-controls.browser.test.ts` presses a held switch twice (the box stays off and both presses ask the same question) and a held mixed box by pointer and by Space (it stays mixed).
