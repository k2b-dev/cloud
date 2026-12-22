### Match photo controls to the pixels they edit

- **What happened:** Crop handles could miss their corners, and the pen size reported a relative value as pixels. The eraser skipped text, shapes, and redactions.
- **Root cause:** The handle positions used competing offsets and a border that changed the frame. The controls and the canvas used different units. Erasing only tested freehand strokes.
- **Error class:** The controls, hit testing and rendering disagree about image geometry.
- **Guard:** Browser tests hit all four corners at three widths, check pen sizes and undo a stroke across five layers. They verify that the redaction layer uses the same visible square as its tool. They also compare pixels in the preview and an exported PNG after cropping and rotating the image. Geometry tests distinguish an outline from its fill.
