### A record's head made its slots twice and failed to hydrate

- **What happened:** A v2 `Pane` whose `head` is a `RecordHead` with `actions` or `tabs` threw `Hydration Mismatch. Unable to find DOM nodes for hydration key` in Solid's development build, so the island never came alive (#5378). The same head with only a name, facts or a text `problem` hydrated.
- **Root cause:** `RecordBlock` read each JSX slot twice, once as `<Show when={props.actions}>` and again as its child, and `RecordLine` did the same with `switcher`. Each read makes the component again. On the server the first construction took hydration keys but wrote nothing, so the browser looked for nodes the server never sent.
- **Error class:** [Repeated JSX slot construction](classes/repeated-jsx-slot-construction.md).
- **Guard:** `RecordBlock` and `RecordLine` resolve each slot once with `resolveChildren`, as `Button` does. `record-head-hydration.browser.test.ts` makes a `RecordHead` with `actions`, `problem` and `tabs` in a pane's head and one with `switcher` in a head bar on the server, hydrates them without an error, checks that each deed and tab is there once, and opens the menu.
