### Leaving a chart changed its saved markup

- **What happened:** Clearing the inspection left a selection color with the literal value `null` in a chart preview.
- **Root cause:** The DOM used for previews converted a nullable value to text when setting a CSS property.
- **Error class:** A transient interaction became part of the serialized content.
- **Guard:** The chart explorer and notebook preview tests compare the SVG before and after interaction. Clearing a property now writes an empty string in both environments.
