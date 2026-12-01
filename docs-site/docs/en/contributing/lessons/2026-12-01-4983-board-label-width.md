### Hover controls and people squeezed board labels

- **What happened:** Kanban card tags such as Warehouse and Purchasing ended mid-word at desktop width.
- **Root cause:** A fixed metadata row reserved width for the overlay claim button and people, then clipped the remaining tag text with an ellipsis.
- **Error class:** A fixed row silently truncates identifying content to accommodate secondary controls.
- **Guard:** The Kanban cards browser suite checks long labels at 1440 and 390 pixels before and after focus reveals the claim button. It rejects overflow, ellipsis, and words broken across lines, and checks that card positions do not shift. Faces and the empty circle stay at the right end of the first facts line; only the text wraps below the date. A short-meta card stays within 2 px of the approved mockup's measured 87 px height. Crowded metadata checks also cover vertical containment in a scrolling phone column. Cards keep their content height, and the claim button overlays the card.
- **Follow-up:** Moving people to their own row avoided truncation but added a fourth row and reduced board density. The guard now checks both readable labels and the mockup's compact three-row structure.
