### Padding comparisons hid uneven group rhythm

- **What happened:** Group heads passed the mockup rhythm check even when centred table text left too little space before a head, and a button made one head taller than its peers.
- **Root cause:** The check compared top padding instead of the rendered first and last text lines, and never compared head heights.
- **Error class:** A visual guard measures a CSS input instead of the visible relationship it promises.
- **Guard:** The skill's `mockup/shoot.mjs` warns when a before-head text gap is below 1.5 times the median adjacent-row gap, an after-head gap exceeds 0.75 times it, or head heights differ by more than 1 px. Review convention: use fixed 43 px mockup group heads, quiet text-link actions, and the primitive values or explicitly named port gaps.
