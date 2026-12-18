### Exercise the visible controls at each width

- **What happened:** Phone rows lost file and archive actions. Page counts looked like totals, and incomplete retention drafts could save a different value.
- **Root cause:** The phone and desktop controls diverged. The view counted a page and converted the draft before validation.
- **Error class:** Divergent responsive actions and lossy input conversion.
- **Guard:** FilesAdmin.interaction.browser.test.ts opens versions through visible phone controls and checks retention drafts, counts and creation actions.
