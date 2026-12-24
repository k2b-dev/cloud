### A toast with only one sentence pushed two messages into it

- **What happened:** Apps needed a v2 toast to say a result and what follows
  from it, such as two matched pairs and a rest left at the top. The toast had
  one text slot, so the two messages became one long sentence or a second
  toast, and the result got lost in the sentence.
- **Root cause:** The v2 toast passed its one message as the core toast's
  title and never used the core toast's description, although core already
  labels a toast by its title and describes it by its description, and
  announces both in that order.
- **Error class:** A shared component leaves out a part of the primitive it
  wraps, so apps write around the gap in their strings.
- **Guard:** `toast-title.browser.test.ts` checks a toast with `title` in
  Chromium and WebKit at 1440 and 390 px, in light, dark and forced colours.
  It checks the order and weight of the head and the sentence, their contrast
  on both surfaces, the labels and the announcement, and that nothing overflows.
  A further test checks that a toast without `title` keeps its one-sentence parts.
