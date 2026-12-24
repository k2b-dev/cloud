### Recent search rows must preserve the resource location

- **What happened:** Enriched recent rows showed description snippets instead of their location, and the fallback detail pane repeated a file path below its facts.
- **Root cause:** The shared renderer used context and preview for recent rows while reserving location for the detail header. It also rendered preview as a second paragraph below the facts.
- **Error class:** A richer data projection changes the meaning of an existing presentation slot.
- **Guard:** The real-shell recent-search browser tests assert kind and location for all four apps at phone and desktop widths and reject prose below the fallback facts. The Grids lookup integration test covers mixed base/table refs and pins its batched SQL count.
