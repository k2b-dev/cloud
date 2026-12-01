### Hover controls and people squeezed board labels

- **What happened:** Kanban card tags such as Warehouse and Purchasing ended mid-word at desktop width.
- **Root cause:** A fixed metadata row reserved width for the overlay claim button and people, then clipped the remaining tag text with an ellipsis.
- **Error class:** A fixed row silently truncates identifying content to accommodate secondary controls.
- **Guard:** The Kanban cards browser suite checks long labels at 1440 and 390 pixels before and after focus reveals the claim button. It rejects overflow and ellipsis and checks that card positions do not shift. Crowded metadata checks also cover dates and people, including vertical containment in a scrolling phone column. Labels wrap, people have their own row, cards keep their content height, and the claim button overlays the card.
