### A field in an app's own grid dropped its control beside a hinted neighbour

- **What happened:** Two `Field`s side by side in an app's own two-column grid: the field without a hint showed its label and control lower than its neighbour's.
- **Root cause:** `.k2-field` is a grid of `auto` rows without `align-content`, so when the outer grid stretched it to the taller neighbour's height, its rows grew and pushed the control down.
- **Error class:** A component that lays out its parts with an inner grid assumes its own height and drifts when a parent stretches it.
- **Guard:** `.k2-field` keeps its parts at its top (`align-content: start`); `field-foreign-grid.browser.test.ts` stretches a field beside a hinted neighbour in a plain grid and checks that both controls share one top, in Chromium and WebKit.
