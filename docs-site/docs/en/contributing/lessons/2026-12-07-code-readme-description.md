### A README description uses its lead paragraph

- **What happened:** Code overviews showed setup details and stopped in the middle of a word.
- **Root cause:** The read model sliced the whole README without respecting paragraphs or word boundaries.
- **Error class:** A document excerpt does not define a readable overview description.
- **Guard:** Read-model tests pin opening-block removal, paragraph whitespace, word truncation and a Unicode-safe prefix for text without a useful word boundary. A template test reuses the same extractor to keep both locales' leads within the approved overview's 240-character budget.
