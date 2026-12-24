### Review the full day behind calendar overflow

- **What happened:** A review fixture loaded three unrelated appointments behind a cell that showed two appointments and fourteen hidden entries. A long list could also scroll its date title away.
- **Root cause:** The screenshot loader and grid used separate event lists, and the whole popover was the scroll container.
- **Error class:** A fixture that contradicts the behavior it claims to demonstrate, and a scroll container that hides its context.
- **Guard:** The overflow suite and review fixture share one seventeen-entry day and derive the supplied snapshot and omitted count from it. Tests compare all loaded ids, titles and times, including the cell's visible entries. At both review widths they check viewport bounds, internal scrolling, a fixed title, Tab through every entry, and Escape back to the opener in both browser engines.
