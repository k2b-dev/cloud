### Keep callback data owned without sharing rendered menu slots

- **What happened:** Notebook controls emitted ownerless computation warnings. Caching their menu inventory in a memo would also make the note symbol disappear when moving from the phone sheet to the desktop menu.
- **Root cause:** A conditional data prop was read by a focus callback, and a browser fixture created editor effects before rendering. The attempted menu fix cached JSX nodes that the two menu surfaces both inserted; a DOM node can belong to only one surface at a time.
- **Error class:** Reactive data read outside its owner; rendered slot nodes shared across surfaces.
- **Guard:** The ownerless ratchet guards the complete settings and page-template browser files. Apply the existing MessageRow convention that each menu constructs its own rendered slots: memoize callback data, and construct slot JSX within each surface’s render owner. The toolbar’s ownership fix belongs to the shared Dropdown.
