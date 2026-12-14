### Returning from a search lost the context of the list

- **What happened:** A late search changed the address after Back reopened a contact. An empty Favorites tab offered to reset filters, and All notes dropped Book mode. Files cut off long filenames and replaced `$&` in names with `{query}`.
- **Root cause:** Contacts skipped cancellation when only the selected contact changed. Notebooks treated any change in the URL as a filter and linked directly to the list path. Files used the query as a replacement string and centered the message without allowing word breaks.
- **Error class:** A results view assumes a populated list, a short query, and a completed request.
- **Guard:** Browser tests in Contacts, Notebooks, and Files exercise Back during a pending search, switching tabs with no favorites in Book, and clearing a long filename with no matches at phone and desktop widths.
