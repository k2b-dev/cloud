### Link counts could outlive the permission to read them

- **What happened:** An older network page could fail after access had been withdrawn while the inspector kept showing cached counts.
- **Root cause:** The list used its own request and treated a permission refusal like a temporary connection failure.
- **Error class:** A continuation invalidates access to the whole result, but independent views keep their last successful pages.
- **Guard:** `history.behavior.test.tsx` checks that losing access hides the counts, networks, and timeline together. It also distinguishes a period change, a removed link, an expired cursor, and an ordinary retry. `History.browser.test.ts` checks the preview and the scrollable list at phone and desktop widths.
