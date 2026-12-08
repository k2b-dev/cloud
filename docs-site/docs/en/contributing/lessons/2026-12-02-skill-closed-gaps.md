### The skill kept naming gaps the library had closed

- **What happened:** The k2b-ui skill still said that a row cannot show a tint alone, that a nav hint needs a later release, that a chart loses its height while it loads and that the editor has no v2 form. Pull requests had closed all of them, some a week earlier, so an agent would have drawn a workaround for a part that exists. The starter also loaded an older stylesheet than the published one.
- **Root cause:** A gap stands in several places (a recipe comment, the table in SKILL.md, look.md, mockups.md, the starter). The pull requests that closed these gaps updated the primitive's own entry in primitives.md, and none searched the rest of the skill.
- **Error class:** A statement about a missing feature copied into several documents and removed from only one of them.
- **Guard:** None that runs by itself: prose cannot be compared with props reliably. The review convention is to search the whole skill for the part's name and for `gap` in the pull request that adds a prop or behaviour, and to correct every place there.
