### Colour matrices repeatedly booted the same browser fixture

- **What happened:** The floating-bars WebKit suite took 71.9 seconds in CI against an unmeasured 11.2-second estimate, contributing to a shard exhausting its time budget.
- **Root cause:** Its 13 tests opened 111 fresh pages. The colour matrices rebuilt the same browser context, stylesheet and island 90 times even though only a CSS custom property changed. One instrumented baseline took 100.1 seconds, including 61.5 seconds setting up those pages.
- **Error class:** Repeated fixture setup hidden inside a parameter matrix, combined with an unmeasured suite weight.
- **Guard:** The colour matrices now reuse one page per viewport and theme, settling and checking every colour; interactive cases retain fresh pages. All 13 browser tests remain. The measured 71.9-second CI weight replaces the fallback estimate conservatively, without changing execution budgets.
