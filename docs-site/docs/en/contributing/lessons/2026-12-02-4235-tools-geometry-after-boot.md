### Settle the page after diagnosing its boot

- **What happened:** The Tools browser checks read layout after a boot wait without an explicit settle.
- **Root cause:** Replacing the workspace visibility wait with a diagnostic boot wait removed the layout helper's recognized settle boundary.
- **Error class:** Measuring layout before fonts, resize observers, and finite animations settle.
- **Guard:** `settle-reads` rejects both affected callers without `await settled(page)`; the Tools browser suites exercise the shared helper in Chromium and WebKit.
