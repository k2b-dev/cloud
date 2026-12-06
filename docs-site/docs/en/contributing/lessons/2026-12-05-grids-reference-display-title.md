### A record named by a reference read as its number

- **What happened:** Tables whose natural name is a referenced record (a loan by its item, a dependency by its task) could not choose that reference as their display title. Calendar entries, agenda rows, tiles and their link names read "#2", "#3".
- **Root cause:** The display's title role accepted only text and running numbers, in the view model (`displayOf`, `displayIssue`) and in the display editor, although the page already reads the referenced titles with its rows.
- **Error class:** A display role narrower than the values the page can already show.
- **Guard:** The views unit test lets a reference be the title and expects entries and tiles to read the referenced title, and the record's own `#<id>` when that title is unknown. The loans calendar browser test checks the entries' words and link names in Chromium and WebKit, the display editor's render test shows a chosen reference as the title, and the record view test reads the display's title field in the record page's statement.
