### A pale heatmap cell also faded its hover outline

- **What happened:** A faint cell had a faint outline. A second tooltip appeared next to the chart hint, whose shadow covered nearby values.
- **Root cause:** SVG opacity affected the whole rectangle. The interactive chart kept the native title visible and inherited the shadow of a floating panel.
- **Error class:** A decoration inherits the visual encoding of the data it should identify.
- **Guard:** Browser tests compare the effective fill before and during inspection, the stroke on a stretched cell and all four edges of the hint. They check the accessible name and restoration of the SVG title on exit.
