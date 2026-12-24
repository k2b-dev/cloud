### A row in Files showed what the browser or the server left there

- **What happened:** A photo without a preview showed the broken picture of the browser over its sign in the list of recent files. Activity named a place outside the person's storages by the server's own folders. An upload under way took two lines, because its state stood in a line of its own.
- **Root cause:** Two rows drew an `img` of their own and trusted that an empty `alt` hides a failed picture. The describer of places returned nothing for a storage it did not know, and the caller then printed the recorded path.
- **Error class:** The case without a result has no form of its own, so a raw value takes its place.
- **Guard:** Both rows use `RowPicture`, which leaves the row when the picture fails. The browser test of the start page answers every preview with 404 and allows no picture to stay. The describer always returns a name, and a test with an unknown storage compares the whole sentence. A browser test of Activity measures that the state stands beside the sentence.
