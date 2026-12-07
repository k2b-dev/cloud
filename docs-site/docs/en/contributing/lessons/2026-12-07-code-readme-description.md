### A README description uses its lead paragraph

- **What happened:** Code overviews showed setup details and stopped in the middle of a word.
- **Root cause:** The read model sliced the whole README without respecting paragraphs or word boundaries.
- **Error class:** A document excerpt does not define a readable overview description.
- **Guard:** Read-model tests pin heading removal, the first paragraph and bounded word truncation. Template tests keep both locales' lead paragraphs within the approved overview's 240-character budget.
