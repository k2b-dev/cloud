### An empty place says what is the matter in a title, not only in a grey sentence

- **What happened:** The approved design for empty and failed places shows a drawing, a title and one sentence. Most places in the apps showed the drawing and one grey sentence. People had to read the sentence to learn whether something was missing, filtered away or broken.
- **Root cause:** `title` is optional on `Empty`, `Failed` and `Placeholder`. The move to the shared drawings merged the name and the explanation into one sentence, and the check for that move looked only for the drawing.
- **Error class:** An approved composition of several parts, where a check covers one part and the others are missing without a report.
- **Guard:** The rule `state-titles` reports a place without a title. Its baseline counts the places that remain in the other apps, and the rule never adds a line to it.
