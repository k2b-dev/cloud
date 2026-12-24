### Keep translated overflow labels complete

- **What happened:** Calendar day overflow removed the first character of a translated accessible name to obtain its popover title, then the shared popover added a plus sign to translated titles for its button name.
- **Root cause:** Rendering code assumed that every translation starts with the same punctuation in the same position.
- **Error class:** Translated strings treated as a structural format.
- **Guard:** Convention: treat catalog results as complete UI strings; use distinct messages for titles and accessible names when their wording differs. The shared Calendar overflow browser suite checks English and German day and timed names and titles, including singular day counts. The focused source search for translation slicing and prefixing verifies this refactor; the rendering assertions preserve the existing wording.
