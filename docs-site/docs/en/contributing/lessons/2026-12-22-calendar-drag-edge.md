### A quick drag to the calendar edge could leave the view still

- **What happened:** Drawing a selection from the middle to the bottom of the month sometimes stopped at the last visible week.
- **Root cause:** The calendar checked the pointer position once per frame. A drag could reach the edge before the first frame and look like a drag along the bottom row.
- **Error class:** Sampling a gesture only when painting loses the path between frames.
- **Guard:** The calendar pointer tests deliver a whole drag before one frame. They cover starting in the middle, crossing it, dragging along the last row and entering from below.
