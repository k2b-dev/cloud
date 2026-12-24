### Compare bounded page readiness on the same runner

- **What happened:** The 1,000-model provider browser test failed in WebKit CI at 2,292 ms against a 1,708 ms fixed budget while the same change passed on the test VM.
- **Root cause:** A fixed wall-clock budget based on an earlier runner maximum plus 10% treated runner spread as additional rendering work. The product already limited both its island data and table to 100 model rows.
- **Error class:** A performance guard mistakes shared runner overhead for work caused by larger inputs.
- **Guard:** `AiReview.browser.test.ts` compares list and detail readiness with a 100-model control in the same warmed page. Both catalogs render exactly 100 rows; the ratio budget derives from the recorded CI spread. Exact row counts cover both the table and the narrow pane’s phone list; the old table-only upper bound silently accepted zero rows. These counts and the existing `AiProviders.render.test.tsx` serialized-props limit independently reject unbounded rendering.
