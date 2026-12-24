### The layout check misidentified application links

- **What happened:** The check rejected links inside the calendar, list and board drawings in Spaces.
- **Root cause:** It treated an anchor rendered by the SSR navigation helper as a styled component from the UI library.
- **Error class:** JSX checks that infer component ownership from capitalization can reject native markup.
- **Guard:** `v2-app-layout-css.test.ts` covers an aliased SSR link, a local link and a UI button. Only the SSR anchor accepts a class inside a port. Inline styles still fail.
