### Say only what the person can do next

- **What happened:** The maintenance and update notice on open pages began with "Your input stays here", which readers found unclear, before saying that saving works again later.
- **Root cause:** The notice tried to reassure about state the person never doubted. The added sentence made the one useful fact, when saving works again, harder to find.
- **Error class:** Reassurance copy that adds a claim the reader has to interpret.
- **Guard:** The notice now says only when saving works again, in English and German, and the behavior and browser tests pin that exact text. Notices name the next possible action and leave out reassurances that do not change what the person does.
