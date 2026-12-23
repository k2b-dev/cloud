### Act on what the person sees in Mail

- **What happened:** A save could drop newer typing or overwrite a colleague's change. Editing a search lost its fields, a reply could follow old suggestions, and a note edit disappeared when saving failed. A message without a text looked as if it still loaded, and one that still loaded never asked for its text.
- **Root cause:** Each screen acted on an earlier copy of its data. Editors closed or adopted a new revision before the server had confirmed it, lists counted rows instead of conversations, and the reader read "no text" as "loading".
- **Error class:** Committing an action against a stale copy of the state.
- **Guard:** Browser tests hold saves open and answer them with a failure and a conflict for templates, designs and notes. Others change the search, the suggestions and the clock before the action, open a message by its link, and load the reader with failed parts.
