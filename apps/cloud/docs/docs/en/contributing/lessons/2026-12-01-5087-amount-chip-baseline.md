### Compound amounts must expose their text baseline

- **What happened:** An amount badge, an amount mark and the primary text sat on different baselines in one table row.
- **Root cause:** Table cells aligned every chip by its top edge with margins for a 24 px chip. Amounts have 32 px and 20 px forms, and their flex baseline came from the arrow before the text.
- **Error class:** A compound inline component exports its decoration's baseline and inherits placement intended for another height.
- **Guard:** `chip-amount-tokens.browser.test.ts` measures actual text baselines with zero-size inline-block probes, measures the loaded font's cap height for circle centring, and checks both forms without changing their sizes in Chromium and WebKit.
