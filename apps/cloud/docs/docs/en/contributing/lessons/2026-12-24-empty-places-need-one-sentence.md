### An empty place says everything in one quiet sentence

- **What happened:** Empty and failed places showed a drawing and one sentence. A change then put a title above the sentence in four apps and asked every other app for one. The title and the sentence said the same thing twice, and the places became louder than the content around them.
- **Root cause:** Some sentences did not say what was the matter. The change repaired them with a second text instead of a better sentence, and a check then asked for that second text everywhere.
- **Error class:** A check that demands a part for every place, although the part only covers a weak text in some of them.
- **Guard:** The rule `quiet-states` reports a `title` on `Empty`, `Failed` and `Placeholder` in the apps, without a baseline. It names the few whole pages that have no heading of their own, such as "Page not found".
