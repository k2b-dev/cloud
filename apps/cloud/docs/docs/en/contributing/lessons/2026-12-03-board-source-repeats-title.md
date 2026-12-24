### A tile's head named its app twice

- **What happened:** A dashboard tile whose title was its app's name showed both, such as "Wetter Wetter", and a screen reader announced "Wetter, Wetter".
- **Root cause:** `Board` in `@k2b/ui` drew a tile's `source` after its title without comparing the two; the weather tile's title and its app's localized name are the same word.
- **Error class:** A label made of parts repeats itself when two parts carry the same words.
- **Guard:** `board.render.test.tsx` checks that a source equal to the title (ignoring case and surrounding space) is left out of the head and the tile's name.
