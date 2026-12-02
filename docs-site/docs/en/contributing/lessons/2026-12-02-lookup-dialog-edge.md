### A lookup in a dialog stood 8 px inside the dialog's edge

- **What happened:** in Mail's "Verknüpfen" and Accounts' "Mitglieder hinzufügen" the search field, "Gewählt", "Treffer" and the rows stood beside the edge of the title and the buttons.
- **Root cause:** the lookup keeps the geometry of the popover it was made for. Only the phone's filter sheet moved it to its text edge.
- **Error class:** a part made for one surface placed on another without the surface's edge.
- **Guard:** directly in a dialog body the lookup takes the dialog's text edge. `lookup-dialog.browser.test.ts` measures title, search field, heads, rows, hint and buttons at 1440 and 390 px.
