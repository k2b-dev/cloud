### Read a derived collection once per change, rather than once per slot

- **What happened:** WebKit timed out in the Code page's own-run attribution scene while applying three live updates. The subsequent closed-page error followed the test deadline.
- **Root cause:** `RunStrip` passes derived arrays to `DotStrip`. Reading their getters for each dot, and again while finding keyboard tab stops, rebuilt the whole arrays repeatedly. The three updates constructed 8,934 date formatters and blocked the page for about three seconds in VM measurements; no lasting page hang reproduced.
- **Error class:** A reactive collection getter is evaluated inside each item's rendering and turns a bounded list update into quadratic work.
- **Guard:** `dot-strip.behavior.test.tsx` counts derived-array evaluations for 30 linked dots, a live update and keyboard focus. It requires one evaluation per array per change, and verifies updated names, tones, links and the single tab stop. On the old component, mounting read the dots getter 154 times, labels 30 times and links 961 times. `DotStrip` now memoizes those three array inputs; the browser scene keeps its five-second deadline.
